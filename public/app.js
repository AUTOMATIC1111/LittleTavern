import { createApp } from 'vue';
import { api as httpApi, streamGenerate } from './http.js';
import { MarkdownStreamParser, parseMarkdown } from './parser.js';
import { buildPrompt, buildPromptWithSegments } from './prompt.js';
import {
  DEFAULT_LIFECYCLE_PROMPTS,
  FIELD_DEFINITIONS,
  MERGE_OPTIONS,
  ROLE_OPTIONS,
  createDefaultContext,
  parseContextTemplate,
  serializeContextTemplate,
  substitute
} from './context.js';
import { api as extensionApi } from './api.js';
import { emit as emitExtensionEvent } from './extension-core/events.js';
import { bindApp } from './extension-core/services.js';
import { begin as beginActivity, cancel as cancelExtensionActivity, cancellable as activityCancellable, end as endActivity, busy as activityBusy } from './extension-core/activity.js';
import { actionButtons as registeredActionButtons, collectGenerationOptions, messageBodyRenderers, promptTransforms, reasoningBodyRenderers, settingsPanels, sidebarTabs, swipeExtraKeys, toolBodyRenderers, uiTabs } from './extension-core/registry.js';
import { ACTION_PLACEMENTS, CORE_ACTION_BUTTONS, actionButtonEntries as resolveActionButtonEntries, actionButtonLayoutFromRows, actionButtonPlacementOptions as getActionButtonPlacementOptions, buildActionButtonCatalog } from './extension-core/buttons.js';
import { loadExtensions } from './extension-core/loader.js';
import { registeredTools } from './extension-core/tools.js';
import EditablePicker from './components/editable-picker.js';
import SliderInput from './components/slider-input.js';
import ExtensionAnchor from './components/extension-anchor.js';
import ImagegenProfiles from './components/imagegen-profiles.js';
import ImagegenConnections from './components/imagegen-connections.js';

let streamParser = null;

const TAB_SHORT_LABELS = {
  chat: 'CHAT',
  chats: 'CHATS',
  character: 'CHAR',
  characters: 'CHARS',
  connections: 'CONN',
  'context builder': 'CNTX',
  extensions: 'EXT',
  backgrounds: 'BCGR',
  context: 'CTX',
  logprobs: 'PROBS',
  personas: 'PERS',
  settings: 'CFG'
};

function shortTabLabel(label) {
  const value = String(label ?? '').trim();
  if (!value) return '';
  return TAB_SHORT_LABELS[value.toLowerCase()] || value.slice(0, 5).toUpperCase();
}

const CHARACTER_SORTS = ['name-asc', 'name-desc', 'created-desc', 'created-asc', 'updated-desc', 'updated-asc', 'last-message-desc', 'last-message-asc', 'chats-desc', 'chats-asc', 'random'];
const CHARACTER_EDIT_FIELDS = [
  'name',
  'creator',
  'character_version',
  'description',
  'personality',
  'scenario',
  'first_mes',
  'mes_example',
  'alternate_greetings',
  'system_prompt',
  'post_history_instructions',
  'creator_notes',
  'tags',
  'persona',
  'persona_fields',
  'persona_override'
];

function emptyCharacterForm() {
  return {
    name: '',
    creator: '',
    character_version: '',
    description: '',
    personality: '',
    scenario: '',
    first_mes: '',
    mes_example: '',
    alternate_greetings: [],
    system_prompt: '',
    post_history_instructions: '',
    creator_notes: '',
    tags: '',
    persona: false,
    persona_fields: ['description'],
    persona_override: ''
  };
}

function characterFormFromCard(card) {
  return {
    name: card?.name ?? '',
    creator: card?.creator ?? '',
    character_version: card?.character_version ?? '',
    description: card?.description ?? '',
    personality: card?.personality ?? '',
    scenario: card?.scenario ?? '',
    first_mes: card?.first_mes ?? '',
    mes_example: card?.mes_example ?? '',
    alternate_greetings: Array.isArray(card?.alternate_greetings) ? card.alternate_greetings.map(greeting => String(greeting)) : [],
    system_prompt: card?.system_prompt ?? '',
    post_history_instructions: card?.post_history_instructions ?? '',
    creator_notes: card?.creator_notes ?? '',
    tags: Array.isArray(card?.tags) ? card.tags.join(', ') : '',
    persona: Boolean(card?.persona),
    persona_fields: Array.isArray(card?.personaFields) ? [...card.personaFields] : ['description'],
    persona_override: card?.personaOverride ?? ''
  };
}

function emptyProviderForm() {
  return {
    id: 'local',
    type: 'generic',
    baseUrl: '',
    apiKey: '',
    defaultModel: '',
    defaultParams: '',
    clearApiKey: false
  };
}

function cloneMessages(messages) {
  return JSON.parse(JSON.stringify(messages));
}

const imageMemory = new Map();
const MAX_MEMORY_IMAGES = 50;

function imageRecordsFromExtra(extra) {
  if (!extra || !Array.isArray(extra.images)) return [];
  return extra.images.filter(image => (
    image && typeof image.id === 'string' && typeof image.url === 'string'
  ));
}

function messageImageRecords(message) {
  return imageRecordsFromExtra(message?.extra);
}

function collectMessageImages(messages) {
  const records = new Map();
  for (const message of Array.isArray(messages) ? messages : []) {
    for (const image of imageRecordsFromExtra(message?.extra)) records.set(image.id, image);
  }
  return records;
}

function addMessageImage(message, image) {
  if (!message || !image) return;
  message.extra = isPlainObjectValue(message.extra) ? message.extra : {};
  message.extra.images = [...imageRecordsFromExtra(message.extra), image];
}

function removeMessageImageRecord(message, imageId) {
  if (!message) return;
  const extra = message.extra;
  if (!extra || !Array.isArray(extra.images)) return;
  const images = extra.images.filter(image => !image || image.id !== imageId);
  if (images.length > 0) extra.images = images;
  else delete extra.images;
}

function base64ToBlob(base64, mime) {
  const binary = atob(String(base64 ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime || 'image/png' });
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(blob);
  });
}

function rememberImage(id, blob, dataUrl) {
  if (!id) return;
  imageMemory.delete(id);
  imageMemory.set(id, { blob, dataUrl });
  while (imageMemory.size > MAX_MEMORY_IMAGES) {
    imageMemory.delete(imageMemory.keys().next().value);
  }
}

function applyPromptTransforms(messages, context) {
  let result = messages;
  const transforms = [...promptTransforms].sort((a, b) => (a.order || 0) - (b.order || 0));
  for (const transform of transforms) {
    try {
      const next = transform.apply(result, context);
      if (Array.isArray(next)) result = next;
    } catch (error) {
      console.error(`Prompt transform ${transform.id} failed`, error);
    }
  }
  return result;
}

function reasoningOf(message) {
  const extra = message?.extra;
  if (!extra) return '';
  if (typeof extra.reasoning === 'string') return extra.reasoning;
  if (typeof extra.reasoning_content === 'string') return extra.reasoning_content;
  return '';
}

const GENERATION_EXTRA_KEYS = ['model', 'finish_reason', 'usage', 'timings', 'continuation', 'logprobs'];
const MAX_TOOL_ROUNDS = 8;

// Chat logs should not store duplicate copies of tool call data. Tool components must derive
// visualization from the tool call arguments and result text, so editing a result updates the
// display and storage stays limited to the actual call and result.
function cleanParts(parts) {
  const result = [];
  for (const part of Array.isArray(parts) ? parts : []) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'reasoning' || part.type === 'text') {
      const text = typeof part.text === 'string' ? part.text : '';
      if (text) result.push({ type: part.type, text });
      continue;
    }
    if (part.type === 'tool') {
      const item = {
        type: 'tool',
        callId: typeof part.callId === 'string' ? part.callId : '',
        name: typeof part.name === 'string' ? part.name : '',
        arguments: typeof part.arguments === 'string' ? part.arguments : '',
        result: typeof part.result === 'string' ? part.result : '',
        display: typeof part.display === 'string' ? part.display : '',
        error: typeof part.error === 'string' ? part.error : ''
      };
      if (isPlainObjectValue(part.data)) item.data = JSON.parse(JSON.stringify(part.data));
      if (part.hidden === true) item.hidden = true;
      result.push(item);
    }
  }
  return result;
}

function needsStoredParts(parts) {
  let seenText = false;
  let reasoningCount = 0;
  let textCount = 0;
  for (const part of parts) {
    if (part.type === 'tool') return true;
    if (part.type === 'text') {
      seenText = true;
      textCount += 1;
      continue;
    }
    if (part.type === 'reasoning') {
      reasoningCount += 1;
      if (seenText) return true;
    }
  }
  return reasoningCount > 1 || textCount > 1;
}

function mergeNumericObjects(current, next) {
  if (!isPlainObjectValue(next)) return current;
  const result = isPlainObjectValue(current) ? { ...current } : {};
  for (const [key, value] of Object.entries(next)) {
    if (Number.isFinite(value)) {
      result[key] = Number.isFinite(result[key]) ? result[key] + value : value;
    } else if (isPlainObjectValue(value)) {
      result[key] = mergeNumericObjects(isPlainObjectValue(result[key]) ? result[key] : {}, value);
    } else if (result[key] === undefined) {
      result[key] = value;
    }
  }
  return result;
}

const TIMING_SUM_KEYS = ['prompt_n', 'predicted_n', 'prompt_ms', 'predicted_ms', 'cache_n', 'total_n'];

function mergeTimings(current, next) {
  if (!isPlainObjectValue(next)) return current;
  const result = isPlainObjectValue(current) ? { ...current } : {};
  for (const key of TIMING_SUM_KEYS) {
    if (Number.isFinite(next[key])) {
      result[key] = Number.isFinite(result[key]) ? result[key] + next[key] : next[key];
    }
  }
  for (const [key, value] of Object.entries(next)) {
    if (TIMING_SUM_KEYS.includes(key)) continue;
    if (result[key] === undefined) result[key] = value;
  }
  if (Number.isFinite(result.prompt_n) && Number.isFinite(result.prompt_ms) && result.prompt_ms > 0) {
    result.prompt_per_second = result.prompt_n / (result.prompt_ms / 1000);
  }
  if (Number.isFinite(result.predicted_n) && Number.isFinite(result.predicted_ms) && result.predicted_ms > 0) {
    result.predicted_per_second = result.predicted_n / (result.predicted_ms / 1000);
  }
  return result;
}

function normalizeToolImages(value) {
  if (!Array.isArray(value)) return [];
  const images = [];
  for (const image of value) {
    if (!isPlainObjectValue(image)) continue;
    if (typeof image.base64 !== 'string' || !image.base64) continue;
    images.push({
      base64: image.base64,
      mime: typeof image.mime === 'string' && image.mime ? image.mime : 'image/png',
      width: Number.isInteger(image.width) ? image.width : null,
      height: Number.isInteger(image.height) ? image.height : null
    });
  }
  return images;
}

function normalizeToolOutput(output) {
  if (typeof output === 'string') {
    return { content: output, display: output, error: '', data: null, images: [] };
  }
  if (!isPlainObjectValue(output)) {
    const text = output === undefined || output === null ? '' : String(output);
    return { content: text, display: text, error: '', data: null, images: [] };
  }
  const content = typeof output.content === 'string'
    ? output.content
    : (output.content === undefined || output.content === null ? '' : JSON.stringify(output.content));
  const display = typeof output.display === 'string' ? output.display : content;
  const error = typeof output.error === 'string' ? output.error : '';
  const data = isPlainObjectValue(output.data) ? JSON.parse(JSON.stringify(output.data)) : null;
  const images = normalizeToolImages(output.images);
  return {
    content: content || (error ? `Error: ${error}` : ''),
    display: display || content || error,
    error,
    data,
    images
  };
}

function isPlainObjectValue(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function applyGenerationMetadata(extra, meta) {
  for (const key of GENERATION_EXTRA_KEYS) delete extra[key];
  if (!meta) return extra;
  if (typeof meta.model === 'string' && meta.model) extra.model = meta.model;
  if (typeof meta.finishReason === 'string' && meta.finishReason) extra.finish_reason = meta.finishReason;
  if (isPlainObjectValue(meta.usage)) extra.usage = meta.usage;
  if (isPlainObjectValue(meta.timings)) extra.timings = meta.timings;
  if (Array.isArray(meta.logprobs) && meta.logprobs.length > 0) extra.logprobs = meta.logprobs;
  if (meta.continuation) extra.continuation = true;
  return extra;
}

function applyGenerationExtra(extra, generationExtra) {
  if (!isPlainObjectValue(generationExtra)) return extra;
  for (const [key, value] of Object.entries(generationExtra)) {
    if (value === undefined) delete extra[key];
    else extra[key] = value;
  }
  return extra;
}

function buildGenerationExtra(reasoning, meta, generationExtra) {
  const extra = {};
  if (reasoning) extra.reasoning = reasoning;
  applyGenerationMetadata(extra, meta);
  return applyGenerationExtra(extra, generationExtra);
}

function withSwipeMessage(message, snapshot, meta, generationExtra) {
  const { text, reasoning, startedAt, finishedAt } = snapshot;
  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [typeof message.mes === 'string' ? message.mes : ''];
  const swipeInfo = Array.isArray(message.swipe_info) ? [...message.swipe_info] : [];
  const index = swipes.length;
  swipes.push(text);

  const extra = { ...(message.extra || {}) };
  if (reasoning) extra.reasoning = reasoning;
  else delete extra.reasoning;
  applyGenerationMetadata(extra, meta);
  applyGenerationExtra(extra, generationExtra);
  if (Array.isArray(snapshot.parts) && snapshot.parts.length > 0) extra.parts = JSON.parse(JSON.stringify(snapshot.parts));
  else delete extra.parts;
  const infoExtra = { ...extra };
  delete infoExtra.images;

  swipeInfo.push({
    send_date: finishedAt,
    gen_started: startedAt,
    gen_finished: finishedAt,
    extra: infoExtra
  });

  return {
    ...message,
    send_date: finishedAt,
    mes: text,
    extra,
    gen_started: startedAt,
    gen_finished: finishedAt,
    swipes,
    swipe_id: index,
    swipe_info: swipeInfo
  };
}

function withSwipeIndex(message, index) {
  const swipes = Array.isArray(message.swipes) ? message.swipes : [];
  if (!swipes.length) return message;
  const next = Math.min(Math.max(index, 0), swipes.length - 1);
  const updated = { ...message, mes: swipes[next], swipe_id: next };
  const info = Array.isArray(message.swipe_info) ? message.swipe_info[next] : null;

  if (info && typeof info === 'object') {
    if (typeof info.send_date === 'string') updated.send_date = info.send_date;
    if (typeof info.gen_started === 'string') updated.gen_started = info.gen_started;
    if (typeof info.gen_finished === 'string') updated.gen_finished = info.gen_finished;
  }

  const infoExtra = isPlainObjectValue(info?.extra) ? info.extra : null;
  const extra = { ...(message.extra || {}) };
  const reasoning = typeof infoExtra?.reasoning === 'string'
    ? infoExtra.reasoning
    : (typeof infoExtra?.reasoning_content === 'string' ? infoExtra.reasoning_content : '');
  if (reasoning) extra.reasoning = reasoning;
  else delete extra.reasoning;

  for (const key of GENERATION_EXTRA_KEYS) {
    if (infoExtra && infoExtra[key] !== undefined) extra[key] = infoExtra[key];
    else delete extra[key];
  }
  for (const key of swipeExtraKeys) {
    if (infoExtra && infoExtra[key] !== undefined) extra[key] = infoExtra[key];
    else delete extra[key];
  }
  if (infoExtra && Array.isArray(infoExtra.parts) && infoExtra.parts.length > 0) {
    extra.parts = JSON.parse(JSON.stringify(infoExtra.parts));
  } else {
    delete extra.parts;
  }
  updated.extra = extra;

  return updated;
}

function withGreetingSwipes(messages, card) {
  if (messages.length !== 1) return null;
  const message = messages[0];
  if (!message || message.is_user || message.is_system || message.gen_started) return null;

  const greetings = [String(card?.first_mes ?? '')];
  if (Array.isArray(card?.alternate_greetings)) {
    greetings.push(...card.alternate_greetings.map(greeting => String(greeting ?? '')));
  }
  const available = greetings.filter(greeting => greeting.trim());
  if (!available.length) return null;

  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [String(message.mes ?? '')];
  let added = false;
  for (const greeting of available) {
    if (swipes.includes(greeting)) continue;
    swipes.push(greeting);
    added = true;
  }
  if (!added) return null;

  const info = Array.isArray(message.swipe_info) ? [...message.swipe_info] : [];
  while (info.length < swipes.length) info.push({ extra: {} });

  const current = typeof message.swipe_id === 'number' && Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;

  return [{
    ...message,
    mes: swipes[current],
    swipes,
    swipe_id: current,
    swipe_info: info
  }];
}

function createDraftGreetingMessage(characterName, greetings) {
  const sendDate = new Date().toISOString();
  return {
    name: characterName,
    is_user: false,
    is_system: false,
    send_date: sendDate,
    mes: greetings[0],
    extra: {},
    swipes: [...greetings],
    swipe_id: 0,
    swipe_info: greetings.map(() => ({ send_date: sendDate, extra: {} }))
  };
}

function preloadImage(url) {
  if (!url) return Promise.resolve();
  return new Promise(resolve => {
    const image = new Image();
    image.onload = () => resolve();
    image.onerror = () => resolve();
    image.src = url;
  });
}

const app = createApp({
  data() {
    const wide = window.innerWidth > 900;
    return {
      loading: true,
      error: '',
      lastErrorMessage: '',
      user: null,
      users: [],
      newUserName: '',
      characters: [],
      personas: [],
      characterSearch: '',
      characterSort: 'name-asc',
      characterOrderSeed: 1,
      characterPage: 1,
      characterPageCount: 1,
      characterTotal: 0,
      characterAllTotal: 0,
      characterLoadTimer: null,
      personaFieldOptions: [
        { id: 'description', label: 'Description' },
        { id: 'personality', label: 'Personality' },
        { id: 'scenario', label: 'Scenario' },
        { id: 'mes_example', label: 'Example messages' },
        { id: 'system_prompt', label: 'System prompt' },
        { id: 'post_history_instructions', label: 'Post-history instructions' }
      ],
      selectedCharacter: null,
      chats: [],
      selectedChat: null,
      chatHeader: null,
      chatRevision: null,
      chatWarnings: [],
      messages: [],
      chatLoading: false,
      initialScrollPending: false,
      followChatEnd: true,
      programmaticScrollTop: null,
      characterCard: null,
      characterLorebook: null,
      draftMessage: '',
      isGenerating: false,
      sendingMessage: false,
      streamingText: '',
      streamingReasoning: '',
      streamingParts: [],
      streamingHasContent: false,
      draftReasoningOpen: false,
      swipeTargetIndex: null,
      generationStartedAt: null,
      generationController: null,
      chatConflict: null,
      conflictSaving: false,
      openReasoning: [],
      chatPanelOpen: wide,
      sidebarTab: 'chats',
      characterPanelOpen: wide,
      personaPanelOpen: false,
      toastPanelOpen: false,
      portraitOpen: true,
      portraitTarget: 'character',
      wasSmall: !wide,
      characterModalOpen: false,
      characterSaving: false,
      characterError: '',
      cardImporting: false,
      avatarPendingFile: null,
      avatarPendingUrl: '',
      avatarRemovePending: false,
      avatarError: '',
      characterForm: emptyCharacterForm(),
      characterEditId: null,
      characterEditForm: emptyCharacterForm(),
      characterEditOriginal: null,
      characterEditError: '',
      characterEditSaving: false,
      characterEditLoading: false,
      characterEditTab: 'main',
      characterGreetingIndex: 0,
      characterTokenCounts: {},
      characterTokenPending: {},
      characterTokenProvider: null,
      characterTokenTimer: null,
      characterTokenRun: 0,
      activeTab: 'chat',
      temporaryTab: null,
      temporaryTabPrevious: 'chat',
      imageDialogOpen: false,
      imageDialogSrc: '',
      imageDialogAlt: '',
      persistedImages: new Map(),
      serverImages: new Set(),
      backends: [],
      backendsLoaded: false,
      providers: [],
      providersLoaded: false,
      activeProviderId: null,
      providerOriginalId: null,
      providerForm: emptyProviderForm(),
      providerApiKeyDirty: false,
      providerSaving: false,
      providerError: '',
      providerTesting: false,
      providerTestResult: null,
      providerTestError: '',
      parameterDialogOpen: false,
      parameterDialogValues: {},
      parameterDialogOrder: [],
      parameterDialogExtra: '{}',
      parameterDialogError: '',
      extensionsList: [],
      extensionsDraft: {},
      extensionsError: '',
      extensionsSaving: false,
      toolsDraft: {},
      toolsLoaded: false,
      toolsError: '',
      toolsSaving: false,
      settingsSearch: '',
      settingsCategory: 'interface',
      settingsCategories: [
        { id: 'interface', label: 'User Interface', keywords: 'appearance ui blur strength font scale custom css window color quote italic' },
        { id: 'chat', label: 'Chat', keywords: 'chat history auto load last message image buttons hover order reorder drag placement chatbox messagebox dropdown hidden html render' },
        { id: 'characters', label: 'Characters', keywords: 'characters character list page size paging per page notes html preview render' },
        { id: 'context', label: 'Context', keywords: 'context merge system role sections prompt builder' },
        { id: 'toast', label: 'Toast', keywords: 'toast toasts notification notifications error info animation duration speed' },
        { id: 'imagegen-connections', label: 'Image gen - connections', keywords: 'image generation imagegen images connections backends provider checkpoint api url' },
        { id: 'imagegen', label: 'Image gen - profiles', keywords: 'image generation imagegen images profiles connection checkpoint sampler diffusion' }
      ],
      uiSettings: {
        blur: true,
        blurStrength: 12,
        fontScale: 1,
        autoLoadLastChat: true,
        allowImages: true,
        renderChatHtml: true,
        renderNotesHtml: true,
        hideMessageButtons: true,
        characterPageSize: 20,
        customCss: '',
        personaId: '',
        quoteColor: '#e18a24',
        italicColor: '#a6a6a6',
        actionButtons: { order: [], placements: {} },
        toastDuration: 3.5,
        toastAnimation: 120
      },
      activeToasts: [],
      toastHistory: [],
      toastSeq: 0,
      uiSettingsError: '',
      uiSettingsSaveTimer: null,
      contextDoc: null,
      contextError: '',
      contextSaving: false,
      contextDragIndex: null,
      contextDropIndex: null,
      contextDragging: false,
      contextDropIndicatorTop: 0,
      actionButtonDragIndex: null,
      actionButtonDropIndex: null,
      actionButtonDragging: false,
      actionButtonDropIndicatorTop: 0,
      chatboxMenuOpen: false,
      messageMenuIndex: null,
      greetingDragIndex: null,
      greetingDropIndex: null,
      greetingDragging: false,
      contextFields: FIELD_DEFINITIONS,
      contextMergeOptions: MERGE_OPTIONS,
      contextRoleOptions: ROLE_OPTIONS,
      contextPromptDefinitions: DEFAULT_LIFECYCLE_PROMPTS
    };
  },
  computed: {
    characterSummary() {
      return this.characterTotal === this.characterAllTotal
        ? `${this.characterAllTotal} total`
        : `${this.characterTotal} of ${this.characterAllTotal}`;
    },
    avatarPreviewUrl() {
      if (this.avatarRemovePending) return '';
      if (this.avatarPendingUrl) return this.avatarPendingUrl;
      return this.selectedCharacter?.hasAvatar ? this.selectedCharacter.avatarUrl : '';
    },
    avatarCanRemove() {
      return Boolean(this.avatarPreviewUrl);
    },
    characterEditDirty() {
      if (!this.characterEditOriginal) return false;
      if (this.avatarPendingFile || this.avatarRemovePending) return true;
      return CHARACTER_EDIT_FIELDS.some(field => this.characterFieldChanged(field));
    },
    personaOverrideInfo() {
      const id = this.characterEditForm.persona_override;
      if (!id) return null;
      return this.personas.find(persona => persona.id === id) || { id, name: id, hasAvatar: false, avatarUrl: null };
    },
    effectivePersonaId() {
      const override = this.selectedCharacter?.personaOverride;
      if (override && this.personas.some(persona => persona.id === override)) return override;
      return this.uiSettings.personaId;
    },
    activePersona() {
      const id = this.effectivePersonaId;
      return id ? this.personas.find(persona => persona.id === id) || null : null;
    },
    activeUserName() {
      return this.activePersona?.name || this.user?.name || 'User';
    },
    portraitEntity() {
      if (this.portraitTarget === 'persona' && this.activePersona) return this.activePersona;
      return this.selectedCharacter;
    },
    openChatHasAvatar() {
      if (!this.selectedChat) return false;
      if (this.selectedChat.characterId === this.selectedCharacter?.id) return Boolean(this.selectedCharacter.hasAvatar);
      return Boolean(this.selectedChat.characterAvatarUrl);
    },
    openChatAvatarUrl() {
      if (!this.selectedChat) return null;
      if (this.selectedChat.characterId === this.selectedCharacter?.id) return this.selectedCharacter.avatarUrl || null;
      return this.selectedChat.characterAvatarUrl || null;
    },
    characterGreetingList() {
      return [this.characterEditForm.first_mes, ...this.characterEditForm.alternate_greetings];
    },
    selectedGreetingText: {
      get() {
        return this.characterGreetingList[this.characterGreetingIndex] ?? '';
      },
      set(value) {
        if (this.characterGreetingIndex === 0) {
          this.characterEditForm.first_mes = value;
          return;
        }
        this.characterEditForm.alternate_greetings[this.characterGreetingIndex - 1] = value;
      }
    },
    greetingPreviewHtml() {
      const name = this.characterEditForm.name || this.selectedCharacter?.name || 'Character';
      return this.renderMarkdown(substitute(this.selectedGreetingText ?? '', name, this.activeUserName));
    },
    creatorNotesHtml() {
      const notes = String(this.characterEditForm.creator_notes ?? '');
      if (!this.uiSettings.renderNotesHtml || !notes.trim()) return '';
      return parseMarkdown(notes, { images: this.uiSettings.allowImages, html: true });
    },
    selectedProviderHasKey() {
      return this.providers.some(provider => provider.id === this.providerOriginalId && provider.hasApiKey);
    },
    selectedProviderRequiresKey() {
      return Boolean(this.selectedBackend && this.selectedBackend.requiresApiKey);
    },
    selectedBackend() {
      return this.backends.find(backend => backend.id === this.providerForm.type) || null;
    },
    selectedBackendPlaceholder() {
      return this.selectedBackend ? this.selectedBackend.baseUrlPlaceholder : 'http://localhost:8000/v1';
    },
    providerBackendSupportsModelListing() {
      return Boolean(this.selectedBackend && this.selectedBackend.supportsModelListing);
    },
    providerParameterFields() {
      return this.selectedBackend && Array.isArray(this.selectedBackend.requestParameters)
        ? this.selectedBackend.requestParameters
        : [];
    },
    providerParameterGroups() {
      const groups = [];
      for (const field of this.providerParameterFields) {
        const name = field.group || 'Parameters';
        let group = groups.find(item => item.name === name);
        if (!group) {
          group = { name, fields: [] };
          groups.push(group);
        }
        group.fields.push(field);
      }
      return groups;
    },
    providerFieldChanges() {
      const changes = {
        type: false,
        baseUrl: false,
        apiKey: false,
        defaultModel: false,
        defaultParams: false
      };
      if (this.providerOriginalId === null) return changes;

      const stored = this.providers.find(provider => provider.id === this.providerOriginalId);
      if (!stored) return changes;

      const form = this.providerForm;
      changes.type = (form.type || 'generic') !== (stored.type || 'generic');
      changes.baseUrl = form.baseUrl.trim() !== (stored.baseUrl || '');
      changes.apiKey = (Boolean(form.apiKey.trim()) && this.providerApiKeyDirty) || form.clearApiKey === true;
      changes.defaultModel = form.defaultModel.trim() !== (stored.defaultModel || '');
      changes.defaultParams = this.providerParamsChanged(form.defaultParams, stored.defaultParams);
      return changes;
    },
    providerHasChanges() {
      if (this.providerOriginalId === null) return true;
      return Object.values(this.providerFieldChanges).some(Boolean);
    },
    providerIsActive() {
      return this.providerOriginalId !== null && this.providerOriginalId === this.activeProviderId;
    },
    extensionBusy() {
      return activityBusy.value;
    },
    extensionCanCancel() {
      return activityCancellable.value;
    },
    extensionMessageBodyRenderers() {
      return [...messageBodyRenderers].sort((a, b) => (a.order || 0) - (b.order || 0));
    },
    extensionToolBodyRenderers() {
      return [...toolBodyRenderers].sort((a, b) => (a.order || 0) - (b.order || 0));
    },
    extensionReasoningBodyRenderers() {
      return [...reasoningBodyRenderers].sort((a, b) => (a.order || 0) - (b.order || 0));
    },
    extensionTabs() {
      return [...uiTabs].sort((a, b) => (a.order || 0) - (b.order || 0));
    },
    availableTools() {
      return [...registeredTools].sort((a, b) => a.name.localeCompare(b.name));
    },
    toolGroups() {
      const groups = new Map();
      for (const tool of this.availableTools) {
        const id = tool.group ? `group:${tool.group.id}` : `tool:${tool.id}`;
        let group = groups.get(id);
        if (!group) {
          group = {
            id,
            grouped: Boolean(tool.group),
            name: tool.group?.name || tool.name,
            summary: tool.group ? (tool.group.summary || '') : (tool.summary || tool.description),
            tools: []
          };
          groups.set(id, group);
        }
        group.tools.push(tool);
      }
      return [...groups.values()].map(group => ({
        ...group,
        enabled: group.tools.some(tool => this.toolsDraft[tool.id] === true)
      }));
    },
    extensionSidebarTabs() {
      return [...sidebarTabs].sort((a, b) => (a.order || 0) - (b.order || 0));
    },
    visibleExtensionSidebarTabs() {
      return this.extensionSidebarTabs.filter(tab => !tab.when || tab.when());
    },
    hasExtensionChanges() {
      return this.extensionsList.some(extension => this.extensionsDraft[extension.id] !== extension.enabled);
    },
    extensionSettingsCategories() {
      return [...settingsPanels].sort((a, b) => (a.order || 0) - (b.order || 0));
    },
    allSettingsCategories() {
      return [...this.settingsCategories, ...this.extensionSettingsCategories]
        .sort((left, right) => left.label.localeCompare(right.label, undefined, { sensitivity: 'base' }));
    },
    visibleSettingsCategories() {
      const query = this.settingsSearch.trim().toLowerCase();
      if (!query) return this.allSettingsCategories;
      return this.allSettingsCategories.filter(category => `${category.label} ${category.keywords || ''}`.toLowerCase().includes(query));
    },
    contextPromptEntries() {
      return Object.entries(this.contextPromptDefinitions).map(([key, definition]) => ({ key, ...definition }));
    },
    contextMergeDescription() {
      return this.contextMergeOptions.find(option => option.id === this.contextDoc?.merge)?.description || '';
    },
    contextDragWouldMove() {
      if (this.contextDragIndex === null || this.contextDropIndex === null) return false;
      return this.contextDropIndex !== this.contextDragIndex && this.contextDropIndex !== this.contextDragIndex + 1;
    },
    greetingDragWouldMove() {
      if (this.greetingDragIndex === null || this.greetingDropIndex === null) return false;
      return this.greetingDropIndex !== this.greetingDragIndex && this.greetingDropIndex !== this.greetingDragIndex + 1;
    },
    greetingDropMarker() {
      if (!this.greetingDragWouldMove) return null;
      const count = this.characterGreetingList.length;
      if (this.greetingDropIndex >= count) return { index: count - 1, side: 'after' };
      return { index: this.greetingDropIndex, side: 'before' };
    },
    actionButtonCatalog() {
      return buildActionButtonCatalog([...CORE_ACTION_BUTTONS, ...registeredActionButtons], this.uiSettings.actionButtons);
    },
    composerActionContext() {
      const index = this.messages.length - 1;
      return { index, message: index >= 0 ? this.messages[index] : null };
    },
    composerActionEntries() {
      const context = this.composerActionContext;
      const visible = item => this.actionButtonItemVisible(item, context.message, context.index, 'chatbox');
      return resolveActionButtonEntries(this.actionButtonCatalog, 'chatbox', 'chatboxMenu', visible);
    },
    actionButtonDragWouldMove() {
      if (this.actionButtonDragIndex === null || this.actionButtonDropIndex === null) return false;
      return this.actionButtonDropIndex !== this.actionButtonDragIndex && this.actionButtonDropIndex !== this.actionButtonDragIndex + 1;
    },
    activeSettingsCategory() {
      return this.allSettingsCategories.find(category => category.id === this.settingsCategory) || null;
    },
    activeExtensionSettingsPanel() {
      return this.extensionSettingsCategories.find(panel => panel.id === this.settingsCategory) || null;
    },
    settingsCategoryVisible() {
      return this.visibleSettingsCategories.some(category => category.id === this.settingsCategory);
    },
    lastCharacterMessageIndex() {
      for (let index = this.messages.length - 1; index >= 0; index -= 1) {
        const message = this.messages[index];
        if (message && !message.is_user && !message.is_system) return index;
      }
      return -1;
    },
    isDraftChat() {
      return Boolean(this.selectedChat && this.selectedChat.draft);
    }
  },
  watch: {
    characterSearch() {
      this.characterPage = 1;
      this.scheduleCharacterLoad();
    },
    characterSort(value, previous) {
      this.characterPage = 1;
      if (value === 'random' && previous !== 'random' && !this.loading) {
        this.characterOrderSeed = Math.floor(Math.random() * 2147483646) + 1;
      }
      this.saveCharacterListPrefs();
      this.scheduleCharacterLoad();
    },
    characterEditForm: {
      deep: true,
      handler() {
        this.scheduleCharacterTokenCounts();
      }
    },
    characterGreetingIndex() {
      this.scheduleCharacterTokenCounts(0);
    },
    activeProviderId() {
      this.scheduleCharacterTokenCounts(0);
    },
    providers() {
      this.scheduleCharacterTokenCounts(0);
    },
    backends() {
      this.scheduleCharacterTokenCounts(0);
    },
    visibleExtensionSidebarTabs(tabs) {
      if (this.sidebarTab !== 'chats' && !tabs.some(tab => tab.id === this.sidebarTab)) {
        this.sidebarTab = 'chats';
        this.savePanelState();
      }
    }
  },
  async mounted() {
    bindApp(this);
    window.addEventListener('keydown', this.handleKeydown);
    window.addEventListener('resize', this.handleResize);
    document.addEventListener('click', this.handleDocumentClick);
    await this.refreshSession();
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.handleKeydown);
    window.removeEventListener('resize', this.handleResize);
    document.removeEventListener('click', this.handleDocumentClick);
    if (this.characterLoadTimer) clearTimeout(this.characterLoadTimer);
    this.clearPendingAvatarUpload();
    this.flushUiSettingsSave();
  },
  methods: {
    isSmallScreen() {
      return window.matchMedia('(max-width: 900px)').matches;
    },
    shortTabLabel(label) {
      return shortTabLabel(label);
    },
    resizeAutosizeTextareas() {
      const elements = this.$el?.querySelectorAll('textarea.auto-grow') ?? [];
      for (const element of elements) {
        if (typeof element.autosize === 'function') element.autosize();
      }
    },
    selectCharacterEditTab(tab) {
      if (this.characterEditTab === tab) return;
      this.characterEditTab = tab;
      this.$nextTick(() => this.resizeAutosizeTextareas());
    },
    selectGreeting(index) {
      if (index < 0 || index >= this.characterGreetingList.length) return;
      this.characterGreetingIndex = index;
    },
    greetingSnippet(text) {
      const name = this.characterEditForm.name || this.selectedCharacter?.name || 'Character';
      const value = substitute(text, name, this.activeUserName).replace(/\s+/g, ' ').trim();
      return value || 'empty';
    },
    lorebookEntryTitle(entry, index) {
      return entry?.name || entry?.comment || `Entry ${index + 1}`;
    },
    lorebookPositionLabel(entry) {
      const labels = {
        before_char: 'Before character',
        after_char: 'After character',
        0: 'Before character',
        1: 'After character',
        2: "Before author's note",
        3: "After author's note",
        4: 'At depth'
      };
      const position = entry?.position;
      if (position === null || position === undefined || position === '') return '';
      return labels[position] ?? `Position ${position}`;
    },
    addGreeting() {
      this.characterEditForm.alternate_greetings.push('');
      this.characterGreetingIndex = this.characterGreetingList.length - 1;
    },
    deleteGreeting(index) {
      if (index < 0 || index >= this.characterGreetingList.length) return;
      if (index === 0) {
        if (this.characterEditForm.alternate_greetings.length) {
          this.characterEditForm.first_mes = this.characterEditForm.alternate_greetings.shift();
        } else {
          this.characterEditForm.first_mes = '';
        }
      } else {
        this.characterEditForm.alternate_greetings.splice(index - 1, 1);
      }
      if (this.characterGreetingIndex > index) this.characterGreetingIndex -= 1;
      this.characterGreetingIndex = Math.min(this.characterGreetingIndex, this.characterGreetingList.length - 1);
    },
    handleResize() {
      const small = this.isSmallScreen();
      if (small === this.wasSmall) return;
      this.wasSmall = small;
      if (small) {
        this.chatPanelOpen = false;
        this.characterPanelOpen = false;
        this.personaPanelOpen = false;
        this.toastPanelOpen = false;
        return;
      }
      this.chatPanelOpen = true;
      if (!this.characterPanelOpen && !this.personaPanelOpen && !this.toastPanelOpen) this.characterPanelOpen = true;
    },
    panelStorageKey() {
      return this.user ? `little-tavern:panels:${this.user.id}` : '';
    },
    restorePanelState() {
      const key = this.panelStorageKey();
      if (!key) return;
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem(key) || 'null');
      } catch {
        return;
      }
      if (!saved || typeof saved !== 'object') return;
      if (typeof saved.chat === 'boolean') this.chatPanelOpen = saved.chat;
      if (typeof saved.sidebarTab === 'string' && saved.sidebarTab) this.sidebarTab = saved.sidebarTab;
      if (typeof saved.characters === 'boolean') this.characterPanelOpen = saved.characters;
      if (typeof saved.personas === 'boolean') this.personaPanelOpen = saved.personas;
      if (typeof saved.toasts === 'boolean') this.toastPanelOpen = saved.toasts;
      if (this.characterPanelOpen && this.personaPanelOpen) this.personaPanelOpen = false;
      if (this.toastPanelOpen) {
        this.characterPanelOpen = false;
        this.personaPanelOpen = false;
      }
      if (typeof saved.portrait === 'boolean') this.portraitOpen = saved.portrait;
      if (saved.portraitTarget === 'persona' || saved.portraitTarget === 'character') this.portraitTarget = saved.portraitTarget;
      if (this.isSmallScreen() && this.chatPanelOpen) {
        this.characterPanelOpen = false;
        this.personaPanelOpen = false;
        this.toastPanelOpen = false;
      }
    },
    savePanelState() {
      const key = this.panelStorageKey();
      if (!key) return;
      try {
        localStorage.setItem(key, JSON.stringify({
          chat: this.chatPanelOpen,
          sidebarTab: this.sidebarTab,
          characters: this.characterPanelOpen,
          personas: this.personaPanelOpen,
          toasts: this.toastPanelOpen,
          portrait: this.portraitOpen,
          portraitTarget: this.portraitTarget
        }));
      } catch {}
    },
    characterListStorageKey() {
      return this.user ? `little-tavern:characters:${this.user.id}` : '';
    },
    restoreCharacterListPrefs() {
      const key = this.characterListStorageKey();
      if (!key) return;
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem(key) || 'null');
      } catch {
        return;
      }
      if (!saved || typeof saved !== 'object') return;
      if (CHARACTER_SORTS.includes(saved.sort)) this.characterSort = saved.sort;
      if (this.characterSort === 'random') this.characterOrderSeed = Math.floor(Math.random() * 2147483646) + 1;
    },
    saveCharacterListPrefs() {
      const key = this.characterListStorageKey();
      if (!key) return;
      try {
        localStorage.setItem(key, JSON.stringify({ sort: this.characterSort }));
      } catch {}
    },
    lastChatStorageKey() {
      return this.user ? `little-tavern:last-chat:${this.user.id}` : '';
    },
    readLastChat() {
      const key = this.lastChatStorageKey();
      if (!key) return null;
      let saved;
      try {
        saved = JSON.parse(localStorage.getItem(key) || 'null');
      } catch {
        return null;
      }
      if (!saved || typeof saved !== 'object') return null;
      if (typeof saved.characterId !== 'string' || !saved.characterId) return null;
      if (typeof saved.name !== 'string' || !saved.name) return null;
      return { characterId: saved.characterId, name: saved.name };
    },
    rememberLastChat() {
      const key = this.lastChatStorageKey();
      if (!key || !this.selectedCharacter || !this.selectedChat || this.selectedChat.draft) return;
      try {
        localStorage.setItem(key, JSON.stringify({
          characterId: this.selectedCharacter.id,
          name: this.selectedChat.name
        }));
      } catch {}
    },
    async restoreLastChat() {
      const saved = this.readLastChat();
      if (!saved) return false;
      const character = this.characters.find(item => item.id === saved.characterId) ?? await this.fetchCharacterMeta(saved.characterId);
      if (!character) return false;
      await this.selectCharacter(character, false, { chatName: saved.name, keepEmpty: true });
      return Boolean(this.selectedChat);
    },
    uiSettingsStorageKey() {
      return this.user ? `little-tavern:ui:${this.user.id}` : '';
    },
    async loadUiSettings() {
      this.uiSettingsError = '';
      let applied = false;
      try {
        const data = await httpApi.uiSettings();
        this.uiSettings = { ...this.uiSettings, ...data.settings };
        if (!data.stored) applied = await this.migrateUiSettings();
      } catch (error) {
        this.uiSettingsError = error.message;
      }
      if (!applied) this.applyUiSettings();
    },
    async migrateUiSettings() {
      const key = this.uiSettingsStorageKey();
      if (!key) return false;
      let legacy;
      try {
        legacy = JSON.parse(localStorage.getItem(key) || 'null');
      } catch {
        return false;
      }
      if (!legacy || typeof legacy !== 'object') return false;
      if (typeof legacy.blur === 'boolean') this.uiSettings.blur = legacy.blur;
      if (Number.isFinite(legacy.blurStrength)) this.uiSettings.blurStrength = Math.min(30, Math.max(0, legacy.blurStrength));
      if (Number.isFinite(legacy.fontScale)) this.uiSettings.fontScale = Math.min(1.4, Math.max(0.8, legacy.fontScale));
      if (typeof legacy.autoLoadLastChat === 'boolean') this.uiSettings.autoLoadLastChat = legacy.autoLoadLastChat;
      if (typeof legacy.allowImages === 'boolean') this.uiSettings.allowImages = legacy.allowImages;
      if (typeof legacy.hideMessageButtons === 'boolean') this.uiSettings.hideMessageButtons = legacy.hideMessageButtons;
      if (typeof legacy.customCss === 'string') this.uiSettings.customCss = legacy.customCss;
      if (typeof legacy.quoteColor === 'string') this.uiSettings.quoteColor = legacy.quoteColor;
      if (typeof legacy.italicColor === 'string') this.uiSettings.italicColor = legacy.italicColor;
      this.applyUiSettings();
      const saved = await this.saveUiSettings();
      if (saved) {
        try {
          localStorage.removeItem(key);
        } catch {}
      }
      return saved;
    },
    applyUiSettings() {
      const root = document.documentElement;
      root.classList.toggle('no-blur', !this.uiSettings.blur);
      root.style.setProperty('--tavern-blur', `${this.uiSettings.blurStrength}px`);
      root.style.setProperty('--tavern-font-scale', String(this.uiSettings.fontScale));
      root.style.setProperty('--tavern-quote-color', this.uiSettings.quoteColor);
      root.style.setProperty('--tavern-italic-color', this.uiSettings.italicColor);
      this.applyCustomCss();
    },
    applyCustomCss() {
      let element = document.getElementById('tavern-custom-css');
      if (!element) {
        element = document.createElement('style');
        element.id = 'tavern-custom-css';
        document.head.appendChild(element);
      }
      element.textContent = this.uiSettings.customCss || '';
    },
    async saveUiSettings() {
      if (!this.user) return false;
      this.uiSettingsError = '';
      try {
        const data = await httpApi.saveUiSettings({
          blur: this.uiSettings.blur,
          blurStrength: this.uiSettings.blurStrength,
          fontScale: this.uiSettings.fontScale,
          autoLoadLastChat: this.uiSettings.autoLoadLastChat,
          allowImages: this.uiSettings.allowImages,
          renderChatHtml: this.uiSettings.renderChatHtml,
          renderNotesHtml: this.uiSettings.renderNotesHtml,
          hideMessageButtons: this.uiSettings.hideMessageButtons,
          characterPageSize: this.uiSettings.characterPageSize,
          customCss: this.uiSettings.customCss,
          personaId: this.uiSettings.personaId,
          quoteColor: this.uiSettings.quoteColor,
          italicColor: this.uiSettings.italicColor,
          actionButtons: this.uiSettings.actionButtons || { order: [], placements: {} },
          toastDuration: this.uiSettings.toastDuration,
          toastAnimation: this.uiSettings.toastAnimation
        });
        this.uiSettings = { ...this.uiSettings, ...data.settings };
        return true;
      } catch (error) {
        this.showError(error.message, 'Settings not saved');
        return false;
      }
    },
    setBlur() {
      this.applyUiSettings();
      this.saveUiSettings();
    },
    setBlurStrength(value) {
      if (value === '' || value === null || value === undefined) return;
      const number = Number(value);
      if (!Number.isFinite(number)) return;
      this.uiSettings = { ...this.uiSettings, blurStrength: Math.min(30, Math.max(0, number)) };
      this.applyUiSettings();
    },
    setFontScale(value) {
      if (value === '' || value === null || value === undefined) return;
      const number = Number(value);
      if (!Number.isFinite(number)) return;
      this.uiSettings = { ...this.uiSettings, fontScale: Math.min(1.4, Math.max(0.8, number)) };
      this.applyUiSettings();
    },
    setToastDuration(value) {
      if (value === '' || value === null || value === undefined) return;
      const number = Number(value);
      if (!Number.isFinite(number)) return;
      this.uiSettings = { ...this.uiSettings, toastDuration: Math.min(30, Math.max(1, number)) };
    },
    setToastAnimation(value) {
      if (value === '' || value === null || value === undefined) return;
      const number = Number(value);
      if (!Number.isFinite(number)) return;
      this.uiSettings = { ...this.uiSettings, toastAnimation: Math.min(1000, Math.max(40, number)) };
    },
    scheduleUiSettingsSave() {
      if (this.uiSettingsSaveTimer) clearTimeout(this.uiSettingsSaveTimer);
      this.uiSettingsSaveTimer = setTimeout(() => {
        this.uiSettingsSaveTimer = null;
        this.saveUiSettings();
      }, 700);
    },
    flushUiSettingsSave() {
      if (!this.uiSettingsSaveTimer) return;
      clearTimeout(this.uiSettingsSaveTimer);
      this.uiSettingsSaveTimer = null;
      this.saveUiSettings();
    },
    async loadContext() {
      this.contextDoc = null;
      this.contextError = '';
      try {
        const data = await httpApi.context();
        this.contextDoc = data.context;
      } catch (error) {
        this.contextDoc = createDefaultContext();
        this.contextError = error.message;
      }
    },
    async saveContext() {
      if (!this.contextDoc || this.contextSaving) return false;
      this.contextSaving = true;
      this.contextError = '';
      try {
        const data = await httpApi.saveContext(this.contextDoc);
        this.contextDoc = data.context;
        return true;
      } catch (error) {
        this.showError(error.message, 'Context not saved');
        return false;
      } finally {
        this.contextSaving = false;
      }
    },
    isFixedContextBlock(block) {
      return block?.kind === 'chat' || block?.kind === 'input';
    },
    contextFieldDescription(fieldId) {
      return this.contextFields.find(field => field.id === fieldId)?.description || '';
    },
    addContextBlock(kind) {
      if (!this.contextDoc) return;
      const id = `block-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      let block;
      if (kind === 'field') {
        block = { id, kind, enabled: true, role: 'user', field: 'character.description', before: '', after: '', text: '' };
      } else if (kind === 'comment') {
        block = { id, kind, enabled: true, role: 'user', field: '', before: '', after: '', text: '' };
      } else {
        block = { id, kind: 'text', enabled: true, role: 'user', field: '', before: '', after: '', text: '' };
      }
      this.contextDoc.blocks.push(block);
      this.$nextTick(() => this.resizeAutosizeTextareas());
    },
    removeContextBlock(block) {
      if (!this.contextDoc || this.isFixedContextBlock(block)) return;
      const index = this.contextDoc.blocks.findIndex(item => item.id === block.id);
      if (index === -1) return;
      this.contextDoc.blocks.splice(index, 1);
    },
    actionButtonItemVisible(item, message, index, area) {
      if (item.core) return index >= 0 && index === this.lastCharacterMessageIndex;
      if (!item.when) return true;
      try {
        return Boolean(item.when({ message, index, area }));
      } catch (error) {
        console.error(`Action button check failed for ${item.id}`, error);
        return false;
      }
    },
    messageActionEntries(message, index) {
      const visible = item => this.actionButtonItemVisible(item, message, index, 'message');
      return resolveActionButtonEntries(this.actionButtonCatalog, 'message', 'messageMenu', visible);
    },
    actionButtonPlacementOptions(item) {
      return getActionButtonPlacementOptions(item);
    },
    setActionButtonPlacement(item, placement) {
      if (item.kind === 'dropdown' || !ACTION_PLACEMENTS.has(placement)) return;
      const rows = this.actionButtonCatalog.map(row => ({
        ...row,
        placement: row.id === item.id ? placement : row.placement
      }));
      this.uiSettings = { ...this.uiSettings, actionButtons: actionButtonLayoutFromRows(rows) };
      this.saveUiSettings();
    },
    startActionButtonDrag(index, event) {
      this.actionButtonDragIndex = index;
      this.actionButtonDropIndex = null;
      this.actionButtonDragging = true;
      if (event?.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    },
    onActionButtonDragOver(event) {
      if (!this.actionButtonDragging) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const rows = [...event.currentTarget.querySelectorAll('.action-button-row')];
      const rects = rows.map(row => row.getBoundingClientRect());
      const listRect = event.currentTarget.getBoundingClientRect();
      const scrollTop = event.currentTarget.scrollTop || 0;
      let index = rects.length;
      for (let rowIndex = 0; rowIndex < rects.length; rowIndex += 1) {
        if (event.clientY < rects[rowIndex].top + rects[rowIndex].height / 2) {
          index = rowIndex;
          break;
        }
      }
      let top = 0;
      if (rects.length === 0) {
        top = 0;
      } else if (index === 0) {
        top = rects[0].top - listRect.top + scrollTop;
      } else if (index >= rects.length) {
        top = rects[rects.length - 1].bottom - listRect.top + scrollTop;
      } else {
        top = ((rects[index - 1].bottom + rects[index].top) / 2) - listRect.top + scrollTop;
      }
      this.actionButtonDropIndex = index;
      this.actionButtonDropIndicatorTop = top;
    },
    endActionButtonDrag() {
      this.actionButtonDragIndex = null;
      this.actionButtonDropIndex = null;
      this.actionButtonDragging = false;
      this.actionButtonDropIndicatorTop = 0;
    },
    onActionButtonDrop() {
      if (this.actionButtonDragIndex === null || this.actionButtonDropIndex === null || !this.actionButtonDragWouldMove) {
        this.endActionButtonDrag();
        return;
      }
      const rows = [...this.actionButtonCatalog];
      let target = this.actionButtonDropIndex;
      if (target > this.actionButtonDragIndex) target -= 1;
      const [row] = rows.splice(this.actionButtonDragIndex, 1);
      rows.splice(target, 0, row);
      this.uiSettings = { ...this.uiSettings, actionButtons: actionButtonLayoutFromRows(rows) };
      this.endActionButtonDrag();
      this.saveUiSettings();
    },
    toggleChatboxMenu() {
      this.chatboxMenuOpen = !this.chatboxMenuOpen;
      this.messageMenuIndex = null;
    },
    toggleMessageMenu(index) {
      this.messageMenuIndex = this.messageMenuIndex === index ? null : index;
      this.chatboxMenuOpen = false;
    },
    closeActionMenus() {
      this.chatboxMenuOpen = false;
      this.messageMenuIndex = null;
    },
    triggerDropdownAction(event) {
      const button = event.currentTarget?.parentElement?.querySelector('button');
      if (button && !button.disabled) button.click();
    },
    handleDocumentClick(event) {
      if (!event.target?.closest?.('.action-dropdown')) this.closeActionMenus();
    },
    startContextBlockDrag(index, event) {
      if (!this.contextDoc) return;
      this.contextDragIndex = index;
      this.contextDropIndex = null;
      this.contextDragging = true;
      if (event?.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    },
    onContextBlockDragOver(event) {
      if (!this.contextDragging || !this.contextDoc) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const rects = [...event.currentTarget.querySelectorAll('.context-block')].map(block => block.getBoundingClientRect());
      const listRect = event.currentTarget.getBoundingClientRect();
      let index = rects.length;
      for (let blockIndex = 0; blockIndex < rects.length; blockIndex += 1) {
        if (event.clientY < rects[blockIndex].top + rects[blockIndex].height / 2) {
          index = blockIndex;
          break;
        }
      }
      let top = 0;
      if (rects.length === 0) {
        top = 0;
      } else if (index === 0) {
        top = rects[0].top - listRect.top;
      } else if (index >= rects.length) {
        top = rects[rects.length - 1].bottom - listRect.top;
      } else {
        top = ((rects[index - 1].bottom + rects[index].top) / 2) - listRect.top;
      }
      this.contextDropIndex = index;
      this.contextDropIndicatorTop = top;
    },
    endContextBlockDrag() {
      this.contextDragIndex = null;
      this.contextDropIndex = null;
      this.contextDragging = false;
      this.contextDropIndicatorTop = 0;
    },
    onContextBlockDrop() {
      if (!this.contextDoc || this.contextDragIndex === null || this.contextDropIndex === null || !this.contextDragWouldMove) {
        this.endContextBlockDrag();
        return;
      }
      let target = this.contextDropIndex;
      if (target > this.contextDragIndex) target -= 1;
      const [block] = this.contextDoc.blocks.splice(this.contextDragIndex, 1);
      this.contextDoc.blocks.splice(target, 0, block);
      this.endContextBlockDrag();
    },
    startGreetingDrag(index, event) {
      if (index < 0 || index >= this.characterGreetingList.length) return;
      this.greetingDragIndex = index;
      this.greetingDropIndex = null;
      this.greetingDragging = true;
      if (event?.dataTransfer) {
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', String(index));
      }
    },
    onGreetingDragOver(event) {
      if (!this.greetingDragging) return;
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
      const rects = [...event.currentTarget.querySelectorAll('.greeting-card')].map(card => card.getBoundingClientRect());
      if (!rects.length) return;
      let nearest = 0;
      let nearestDistance = Infinity;
      rects.forEach((rect, index) => {
        const dx = event.clientX - (rect.left + rect.width / 2);
        const dy = event.clientY - (rect.top + rect.height / 2);
        const distance = dx * dx + dy * dy;
        if (distance < nearestDistance) {
          nearest = index;
          nearestDistance = distance;
        }
      });
      const rect = rects[nearest];
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      const insertAfter = Math.abs(dx) >= Math.abs(dy) ? dx > 0 : dy > 0;
      this.greetingDropIndex = nearest + (insertAfter ? 1 : 0);
    },
    endGreetingDrag() {
      this.greetingDragIndex = null;
      this.greetingDropIndex = null;
      this.greetingDragging = false;
    },
    onGreetingDrop() {
      if (this.greetingDragIndex === null || this.greetingDropIndex === null || !this.greetingDragWouldMove) {
        this.endGreetingDrag();
        return;
      }
      this.moveGreeting(this.greetingDragIndex, this.greetingDropIndex);
      this.endGreetingDrag();
    },
    moveGreeting(fromIndex, toIndex) {
      const greetings = [...this.characterGreetingList];
      if (fromIndex < 0 || fromIndex >= greetings.length) return;
      let target = toIndex;
      if (target > fromIndex) target -= 1;
      target = Math.max(0, Math.min(target, greetings.length - 1));
      const selected = this.characterGreetingIndex;
      const [moved] = greetings.splice(fromIndex, 1);
      greetings.splice(target, 0, moved);
      this.characterEditForm.first_mes = greetings[0] ?? '';
      this.characterEditForm.alternate_greetings = greetings.slice(1);
      if (selected === fromIndex) {
        this.characterGreetingIndex = target;
      } else if (fromIndex < selected && selected < toIndex) {
        this.characterGreetingIndex = selected - 1;
      } else if (toIndex <= selected && selected < fromIndex) {
        this.characterGreetingIndex = selected + 1;
      }
    },
    resetLifecyclePrompt(key) {
      const definition = this.contextPromptDefinitions[key];
      if (!definition || !this.contextDoc) return;
      this.contextDoc.prompts[key] = { role: definition.role, text: definition.text };
    },
    async resetContext() {
      if (!this.contextDoc) return;
      if (!window.confirm('Reset the context builder to defaults?')) return;
      this.contextDoc = createDefaultContext();
      await this.saveContext();
    },
    triggerContextImport() {
      this.$refs.contextImportInput?.click();
    },
    async importContextFile(event) {
      const input = event.target;
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      this.contextError = '';
      try {
        const text = await file.text();
        this.contextDoc = parseContextTemplate(text);
        await this.saveContext();
      } catch (error) {
        this.showError(error.message, 'Import failed');
      }
    },
    exportContext() {
      if (!this.contextDoc) return;
      const template = serializeContextTemplate(this.contextDoc);
      const blob = new Blob([JSON.stringify(template, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'littletavern-context.json';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 0);
    },
    resolveLifecyclePrompt(key) {
      const definition = this.contextPromptDefinitions[key];
      if (!definition) throw new Error(`Unknown lifecycle prompt: ${key}`);
      const entry = this.contextDoc?.prompts?.[key];
      const role = entry && this.contextRoleOptions.some(option => option.id === entry.role)
        ? entry.role
        : definition.role;
      return { role, text: entry ? String(entry.text ?? '') : definition.text };
    },
    extensionGetLifecyclePrompt(key) {
      return this.resolveLifecyclePrompt(key);
    },
    onCustomCssInput() {
      this.applyUiSettings();
      this.scheduleUiSettingsSave();
    },
    handleKeydown(event) {
      if (event.key !== 'Escape') return;
      if (this.characterModalOpen) this.closeCharacterModal();
    },
    renderMarkdown(text) {
      return parseMarkdown(text, { images: this.uiSettings.allowImages, html: this.uiSettings.renderChatHtml });
    },
    substituteNames(text) {
      return substitute(text, this.selectedCharacter?.name || 'Character', this.activeUserName);
    },
    renderMessage(message) {
      return this.renderMarkdown(this.substituteNames(message?.mes ?? ''));
    },
    renderPartText(part) {
      return this.renderMarkdown(this.substituteNames(part?.text ?? ''));
    },
    renderReasoning(message) {
      return this.renderMarkdown(this.substituteNames(this.messageReasoning(message)));
    },
    messageReasoning(message) {
      const stored = reasoningOf(message);
      if (stored) return stored;
      const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
      return parts
        .filter(part => part?.type === 'reasoning' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n\n');
    },
    messageParts(message) {
      const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
      return parts.length > 0 ? parts : null;
    },
    firstTextPartIndex(message) {
      const parts = this.messageParts(message);
      if (!parts) return -1;
      return parts.findIndex(part => part.type === 'text');
    },
    toolArgumentsText(part) {
      const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
      if (!raw) return '';
      try {
        const parsed = JSON.parse(raw);
        if (isPlainObjectValue(parsed)) {
          return Object.entries(parsed)
            .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
            .join(', ');
        }
      } catch {}
      return raw;
    },
    messageNumber(index) {
      return String(index + 1).padStart(3, '0');
    },
    messageDuration(message) {
      if (!message?.gen_started || !message?.gen_finished) return '';
      const start = new Date(message.gen_started).getTime();
      const end = new Date(message.gen_finished).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
      return `${((end - start) / 1000).toFixed(1)}s`;
    },
    messageModel(message) {
      const direct = typeof message?.extra?.model === 'string' ? message.extra.model : '';
      if (direct) return direct;
      const swipeIndex = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
      const info = Array.isArray(message?.swipe_info) ? message.swipe_info[swipeIndex] : null;
      return typeof info?.extra?.model === 'string' ? info.extra.model : '';
    },
    isReasoningOpen(index) {
      return Boolean(this.openReasoning[index]);
    },
    toggleReasoning(index) {
      this.openReasoning[index] = !this.openReasoning[index];
    },
    hasMessageReasoning(index) {
      if (this.swipeTargetIndex === index) return Boolean(this.streamingReasoning);
      return Boolean(this.messageReasoning(this.messages[index]));
    },
    hasStreamingReasoning() {
      return this.streamingParts.some(part => part.type === 'reasoning' && String(part.text || '').trim());
    },
    isMessageReasoningOpen(index) {
      if (this.swipeTargetIndex === index) return this.draftReasoningOpen;
      return this.isReasoningOpen(index);
    },
    toggleMessageReasoning(index) {
      if (this.swipeTargetIndex === index) {
        this.draftReasoningOpen = !this.draftReasoningOpen;
        return;
      }
      this.toggleReasoning(index);
    },
    messageBodyRenderer(message, index) {
      return this.extensionMessageBodyRenderers.find(item => item.when(message, index)) || null;
    },
    messageBodyPartAware(message, index) {
      return this.messageBodyRenderer(message, index)?.parts === true;
    },
    resolveMessageBody(message, index) {
      return this.messageBodyRenderer(message, index)?.component || null;
    },
    resolveToolBody(part, message, index) {
      if (!part || part.hidden) return null;
      const renderer = this.extensionToolBodyRenderers.find(item => item.when(message, index, part));
      if (renderer) return renderer.component;
      if (part.error) return null;
      const tool = this.availableTools.find(item => item.name === part.name);
      return tool && tool.component ? tool.component : null;
    },
    resolveReasoningBody(message, index) {
      const renderer = this.extensionReasoningBodyRenderers.find(item => item.when(message, index));
      return renderer ? renderer.component : null;
    },
    messageName(message) {
      if (message?.is_user) return this.activeUserName;
      if (message?.name) return message.name;
      return 'Character';
    },
    initial(name) {
      const text = String(name || '?').trim();
      return (text.charAt(0) || '?').toUpperCase();
    },
    isCharacterMessage(message) {
      return Boolean(message) && !message.is_user && !message.is_system;
    },
    isUserMessage(message) {
      return Boolean(message) && message.is_user && !message.is_system;
    },
    userMessageAvatar(message) {
      if (!this.isUserMessage(message)) return null;
      return this.activePersona?.avatarUrl || null;
    },
    messageAvatar(message) {
      if (!this.isCharacterMessage(message)) return null;
      return this.openChatAvatarUrl;
    },
    chatPreview(chat) {
      return substitute(chat?.lastMessage ?? '', this.selectedCharacter?.name || 'Character', this.activeUserName);
    },
    formatDate(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString();
    },
    greetingPreviewDate() {
      return this.formatDate(new Date());
    },
    formatToastTime(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    },
    toggleChats() {
      this.toggleSidebarTab('chats');
    },
    toggleSidebarTab(id) {
      if (this.chatPanelOpen && this.sidebarTab === id) {
        this.chatPanelOpen = false;
      } else {
        this.chatPanelOpen = true;
        this.sidebarTab = id;
        if (this.isSmallScreen()) {
          this.characterPanelOpen = false;
          this.toastPanelOpen = false;
        }
      }
      this.savePanelState();
    },
    toggleCharacters() {
      this.characterPanelOpen = !this.characterPanelOpen;
      if (this.characterPanelOpen) {
        this.personaPanelOpen = false;
        this.toastPanelOpen = false;
        if (this.isSmallScreen()) this.chatPanelOpen = false;
      }
      this.savePanelState();
    },
    togglePersonas() {
      this.personaPanelOpen = !this.personaPanelOpen;
      if (this.personaPanelOpen) {
        this.characterPanelOpen = false;
        this.toastPanelOpen = false;
        if (this.isSmallScreen()) this.chatPanelOpen = false;
      }
      this.savePanelState();
    },
    toggleToasts() {
      this.toastPanelOpen = !this.toastPanelOpen;
      if (this.toastPanelOpen) {
        this.characterPanelOpen = false;
        this.personaPanelOpen = false;
        if (this.isSmallScreen()) this.chatPanelOpen = false;
      }
      this.savePanelState();
    },
    showToast({ type = 'info', title = '', message = '' } = {}) {
      const toastType = type === 'error' ? 'error' : 'info';
      const toast = {
        id: ++this.toastSeq,
        type: toastType,
        title: String(title || (toastType === 'error' ? 'Error' : 'Info')),
        message: String(message || ''),
        timestamp: Date.now(),
        leaving: false,
        timer: null
      };
      this.activeToasts.push(toast);
      this.toastHistory.unshift({
        id: toast.id,
        type: toast.type,
        title: toast.title,
        message: toast.message,
        timestamp: toast.timestamp
      });
      if (this.toastHistory.length > 20) this.toastHistory.length = 20;
      const duration = Math.max(1, Number(this.uiSettings.toastDuration) || 3.5) * 1000;
      toast.timer = setTimeout(() => this.dismissToast(toast), duration);
    },
    dismissToast(toast) {
      if (!toast || toast.leaving) return;
      if (toast.timer) {
        clearTimeout(toast.timer);
        toast.timer = null;
      }
      toast.leaving = true;
      const removeAfter = Math.max(60, Number(this.uiSettings.toastAnimation) || 120);
      setTimeout(() => {
        const index = this.activeToasts.indexOf(toast);
        if (index !== -1) this.activeToasts.splice(index, 1);
      }, removeAfter);
    },
    showErrorToast() {
      this.showToast({ type: 'error', title: 'Error', message: 'Something went wrong. Please try again.' });
    },
    showInfoToast() {
      this.showToast({ type: 'info', title: 'Info', message: 'Everything is up to date.' });
    },
    showError(message, title = 'Error') {
      this.showToast({ type: 'error', title, message: String(message || '') });
    },
    toastClass(toast) {
      return toast.type === 'error' ? 'toast-error' : 'toast-info';
    },
    togglePersona(persona) {
      if (this.extensionBusy) return;
      const personaId = this.uiSettings.personaId === persona.id ? '' : persona.id;
      this.uiSettings = { ...this.uiSettings, personaId };
      if (!personaId && this.portraitTarget === 'persona') this.portraitOpen = false;
      this.saveUiSettings();
    },
    togglePortrait(target) {
      const entity = target === 'persona' ? this.activePersona : this.selectedCharacter;
      if (!entity) return;
      if (this.portraitOpen && this.portraitTarget === target) {
        this.portraitOpen = false;
      } else {
        this.portraitTarget = target;
        this.portraitOpen = true;
      }
      this.savePanelState();
    },
    toggleCharacterPortrait() {
      this.togglePortrait('character');
    },
    togglePersonaPortrait() {
      this.togglePortrait('persona');
    },
    async selectTab(tab) {
      if (tab === 'temporary') {
        this.closeTemporaryTab();
        return;
      }
      if (this.activeTab === tab && !this.temporaryTab) return;
      this.temporaryTab = null;
      this.temporaryTabPrevious = 'chat';
      this.activeTab = tab;
      await this.$nextTick();
      this.resizeAutosizeTextareas();
      if (tab === 'character') await this.loadCharacterEditor();
      if (tab === 'connections') await this.openConnections();
      if (tab === 'context-builder' && !this.contextDoc) await this.loadContext();
      if (tab === 'extensions') await this.openExtensions();
      if (tab === 'tools') await this.loadTools();
    },
    extensionOpenTemporaryTab(tab) {
      if (!tab || typeof tab !== 'object' || Array.isArray(tab)) {
        throw new Error('Temporary tab must be an object');
      }
      if (typeof tab.label !== 'string' || !tab.label.trim()) {
        throw new Error('Temporary tab label is required');
      }
      if (!tab.component) {
        throw new Error('Temporary tab component is required');
      }
      if (this.activeTab !== 'temporary') this.temporaryTabPrevious = this.activeTab;
      this.temporaryTab = {
        label: tab.label.trim(),
        icon: typeof tab.icon === 'string' && tab.icon.trim() ? tab.icon.trim() : '',
        component: tab.component,
        props: isPlainObjectValue(tab.props) ? { ...tab.props } : {}
      };
      this.activeTab = 'temporary';
      this.$nextTick(() => this.resizeAutosizeTextareas());
      return { close: () => this.closeTemporaryTab() };
    },
    extensionCloseTemporaryTab() {
      this.closeTemporaryTab();
    },
    closeTemporaryTab() {
      const hadTemporary = Boolean(this.temporaryTab);
      const previous = this.temporaryTabPrevious || 'chat';
      this.temporaryTab = null;
      this.temporaryTabPrevious = 'chat';
      if (hadTemporary && this.activeTab === 'temporary') this.activeTab = previous;
    },
    providerParamsChanged(raw, stored) {
      let parsed;
      try {
        parsed = JSON.parse(raw || '{}');
      } catch {
        return true;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
      return JSON.stringify(parsed) !== JSON.stringify(stored || {});
    },
    scheduleCharacterTokenCounts(delay = 500) {
      if (this.characterTokenTimer) clearTimeout(this.characterTokenTimer);
      const pending = { ...this.characterTokenPending };
      for (const field of this.characterTokenStaleFields()) pending[field] = true;
      this.characterTokenPending = pending;
      const run = ++this.characterTokenRun;
      if (delay <= 0) {
        this.characterTokenTimer = null;
        this.countCharacterFields(run);
        return;
      }
      this.characterTokenTimer = setTimeout(() => {
        this.characterTokenTimer = null;
        this.countCharacterFields(run);
      }, delay);
    },
    async ensureBackendInfo() {
      if (!this.backendsLoaded) {
        try {
          await this.loadBackends();
        } catch {}
      }
      if (!this.providersLoaded) {
        try {
          await this.loadProviders();
        } catch {}
      }
    },
    currentTokenProvider() {
      return this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0] || null;
    },
    countTextWords(text) {
      const trimmed = String(text ?? '').trim();
      if (!trimmed) return 0;
      return trimmed.split(/\s+/).length;
    },
    characterTokenFields() {
      const form = this.characterEditForm;
      return [
        ['name', form.name],
        ['description', form.description],
        ['personality', form.personality],
        ['scenario', form.scenario],
        ['mes_example', form.mes_example],
        ['system_prompt', form.system_prompt],
        ['post_history_instructions', form.post_history_instructions],
        ['greeting', this.selectedGreetingText]
      ].map(([field, value]) => [field, String(value ?? '')]);
    },
    characterTokenTarget() {
      const provider = this.currentTokenProvider();
      const backend = provider ? this.backends.find(item => item.id === provider.type) : null;
      const canCountTokens = Boolean(provider && backend && backend.supportsTokenCounting);
      return {
        provider,
        canCountTokens,
        unit: canCountTokens ? 'tokens' : 'words',
        signature: provider ? `${provider.id}|${provider.type}|${provider.defaultModel || ''}` : null
      };
    },
    characterTokenStaleFields() {
      const target = this.characterTokenTarget();
      const counts = this.characterTokenProvider === target.signature ? this.characterTokenCounts : {};
      return this.characterTokenFields()
        .filter(([field, text]) => {
          const entry = counts[field];
          return !entry || entry.unit !== target.unit || entry.failed || entry.text !== text;
        })
        .map(([field]) => field);
    },
    clearCharacterTokenPending(field) {
      if (!this.characterTokenPending[field]) return;
      const pending = { ...this.characterTokenPending };
      delete pending[field];
      this.characterTokenPending = pending;
    },
    characterFieldCount(field) {
      if (this.characterTokenPending[field]) return '...';
      const entry = this.characterTokenCounts[field];
      if (!entry || !Number.isFinite(entry.count)) return '';
      const unit = entry.unit === 'tokens' ? 'token' : 'word';
      return `${entry.count} ${unit}${entry.count === 1 ? '' : 's'}`;
    },
    async countCharacterFields(run) {
      if (!this.selectedCharacter) return;
      await this.ensureBackendInfo();
      if (run !== this.characterTokenRun) return;

      const fields = this.characterTokenFields();
      const target = this.characterTokenTarget();

      if (this.characterTokenProvider !== target.signature) {
        this.characterTokenProvider = target.signature;
        this.characterTokenCounts = {};
      }

      const update = (field, entry) => {
        this.characterTokenCounts = { ...this.characterTokenCounts, [field]: entry };
        this.clearCharacterTokenPending(field);
      };
      const cached = (field, text, unit) => {
        const entry = this.characterTokenCounts[field];
        return entry && entry.unit === unit && !entry.failed && entry.text === text ? entry : null;
      };

      if (!target.canCountTokens) {
        for (const [field, text] of fields) {
          if (cached(field, text, 'words')) {
            this.clearCharacterTokenPending(field);
            continue;
          }
          update(field, { text, count: this.countTextWords(text), unit: 'words', failed: false });
        }
        return;
      }

      await Promise.all(fields.map(async ([field, text]) => {
        if (cached(field, text, 'tokens')) {
          this.clearCharacterTokenPending(field);
          return;
        }
        if (!text.trim()) {
          update(field, { text, count: 0, unit: 'tokens', failed: false });
          return;
        }
        try {
          const data = await httpApi.countTokens({ provider: target.provider.id, text });
          if (run !== this.characterTokenRun) return;
          const valid = Number.isFinite(data.count);
          update(field, {
            text,
            count: valid ? data.count : this.countTextWords(text),
            unit: valid ? 'tokens' : 'words',
            failed: !valid
          });
        } catch {
          if (run !== this.characterTokenRun) return;
          update(field, { text, count: this.countTextWords(text), unit: 'words', failed: true });
        }
      }));
    },
    characterFieldChanged(field) {
      if (!this.characterEditOriginal) return false;
      const current = this.characterEditForm[field];
      const original = this.characterEditOriginal[field];
      if (Array.isArray(current) || Array.isArray(original)) {
        const left = Array.isArray(current) ? current : [];
        const right = Array.isArray(original) ? original : [];
        if (field === 'persona_fields') {
          return [...left].sort().join('\n') !== [...right].sort().join('\n');
        }
        return left.length !== right.length || left.some((value, index) => value !== right[index]);
      }
      return current !== original;
    },
    greetingChanged(index) {
      if (!this.characterEditOriginal) return false;
      if (index >= this.characterGreetingList.length) return false;
      const originalGreetings = [this.characterEditOriginal.first_mes, ...this.characterEditOriginal.alternate_greetings];
      if (index >= originalGreetings.length) return true;
      return this.characterGreetingList[index] !== originalGreetings[index];
    },
    personaFieldChanged(fieldId) {
      if (!this.characterEditOriginal) return false;
      const current = this.characterEditForm.persona_fields ?? [];
      const original = this.characterEditOriginal.persona_fields ?? [];
      return current.includes(fieldId) !== original.includes(fieldId);
    },
    async loadCharacterEditor() {
      if (!this.selectedCharacter) {
        this.characterEditId = null;
        this.characterEditForm = emptyCharacterForm();
        this.characterEditOriginal = null;
        this.characterEditError = '';
        return;
      }
      if (this.characterEditId === this.selectedCharacter.id) return;
      this.characterEditLoading = true;
      this.characterEditError = '';
      try {
        const data = await httpApi.character(this.selectedCharacter.id);
        this.applyCharacterEditor(data.character);
        this.characterCard = data.character;
      } catch (error) {
        this.characterEditError = error.message;
        this.characterLorebook = null;
        if (this.characterEditId !== this.selectedCharacter?.id) {
          this.characterEditId = null;
          this.characterEditForm = emptyCharacterForm();
          this.characterEditOriginal = null;
        }
      } finally {
        this.characterEditLoading = false;
      }
    },
    applyCharacterEditor(card) {
      const form = characterFormFromCard(card);
      this.characterLorebook = card?.lorebook ?? null;
      this.characterTokenCounts = {};
      this.characterTokenPending = {};
      this.characterTokenProvider = null;
      this.characterEditId = card?.id ?? this.selectedCharacter?.id ?? null;
      this.characterEditForm = {
        ...form,
        alternate_greetings: [...form.alternate_greetings],
        persona_fields: [...form.persona_fields]
      };
      this.characterEditOriginal = {
        ...form,
        alternate_greetings: [...form.alternate_greetings],
        persona_fields: [...form.persona_fields]
      };
      this.characterGreetingIndex = Math.min(this.characterGreetingIndex, form.alternate_greetings.length);
      this.characterEditError = '';
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = false;
    },
    revertCharacterEditor() {
      if (!this.characterEditOriginal) return;
      this.characterEditForm = {
        ...this.characterEditOriginal,
        alternate_greetings: [...this.characterEditOriginal.alternate_greetings],
        persona_fields: [...this.characterEditOriginal.persona_fields]
      };
      this.characterGreetingIndex = Math.min(this.characterGreetingIndex, this.characterEditOriginal.alternate_greetings.length);
      this.characterEditError = '';
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = false;
    },
    setPersonaOverride() {
      if (!this.uiSettings.personaId) return;
      this.characterEditForm.persona_override = this.uiSettings.personaId;
    },
    clearPersonaOverride() {
      this.characterEditForm.persona_override = '';
    },
    async resolvePersona() {
      const id = this.effectivePersonaId;
      if (!id) return null;
      try {
        return (await httpApi.character(id)).character;
      } catch {
        return null;
      }
    },
    async deleteSelectedCharacter() {
      const character = this.selectedCharacter;
      if (!character || this.extensionBusy || this.characterEditSaving) return;
      const label = character.name || character.id;
      if (!window.confirm(`Delete "${label}" and all of its chats? This cannot be undone.`)) return;
      this.characterEditSaving = true;
      this.error = '';
      try {
        await httpApi.deleteCharacter(character.id);
        const saved = this.readLastChat();
        if (saved?.characterId === character.id) {
          try {
            localStorage.removeItem(this.lastChatStorageKey());
          } catch {}
        }
        this.clearSelection();
        await this.loadCharacters();
        if (this.characters.length > 0) await this.selectCharacter(this.characters[0], true);
      } catch (error) {
        this.showError(error.message);
      } finally {
        this.characterEditSaving = false;
      }
    },
    async saveCharacterEditor() {
      if (this.characterEditSaving || !this.selectedCharacter) return;
      if (!this.characterEditForm.name.trim()) {
        this.characterEditError = 'Name is required.';
        return;
      }
      this.characterEditSaving = true;
      this.characterEditError = '';
      const previousFirstMes = this.characterEditOriginal?.first_mes ?? '';
      const previousName = this.characterEditOriginal?.name ?? '';
      try {
        const payload = {
          ...this.characterEditForm,
          tags: this.characterEditForm.tags.split(',').map(tag => tag.trim()).filter(Boolean)
        };
        const data = await httpApi.updateCharacter(this.selectedCharacter.id, payload);
        let character = data.character;
        if (this.avatarPendingFile) {
          const avatar = await httpApi.uploadAvatar(this.selectedCharacter.id, this.avatarPendingFile);
          character = { ...character, ...avatar };
          await preloadImage(character.avatarUrl);
        }
        if (this.avatarRemovePending) {
          const avatar = await httpApi.removeAvatar(this.selectedCharacter.id);
          character = { ...character, ...avatar };
        }
        this.applyCharacterEditor(character);
        if (this.selectedCharacter) {
          this.selectedCharacter = {
            ...this.selectedCharacter,
            hasAvatar: character.hasAvatar ?? false,
            avatarUrl: character.avatarUrl ?? null
          };
        }
        this.characterCard = character;
        await this.loadCharacters();
        const updated = this.characters.find(item => item.id === this.selectedCharacter.id) ?? await this.fetchCharacterMeta(this.selectedCharacter.id);
        if (updated) this.selectedCharacter = updated;
        if (this.selectedChat) this.selectedChat.characterName = character.name;
        const greetingChanged = previousFirstMes !== (character.first_mes ?? '') || previousName !== character.name;
        if (greetingChanged && this.selectedChat && !this.selectedChat.draft && this.selectedChat.characterId === this.selectedCharacter.id && this.messages.length <= 1 && !this.isGenerating && !this.chatConflict) {
          await this.openChat({ name: this.selectedChat.name });
        }
      } catch (error) {
        this.characterEditError = error.message;
      } finally {
        this.characterEditSaving = false;
      }
    },
    async refreshSession() {
      this.loading = true;
      this.error = '';
      try {
        const [me, users] = await Promise.all([httpApi.me(), httpApi.users()]);
        this.user = me.user;
        this.users = users.users;
        if (this.user) {
          await this.loadUiSettings();
          await this.loadContext();
          await this.loadTools();
          this.restorePanelState();
          this.restoreCharacterListPrefs();
          await this.loadCharacters();
          if (this.uiSettings.autoLoadLastChat) await this.restoreLastChat();
        }
      } catch (error) {
        this.error = error.message;
      } finally {
        if (this.selectedChat) this.initialScrollPending = true;
        this.loading = false;
      }
      if (this.selectedChat) this.settleInitialChatScroll();
    },
    async settleInitialChatScroll() {
      await this.$nextTick();
      if (document.fonts) {
        try {
          await document.fonts.load('16px "Noto Sans"');
          await document.fonts.load('italic 16px "Noto Sans"');
          await document.fonts.ready;
        } catch {}
      }
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (!this.selectedChat) {
        this.initialScrollPending = false;
        return;
      }
      this.scrollMessagesToBottom(true);
      await this.$nextTick();
      this.initialScrollPending = false;
    },
    async createUser() {
      if (!this.newUserName) return;
      this.error = '';
      try {
        await httpApi.createUser(this.newUserName);
        window.location.reload();
      } catch (error) {
        this.error = error.message;
      }
    },
    async selectUser(profile) {
      this.error = '';
      try {
        await httpApi.selectUser(profile.id);
        window.location.reload();
      } catch (error) {
        this.error = error.message;
      }
    },
    async switchProfile() {
      if (this.extensionBusy) return;
      try {
        await httpApi.logout();
      } catch {}
      window.location.reload();
    },
    async loadCharacters() {
      const data = await httpApi.characters({
        q: this.characterSearch.trim(),
        sort: this.characterSort,
        page: this.characterPage,
        pageSize: this.uiSettings.characterPageSize,
        seed: this.characterSort === 'random' ? this.characterOrderSeed : undefined
      });
      this.characters = data.characters;
      this.personas = data.personas;
      this.characterTotal = data.total;
      this.characterAllTotal = data.allTotal;
      this.characterPageCount = data.pageCount;
      this.characterPage = data.page;
      if (this.characterSort === 'random' && Number.isFinite(data.seed)) this.characterOrderSeed = data.seed;
      if (this.selectedCharacter) {
        const current = data.characters.find(character => character.id === this.selectedCharacter.id);
        if (current) this.selectedCharacter = current;
      }
      if (this.uiSettings.personaId && !this.personas.some(persona => persona.id === this.uiSettings.personaId)) {
        this.uiSettings = { ...this.uiSettings, personaId: '' };
        if (this.portraitTarget === 'persona') this.portraitOpen = false;
        this.saveUiSettings();
      }
    },
    scheduleCharacterLoad() {
      if (this.loading) return;
      if (this.characterLoadTimer) clearTimeout(this.characterLoadTimer);
      this.characterLoadTimer = setTimeout(() => {
        this.characterLoadTimer = null;
        this.loadCharacters().catch(error => {
          this.showError(error.message);
        });
      }, 200);
    },
    async fetchCharacterMeta(characterId) {
      try {
        const data = await httpApi.characterMeta(characterId);
        return data.character ?? null;
      } catch {
        return null;
      }
    },
    async goToCharacterPage(page) {
      const next = Math.min(Math.max(1, page), this.characterPageCount);
      if (next === this.characterPage) return;
      this.characterPage = next;
      try {
        await this.loadCharacters();
      } catch (error) {
        this.showError(error.message);
      }
    },
    setCharacterPageSize() {
      const previous = this.uiSettings.characterPageSize;
      const size = Math.min(200, Math.max(5, Math.round(Number(this.uiSettings.characterPageSize) || 20)));
      this.uiSettings = { ...this.uiSettings, characterPageSize: size };
      this.saveUiSettings();
      if (size === previous) return;
      this.characterPage = 1;
      this.loadCharacters().catch(error => {
        this.showError(error.message);
      });
    },
    async reloadCharacters() {
      if (this.extensionBusy) return;
      this.error = '';
      const previous = this.selectedCharacter;
      try {
        await this.loadCharacters();
        if (!previous) return;
        const next = this.characters.find(character => character.id === previous.id) ?? await this.fetchCharacterMeta(previous.id);
        if (!next) {
          this.clearSelection();
          if (this.characters.length > 0) await this.selectCharacter(this.characters[0], true);
          return;
        }
        this.selectedCharacter = next;
        await this.loadChats(next);
        const stillOpen = this.selectedChat && this.chats.some(chat => chat.name === this.selectedChat.name);
        if (!stillOpen) {
          const hadChat = Boolean(this.selectedChat);
          this.selectedChat = null;
          this.messages = [];
          this.chatHeader = null;
          this.chatRevision = null;
          this.chatWarnings = [];
          if (hadChat) emitExtensionEvent('chatClosed', {});
          await this.startNewChat();
        }
      } catch (error) {
        this.showError(error.message);
      }
    },
    async selectCharacter(character, openFirst = false, options = {}) {
      if (this.extensionBusy) return;
      this.closeTemporaryTab();
      this.error = '';
      const preferredChatName = typeof options.chatName === 'string' ? options.chatName : '';
      const keepEmpty = options.keepEmpty === true;
      const hadChat = Boolean(this.selectedChat);
      const keepChatVisible = this.activeTab === 'chat' && hadChat;
      const shouldLoadEditor = this.activeTab === 'character' && this.characterEditId !== character.id;
      this.selectedCharacter = character;
      if (keepChatVisible) {
        this.chatLoading = true;
      } else {
        this.selectedChat = null;
        this.chatHeader = null;
        this.chatRevision = null;
        this.chatWarnings = [];
        this.messages = [];
        this.chats = [];
      }
      this.characterCard = null;
      if (this.characterEditId !== character.id) this.characterLorebook = null;
      if (shouldLoadEditor) this.characterEditLoading = true;
      this.characterEditError = '';
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = false;
      this.avatarError = '';
      this.draftMessage = '';
      this.openReasoning = [];
      this.resetStreamState();
      this.chatConflict = null;
      this.generationStartedAt = null;
      if (hadChat) emitExtensionEvent('chatClosed', {});
      if (this.isSmallScreen()) {
        this.characterPanelOpen = false;
        this.chatPanelOpen = true;
      }
      try {
        await this.loadChats(character);
        let opened = false;
        if (preferredChatName) {
          const preferred = this.chats.find(chat => chat.name === preferredChatName && !chat.error);
          if (preferred) {
            await this.openChat(preferred);
            opened = Boolean(this.selectedChat && this.selectedChat.name === preferred.name);
          }
        }
        if (!opened && openFirst && this.uiSettings.autoLoadLastChat) {
          const latest = this.chats.find(chat => !chat.error);
          if (latest) {
            await this.openChat(latest);
            opened = Boolean(this.selectedChat && this.selectedChat.name === latest.name);
          }
        }
        if (!opened) {
          this.selectedChat = null;
          this.chatHeader = null;
          this.chatRevision = null;
          this.chatWarnings = [];
          this.messages = [];
          if (!keepEmpty) await this.startNewChat();
        }
      } catch (error) {
        this.showError(error.message);
        this.selectedChat = null;
        this.chatHeader = null;
        this.chatRevision = null;
        this.chatWarnings = [];
        this.messages = [];
        this.chats = [];
      } finally {
        if (keepChatVisible) this.chatLoading = false;
      }
      if (this.activeTab === 'character') await this.loadCharacterEditor();
    },
    async loadChats(character) {
      const data = await httpApi.chats(character.id);
      this.chats = data.chats;
    },
    async renameChat(chat) {
      if (!this.selectedCharacter) return;
      const input = window.prompt('Rename chat', chat.name);
      if (input === null) return;
      const name = input.trim();
      if (!name || name === chat.name) return;
      this.error = '';
      try {
        const data = await httpApi.renameChat(this.selectedCharacter.id, chat.name, name);
        if (this.selectedChat && !this.selectedChat.draft && this.selectedChat.name === chat.name) {
          this.selectedChat = { ...this.selectedChat, name: data.chat.name };
          this.rememberLastChat();
        }
        await this.loadChats(this.selectedCharacter);
      } catch (error) {
        this.showError(error.message);
      }
    },
    async deleteChat(chat) {
      if (!this.selectedCharacter) return;
      if (!window.confirm(`Delete chat "${chat.name}"?`)) return;
      this.error = '';
      try {
        await httpApi.deleteChat(this.selectedCharacter.id, chat.name);
        const wasSelected = this.selectedChat && !this.selectedChat.draft && this.selectedChat.name === chat.name;
        await this.loadChats(this.selectedCharacter);
        if (wasSelected) {
          try {
            localStorage.removeItem(this.lastChatStorageKey());
          } catch {}
          this.selectedChat = null;
          this.chatHeader = null;
          this.chatRevision = null;
          this.chatWarnings = [];
          this.messages = [];
          emitExtensionEvent('chatClosed', {});
          await this.startNewChat();
        }
      } catch (error) {
        this.showError(error.message);
      }
    },
    downloadChat(chat) {
      if (!this.selectedCharacter) return;
      const link = document.createElement('a');
      link.href = httpApi.chatDownloadUrl(this.selectedCharacter.id, chat.name);
      link.download = `${chat.name}.jsonl`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    },
    async startNewChat() {
      if (this.extensionBusy || !this.selectedCharacter) return;
      this.closeTemporaryTab();
      this.error = '';
      this.chatLoading = true;
      try {
        const card = await this.ensureCharacterCard();
        const greetings = [String(card.first_mes ?? '')];
        if (Array.isArray(card.alternate_greetings)) {
          greetings.push(...card.alternate_greetings.map(greeting => String(greeting ?? '')));
        }
        const available = greetings.filter(greeting => greeting.trim());
        this.selectedChat = {
          characterId: this.selectedCharacter.id,
          characterName: card.name,
          characterAvatarUrl: this.selectedCharacter.avatarUrl || null,
          name: 'New chat',
          draft: true
        };
        this.chatHeader = { chat_metadata: {}, user_name: 'unused', character_name: 'unused' };
        this.chatRevision = null;
        this.chatWarnings = [];
        this.messages = available.length > 0 ? [createDraftGreetingMessage(card.name, available)] : [];
        this.persistedImages = new Map();
        this.serverImages = new Set();
        this.openReasoning = [];
        this.resetStreamState();
        this.chatConflict = null;
        this.generationStartedAt = null;
        emitExtensionEvent('chatOpened', {
          chat: this.chatInfo(),
          messages: cloneMessages(this.messages)
        });
        this.scrollMessagesToLastMessage();
        this.$nextTick(() => this.$refs.composerInput?.focus());
      } catch (error) {
        this.showError(error.message);
      } finally {
        this.chatLoading = false;
      }
    },
    async openChat(chat) {
      if (this.extensionBusy) return false;
      this.lastErrorMessage = '';
      if (chat.error) {
        this.lastErrorMessage = chat.error;
        this.showError(chat.error);
        return false;
      }
      if (!this.selectedCharacter) return false;
      this.closeTemporaryTab();
      this.chatLoading = true;
      this.error = '';
      try {
        const data = await httpApi.chat(this.selectedCharacter.id, chat.name);
        this.selectedChat = {
          characterId: this.selectedCharacter.id,
          characterName: this.selectedCharacter.name,
          characterAvatarUrl: this.selectedCharacter.avatarUrl || null,
          name: chat.name
        };
        this.chatHeader = data.header;
        this.chatRevision = data.revision;
        this.messages = data.messages;
        this.persistedImages = collectMessageImages(this.messages);
        this.serverImages = new Set(this.persistedImages.keys());
        this.chatWarnings = data.warnings || [];
        this.openReasoning = [];
        this.resetStreamState();
        this.chatConflict = null;
        this.generationStartedAt = null;
        try {
          const card = await this.ensureCharacterCard();
          const migrated = withGreetingSwipes(this.messages, card);
          if (migrated) this.messages = migrated;
        } catch {}
        emitExtensionEvent('chatOpened', {
          chat: this.chatInfo(),
          messages: cloneMessages(this.messages)
        });
        if (this.isSmallScreen()) this.chatPanelOpen = false;
        this.rememberLastChat();
        this.scrollMessagesToLastMessage();
        this.$nextTick(() => this.$refs.composerInput?.focus());
        return true;
      } catch (error) {
        this.lastErrorMessage = error.message;
        this.showError(error.message);
        return false;
      } finally {
        this.chatLoading = false;
      }
    },
    clearSelection() {
      this.closeTemporaryTab();
      const hadChat = Boolean(this.selectedChat);
      this.selectedCharacter = null;
      this.selectedChat = null;
      this.chats = [];
      this.messages = [];
      this.chatHeader = null;
      this.chatRevision = null;
      this.chatWarnings = [];
      this.persistedImages = new Map();
      this.serverImages = new Set();
      this.closeImageDialog();
      this.characterCard = null;
      this.characterLorebook = null;
      this.characterEditId = null;
      this.characterEditForm = emptyCharacterForm();
      this.characterEditOriginal = null;
      this.characterEditError = '';
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = false;
      this.characterGreetingIndex = 0;
      this.avatarError = '';
      this.draftMessage = '';
      this.openReasoning = [];
      this.resetStreamState();
      this.chatConflict = null;
      this.generationStartedAt = null;
      if (hadChat) emitExtensionEvent('chatClosed', {});
    },
    resetStreamState() {
      this.streamingText = '';
      this.streamingReasoning = '';
      this.streamingParts = [];
      this.streamingHasContent = false;
      this.draftReasoningOpen = false;
      this.swipeTargetIndex = null;
      streamParser = null;
    },
    appendStreamingText(text) {
      let part = this.streamingParts[this.streamingParts.length - 1];
      if (!part || part.type !== 'text') {
        part = { type: 'text', text: '', blocks: [], draft: '' };
        this.streamingParts.push(part);
        streamParser = new MarkdownStreamParser({ images: this.uiSettings.allowImages, html: this.uiSettings.renderChatHtml });
      }
      part.text += text;
      const result = streamParser.feed(text);
      if (result.newHtmlLines.length) part.blocks.push(...result.newHtmlLines);
      part.draft = result.currentLineHtml;
      this.streamingText += text;
      if (!this.streamingHasContent) {
        this.streamingHasContent = true;
        this.draftReasoningOpen = false;
      }
    },
    appendStreamingReasoning(text) {
      let part = this.streamingParts[this.streamingParts.length - 1];
      if (!part || part.type !== 'reasoning') {
        part = { type: 'reasoning', text: '' };
        this.streamingParts.push(part);
        this.draftReasoningOpen = true;
      }
      part.text += text;
      this.streamingReasoning += text;
    },
    streamingToolPart(part) {
      const item = {
        type: 'tool',
        callId: part.callId || '',
        name: part.name || '',
        arguments: part.arguments || '',
        result: part.result || '',
        display: part.display || '',
        error: part.error || ''
      };
      if (isPlainObjectValue(part.data)) item.data = JSON.parse(JSON.stringify(part.data));
      if (part.hidden === true) item.hidden = true;
      if (part.pending === true) {
        item.pending = true;
        if (typeof part.pendingLabel === 'string') item.pendingLabel = part.pendingLabel;
      }
      return item;
    },
    pushStreamingTool(part) {
      this.streamingParts.push(this.streamingToolPart(part));
      this.scrollMessagesToBottom();
    },
    replaceStreamingTool(callId, part) {
      const item = this.streamingToolPart(part);
      const index = this.streamingParts.findIndex(current => current.type === 'tool' && current.callId === callId);
      if (index === -1) {
        this.streamingParts.push(item);
      } else {
        this.streamingParts.splice(index, 1, item);
      }
      this.scrollMessagesToBottom();
    },
    scrollMessagesToBottom(force = false) {
      if (!this.followChatEnd && !force) return;
      this.followChatEnd = true;
      this.$nextTick(() => {
        const element = this.$refs.messagesEl;
        if (!element) return;
        element.scrollTop = element.scrollHeight;
        this.programmaticScrollTop = element.scrollTop;
      });
    },
    scrollMessagesToLastMessage() {
      this.$nextTick(() => {
        const element = this.$refs.messagesEl;
        if (!element) return;
        const containerTop = element.getBoundingClientRect().top;
        const messages = element.querySelectorAll('.message[data-message-index]');
        const lastMessage = messages[messages.length - 1];
        const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
        const lastMessageTop = lastMessage
          ? lastMessage.getBoundingClientRect().top - containerTop + element.scrollTop
          : 0;
        element.scrollTop = Math.min(maxScroll, Math.max(0, lastMessageTop));
        this.programmaticScrollTop = element.scrollTop;
        this.followChatEnd = maxScroll - element.scrollTop <= 8;
      });
    },
    onMessagesScroll(event) {
      const element = event.target;
      if (!element) return;
      if (this.programmaticScrollTop !== null && Math.abs(element.scrollTop - this.programmaticScrollTop) <= 1) {
        this.programmaticScrollTop = null;
        return;
      }
      this.programmaticScrollTop = null;
      this.followChatEnd = element.scrollHeight - element.scrollTop - element.clientHeight <= 8;
    },
    scrollMessageIntoView(index) {
      this.$nextTick(() => {
        const element = this.$el?.querySelector(`[data-message-index="${index}"]`);
        if (element) element.scrollIntoView({ block: 'nearest' });
      });
    },
    refreshChatSummary(messages = this.messages) {
      if (!this.selectedChat || this.selectedChat.draft) return;
      const summary = this.chats.find(chat => chat.name === this.selectedChat.name);
      if (!summary) return;
      const last = messages[messages.length - 1];
      summary.messageCount = messages.length;
      summary.lastMessage = typeof last?.mes === 'string' ? last.mes.slice(0, 400) : '';
      summary.lastDate = typeof last?.send_date === 'string' ? last.send_date : null;
      summary.revision = this.chatRevision;
    },
    async ensureCharacterCard() {
      if (this.characterCard && this.characterCard.id === this.selectedCharacter.id) {
        return this.characterCard;
      }
      const data = await httpApi.character(this.selectedCharacter.id);
      this.characterCard = data.character;
      return data.character;
    },
    async persistChat(messages = this.messages, options = {}) {
      if (!this.selectedChat || !this.selectedCharacter) return;
      if (this.selectedChat.draft) {
        const data = await httpApi.createChat(this.selectedCharacter.id, {
          header: options.header ?? this.chatHeader,
          messages: cloneMessages(messages)
        });
        const chat = data.chat;
        this.chatHeader = chat.header ?? this.chatHeader;
        this.chatRevision = chat.revision;
        this.chatWarnings = Array.isArray(chat.warnings) ? chat.warnings : [];
        this.selectedChat = { ...this.selectedChat, name: chat.name, draft: false };
        this.rememberLastChat();
        try {
          await this.loadChats(this.selectedCharacter);
        } catch (error) {
          this.showError(error.message);
        }
        this.refreshChatSummary(messages);
        await this.reconcileChatImages(messages);
        return;
      }
      try {
        const data = await httpApi.saveChat(this.selectedCharacter.id, this.selectedChat.name, {
          header: options.header ?? this.chatHeader,
          messages,
          expectedRevision: options.force ? undefined : this.chatRevision,
          force: options.force === true
        });
        this.chatRevision = data.revision;
        if (Array.isArray(data.warnings) && data.warnings.length > 0) {
          this.chatWarnings = data.warnings;
        }
        this.refreshChatSummary(messages);
        await this.reconcileChatImages(messages);
      } catch (error) {
        if (error.status === 409 && !options.force) {
          this.chatConflict = {
            message: error.message,
            messages: cloneMessages(messages),
            header: this.chatHeader === null || this.chatHeader === undefined ? this.chatHeader : cloneMessages(this.chatHeader),
            source: options.source || ''
          };
        }
        throw error;
      }
    },
    chatInfo() {
      if (!this.selectedChat || !this.selectedCharacter) return null;
      return {
        name: this.selectedChat.name,
        characterId: this.selectedCharacter.id,
        characterName: this.selectedCharacter.name,
        revision: this.chatRevision,
        draft: Boolean(this.selectedChat.draft)
      };
    },
    extensionGetMessages() {
      return cloneMessages(this.messages);
    },
    extensionGetChat() {
      return this.chatInfo();
    },
    extensionGetChatHeader() {
      if (this.chatHeader === null || this.chatHeader === undefined) return null;
      return cloneMessages(this.chatHeader);
    },
    async extensionCreateChat(options = {}) {
      if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
      if (!isPlainObjectValue(options)) throw new Error('options must be an object');
      if (this.chatConflict) throw new Error('Resolve the chat conflict first');
      if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
      if (this.extensionBusy) throw new Error('Another extension action is running');
      const name = typeof options.name === 'string' ? options.name.trim() : '';
      const header = isPlainObjectValue(options.header) ? cloneMessages(options.header) : null;
      const messages = Array.isArray(options.messages) ? cloneMessages(options.messages) : null;
      const data = await httpApi.createChat(this.selectedCharacter.id, {
        ...(name ? { name } : {}),
        ...(header ? { header } : {}),
        ...(messages ? { messages } : {})
      });
      try {
        await this.loadChats(this.selectedCharacter);
      } catch (error) {
        this.showError(error.message);
      }
      if (!(await this.openChat({ name: data.chat.name }))) {
        throw new Error(this.lastErrorMessage || 'Failed to open the new chat');
      }
      return this.chatInfo();
    },
    async extensionOpenChat(name) {
      if (typeof name !== 'string' || !name.trim()) throw new Error('Chat name is required');
      if (!this.selectedCharacter) throw new Error('No character is selected');
      if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
      if (this.extensionBusy) throw new Error('Another extension action is running');
      if (!(await this.openChat({ name: name.trim() }))) {
        throw new Error(this.lastErrorMessage || 'Failed to open the chat');
      }
      return this.chatInfo();
    },
    extensionGetComposerDraft() {
      return this.draftMessage;
    },
    extensionSetComposerDraft(value) {
      const text = String(value ?? '');
      this.draftMessage = text;
      this.$nextTick(() => {
        const element = this.$refs.composerInput;
        if (!element) return;
        element.scrollTop = element.scrollHeight;
        if (typeof element.setSelectionRange === 'function') {
          try {
            element.setSelectionRange(text.length, text.length);
          } catch {}
        }
      });
    },
    async cacheChatImage(record) {
      if (!record || imageMemory.has(record.id)) return;
      try {
        const response = await fetch(record.url, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
        const blob = await response.blob();
        const dataUrl = await blobToDataUrl(blob);
        rememberImage(record.id, blob, dataUrl);
      } catch (error) {
        console.error('Failed to cache removed chat image', error);
      }
    },
    async reconcileChatImages(messages) {
      if (!this.selectedCharacter) return;
      const characterId = this.selectedCharacter.id;
      const next = collectMessageImages(messages);
      const previous = this.persistedImages instanceof Map ? this.persistedImages : new Map();
      const server = this.serverImages instanceof Set ? this.serverImages : new Set();

      for (const [id, record] of previous) {
        if (next.has(id)) continue;
        await this.cacheChatImage(record);
        if (!server.has(id)) continue;
        try {
          await httpApi.deleteCharacterImage(characterId, id);
        } catch (error) {
          console.error('Failed to delete chat image', error);
        }
        server.delete(id);
      }

      for (const [id] of next) {
        if (previous.has(id)) continue;
        if (server.has(id)) continue;
        const cached = imageMemory.get(id);
        if (!cached?.blob) {
          server.add(id);
          continue;
        }
        try {
          await httpApi.uploadCharacterImage(characterId, cached.blob, { id });
          server.add(id);
        } catch (error) {
          console.error('Failed to restore chat image', error);
        }
      }

      this.persistedImages = next;
      this.serverImages = server;
    },
    async uploadMessageImage(image) {
      if (!this.selectedCharacter) throw new Error('No character is selected');
      const mime = typeof image.mime === 'string' && image.mime ? image.mime : 'image/png';
      const blob = base64ToBlob(image.base64, mime);
      let upload;
      try {
        const data = await httpApi.uploadCharacterImage(this.selectedCharacter.id, blob);
        upload = data?.image;
        if (!upload?.id || !upload?.url) throw new Error('Image upload failed');
      } catch (error) {
        throw new Error(error.message || 'Image upload failed');
      }

      const record = {
        id: upload.id,
        url: upload.url,
        mime: upload.mime || mime,
        width: Number.isInteger(image.width) ? image.width : null,
        height: Number.isInteger(image.height) ? image.height : null,
        createdAt: new Date().toISOString()
      };
      const imageMime = upload.mime || mime;
      rememberImage(record.id, blob, `data:${imageMime};base64,${image.base64}`);
      this.serverImages.add(record.id);
      return record;
    },
    async attachGeneratedImages(index, images) {
      if (!Array.isArray(images) || images.length === 0) return;
      const message = this.messages[index];
      if (!message) return;
      for (const image of images) {
        try {
          const record = await this.uploadMessageImage(image);
          addMessageImage(message, record);
        } catch (error) {
          console.error('Failed to attach generated image', error);
        }
      }
    },
    async extensionAttachImage(index, image, options = {}) {
      if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
      if (this.chatConflict) throw new Error('Resolve the chat conflict first');
      if (this.isGenerating) throw new Error('Cannot change messages while generating');
      if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
        throw new Error('Message not found');
      }
      if (!image || typeof image !== 'object' || typeof image.base64 !== 'string' || !image.base64) {
        throw new Error('Image data is required');
      }

      const record = await this.uploadMessageImage(image);
      const previousMessages = this.messages;
      const previousRevision = this.chatRevision;
      const messages = cloneMessages(this.messages);
      addMessageImage(messages[index], record);
      this.messages = messages;
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.chatRevision = previousRevision;
          this.refreshChatSummary();
          this.serverImages.delete(record.id);
          imageMemory.delete(record.id);
          try {
            await httpApi.deleteCharacterImage(this.selectedCharacter.id, record.id);
          } catch (cleanupError) {
            console.error('Failed to remove unused chat image', cleanupError);
          }
        }
        throw error;
      }

      const chat = this.chatInfo();
      this.scrollMessagesToBottom();
      emitExtensionEvent('messagesChanged', {
        source: options.source || 'image-add',
        messages: cloneMessages(this.messages),
        chat
      });
      return record;
    },
    async extensionRemoveImage(index, imageId, options = {}) {
      if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
      if (this.chatConflict) throw new Error('Resolve the chat conflict first');
      if (this.isGenerating) throw new Error('Cannot change messages while generating');
      if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
        throw new Error('Message not found');
      }
      if (typeof imageId !== 'string' || !imageId) throw new Error('Image id is required');
      const previousMessages = this.messages;
      const previousRevision = this.chatRevision;
      const messages = cloneMessages(this.messages);
      removeMessageImageRecord(messages[index], imageId);
      this.messages = messages;
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.chatRevision = previousRevision;
          this.refreshChatSummary();
        }
        throw error;
      }
      const chat = this.chatInfo();
      emitExtensionEvent('messagesChanged', {
        source: options.source || 'image-remove',
        messages: cloneMessages(this.messages),
        chat
      });
      return chat;
    },
    messageImages(message) {
      return messageImageRecords(message);
    },
    messageImageSrc(image) {
      return imageMemory.get(image?.id)?.dataUrl || image?.url || '';
    },
    openImageDialog(image) {
      const src = this.messageImageSrc(image);
      if (!src) return;
      this.imageDialogSrc = src;
      this.imageDialogAlt = 'Attached image';
      this.imageDialogOpen = true;
    },
    closeImageDialog() {
      this.imageDialogOpen = false;
      this.imageDialogSrc = '';
      this.imageDialogAlt = '';
    },
    async removeMessageImage(index, imageId) {
      if (this.extensionBusy || this.isGenerating || this.chatLoading || this.chatConflict) return;
      try {
        await this.extensionRemoveImage(index, imageId, { source: 'image-remove' });
      } catch (error) {
        this.showError(error.message);
      }
    },
    async extensionReplaceMessages(messages, options = {}) {
      if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
      if (this.chatConflict) throw new Error('Resolve the chat conflict first');
      if (this.isGenerating) throw new Error('Cannot change messages while generating');
      if (!Array.isArray(messages)) throw new Error('messages must be an array');
      const previousMessages = this.messages;
      const previousRevision = this.chatRevision;
      this.messages = cloneMessages(messages);
      if (options.resetReasoning) this.openReasoning = [];
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.chatRevision = previousRevision;
          this.refreshChatSummary();
        }
        throw error;
      }
      const chat = this.chatInfo();
      this.scrollMessagesToBottom();
      emitExtensionEvent('messagesChanged', {
        source: options.source || 'extension',
        messages: cloneMessages(this.messages),
        chat
      });
      return chat;
    },
    async extensionRemoveMessage(index, options = {}) {
      if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
      if (this.chatConflict) throw new Error('Resolve the chat conflict first');
      if (this.isGenerating) throw new Error('Cannot change messages while generating');
      const message = this.messages[index];
      if (!message) throw new Error('Message not found');
      const previousMessages = this.messages;
      const previousRevision = this.chatRevision;
      this.messages = this.messages.filter((item, itemIndex) => itemIndex !== index);
      this.openReasoning = [];
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.chatRevision = previousRevision;
          this.refreshChatSummary();
        }
        throw error;
      }
      const chat = this.chatInfo();
      this.scrollMessagesToBottom();
      emitExtensionEvent('messagesChanged', {
        source: options.source || 'delete',
        messages: cloneMessages(this.messages),
        chat
      });
      return chat;
    },
    extensionNotify(message) {
      this.showError(String(message));
    },
    extensionShowToast(toast) {
      this.showToast(toast);
    },
    async extensionBuildMessageContext(index, options = {}) {
      if (!Number.isInteger(index) || index < 0) throw new Error('Invalid message index');
      if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
      const message = this.messages[index];
      if (!message) throw new Error('Message not found');
      if (!isPlainObjectValue(options)) options = {};

      const extra = isPlainObjectValue(message.extra) ? JSON.parse(JSON.stringify(message.extra)) : {};
      const stored = isPlainObjectValue(message.extra?.promptContext) ? message.extra.promptContext : null;
      if (options.skipStored !== true && stored && Array.isArray(stored.messages) && stored.messages.length > 0) {
        return {
          messages: JSON.parse(JSON.stringify(stored.messages)),
          segments: Array.isArray(stored.segments) ? JSON.parse(JSON.stringify(stored.segments)) : undefined,
          tools: Array.isArray(stored.tools) ? JSON.parse(JSON.stringify(stored.tools)) : [],
          extra,
          userName: typeof stored.userName === 'string' ? stored.userName : this.activeUserName,
          characterName: typeof stored.characterName === 'string' ? stored.characterName : this.selectedCharacter.name,
          targetIndex: index,
          targetIsUser: Boolean(message.is_user),
          totalMessages: this.messages.length,
          stored: true
        };
      }

      const card = await this.ensureCharacterCard();
      const persona = await this.resolvePersona();
      const includeTarget = options.includeTarget === true;
      const end = includeTarget ? index + 1 : (message.is_user ? index + 1 : index);
      const previous = index > 0 ? this.messages[index - 1] : null;
      const storedContinuation = message.extra?.continuation;
      const continuation = typeof options.continuation === 'boolean'
        ? options.continuation
        : (includeTarget ? false : (storedContinuation === true || (
          storedContinuation === undefined &&
          !message.is_user &&
          previous &&
          !previous.is_user &&
          !previous.is_system
        )));
      const mode = typeof options.mode === 'string' && options.mode ? options.mode : 'inspect';
      const history = applyPromptTransforms(this.messages.slice(0, end), {
        chat: this.chatInfo(),
        characterName: this.selectedCharacter.name,
        userName: this.activeUserName,
        mode,
        targetIndex: index,
        targetMessage: message,
        allMessages: this.messages,
        end
      });
      const inputIndex = message.is_user && mode !== 'impersonate' && mode !== 'continue' && history.length > 0
        ? history.length - 1
        : -1;
      const append = [];
      if (typeof options.appendPrompt === 'string' && options.appendPrompt.trim()) {
        append.push({
          role: options.appendRole || 'user',
          text: options.appendPrompt,
          category: typeof options.appendCategory === 'string' && options.appendCategory ? options.appendCategory : 'extension'
        });
      }
      const built = buildPromptWithSegments(card, this.activeUserName, history, persona, {
        layout: this.contextDoc,
        inputIndex,
        append,
        continuation: this.contextDoc ? false : continuation
      });
      let tools = [];
      try {
        await this.ensureToolsLoaded();
        tools = this.enabledToolDefinitions();
      } catch {}

      return {
        messages: built.messages,
        segments: built.segments,
        tools,
        extra,
        userName: this.activeUserName,
        characterName: this.selectedCharacter.name,
        targetIndex: index,
        targetIsUser: Boolean(message.is_user),
        totalMessages: this.messages.length
      };
    },
    async switchSwipe(index, direction) {
      if (this.chatConflict || this.isGenerating || this.extensionBusy) return;
      const message = this.messages[index];
      if (!message || !Array.isArray(message.swipes) || message.swipes.length < 2) return;
      const current = typeof message.swipe_id === 'number' ? message.swipe_id : 0;
      const next = (current + direction + message.swipes.length) % message.swipes.length;
      const previousMessages = this.messages;
      this.messages = this.messages.map((item, itemIndex) => (itemIndex === index ? withSwipeIndex(item, next) : item));
      this.openReasoning = [];
      this.error = '';
      if (this.selectedChat && this.selectedChat.draft) return;
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.refreshChatSummary();
          this.showError(error.message, 'Save failed');
        }
        return;
      }
      emitExtensionEvent('messagesChanged', {
        source: 'swipe',
        messages: cloneMessages(this.messages),
        chat: this.chatInfo()
      });
    },
    async deleteSwipe(index) {
      if (this.chatConflict || this.isGenerating || this.extensionBusy || this.chatLoading) return;
      const message = this.messages[index];
      if (!message || !Array.isArray(message.swipes) || message.swipes.length < 2) return;
      const rawCurrent = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
      const current = Math.min(Math.max(rawCurrent, 0), message.swipes.length - 1);
      const swipes = message.swipes.filter((item, itemIndex) => itemIndex !== current);
      const info = Array.isArray(message.swipe_info)
        ? message.swipe_info.filter((item, itemIndex) => itemIndex !== current)
        : [];
      while (info.length < swipes.length) info.push({ extra: {} });
      const next = Math.min(current, swipes.length - 1);
      const updated = withSwipeIndex({ ...message, swipes, swipe_info: info }, next);
      const previousMessages = this.messages;
      this.messages = this.messages.map((item, itemIndex) => (itemIndex === index ? updated : item));
      this.openReasoning = [];
      this.error = '';
      if (this.selectedChat && this.selectedChat.draft) return;
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.refreshChatSummary();
          this.showError(error.message, 'Save failed');
        }
        return;
      }
      emitExtensionEvent('messagesChanged', {
        source: 'swipe-delete',
        messages: cloneMessages(this.messages),
        chat: this.chatInfo()
      });
    },
    generateSwipe(index) {
      if (this.chatConflict || this.isGenerating || this.extensionBusy || this.chatLoading) return;
      this.generateReply({ swipeIndex: index });
    },
    async reloadConflict() {
      if (!this.selectedChat || this.conflictSaving) return;
      const name = this.selectedChat.name;
      this.conflictSaving = true;
      this.chatConflict = null;
      try {
        await this.openChat({ name });
        this.error = '';
      } finally {
        this.conflictSaving = false;
      }
    },
    async overwriteConflict() {
      if (!this.chatConflict || this.conflictSaving) return;
      const pending = this.chatConflict;
      this.conflictSaving = true;
      try {
        await this.persistChat(pending.messages, { force: true, header: pending.header });
        this.messages = cloneMessages(pending.messages);
        if (pending.header !== null && pending.header !== undefined) this.chatHeader = pending.header;
        this.chatConflict = null;
        this.error = '';
        emitExtensionEvent('messagesChanged', {
          source: 'conflict-overwrite',
          messages: cloneMessages(this.messages),
          chat: this.chatInfo()
        });
        if (pending.source === 'user-message' && !this.isGenerating && this.selectedChat) {
          await this.generateReply();
        }
      } catch (error) {
        this.showError(error.message, 'Save failed');
        this.chatConflict = pending;
      } finally {
        this.conflictSaving = false;
      }
    },
    finalizeAssistantMessage(snapshot = this.generationSnapshot(), meta = null, generationExtra = null) {
      if (!snapshot) return false;
      const { text, reasoning, startedAt, finishedAt } = snapshot;
      const extra = buildGenerationExtra(reasoning, meta, generationExtra);
      if (Array.isArray(snapshot.parts) && snapshot.parts.length > 0) extra.parts = JSON.parse(JSON.stringify(snapshot.parts));
      else delete extra.parts;
      const info = { send_date: finishedAt, gen_started: startedAt, gen_finished: finishedAt, extra: { ...extra } };
      this.messages.push({
        name: this.selectedCharacter.name,
        is_user: false,
        is_system: false,
        send_date: finishedAt,
        mes: text,
        extra,
        gen_started: startedAt,
        gen_finished: finishedAt,
        swipes: [text],
        swipe_id: 0,
        swipe_info: [info]
      });
      this.scrollMessagesToBottom();
      return true;
    },
    finalizeSwipeMessage(index, snapshot = this.generationSnapshot(), meta = null, generationExtra = null) {
      if (!snapshot) return false;
      const message = this.messages[index];
      if (!message) return false;
      this.messages.splice(index, 1, withSwipeMessage(message, snapshot, meta, generationExtra));
      this.scrollMessagesToBottom();
      return true;
    },
    generationSnapshot() {
      const parts = cleanParts(this.streamingParts);
      const text = parts.filter(part => part.type === 'text').map(part => part.text).join('').trim();
      const reasoning = parts.filter(part => part.type === 'reasoning').map(part => part.text).join('\n\n').trim();
      const hasTool = parts.some(part => part.type === 'tool');
      if ((!text && !reasoning && !hasTool) || !this.selectedCharacter) return null;
      const finishedAt = new Date().toISOString();
      return {
        text,
        reasoning,
        parts: needsStoredParts(parts) ? parts : [],
        startedAt: this.generationStartedAt || finishedAt,
        finishedAt
      };
    },
    stopGeneration() {
      if (this.generationController) this.generationController.abort();
    },
    submitComposer() {
      if (this.isGenerating) {
        this.stopGeneration();
        return;
      }
      if (this.extensionCanCancel) {
        cancelExtensionActivity();
        return;
      }
      this.sendMessage();
    },
    async sendMessage() {
      if (this.isGenerating || this.sendingMessage || this.extensionBusy || this.chatLoading || this.chatConflict) return;
      if (!this.selectedChat || !this.selectedCharacter) return;
      const text = this.draftMessage.trim();
      this.error = '';
      if (!text) {
        this.draftMessage = '';
        const last = this.messages[this.messages.length - 1];
        const continuation = !last || !last.is_user;
        await this.generateReply({ continuation });
        return;
      }
      this.sendingMessage = true;
      try {
        this.draftMessage = '';
        this.followChatEnd = true;
        this.messages.push({
          name: this.activeUserName,
          is_user: true,
          is_system: false,
          send_date: new Date().toISOString(),
          mes: text,
          extra: {}
        });
        this.scrollMessagesToBottom();
        this.$nextTick(() => this.$refs.composerInput?.focus());
        try {
          await this.persistChat(this.messages, { source: 'user-message' });
          emitExtensionEvent('messagesChanged', {
            source: 'user-message',
            messages: cloneMessages(this.messages),
            chat: this.chatInfo()
          });
        } catch (error) {
          if (error.status === 409) return;
          this.messages.pop();
          this.draftMessage = text;
          this.showError(error.message, 'Save failed');
          return;
        }
      } finally {
        this.sendingMessage = false;
      }
      await this.generateReply();
    },
    async generateReply(options = {}) {
      if (!this.selectedCharacter || !this.selectedChat) return;
      const swipeIndex = Number.isInteger(options.swipeIndex) ? options.swipeIndex : null;
      const continuation = options.continuation === true && swipeIndex === null;
      this.isGenerating = true;
      if (swipeIndex === null) this.followChatEnd = true;
      beginActivity('generating');
      this.resetStreamState();
      streamParser = null;
      this.swipeTargetIndex = swipeIndex;
      this.generationStartedAt = null;
      this.error = '';
      emitExtensionEvent('generationStarted', {
        chat: this.chatInfo(),
        targetIndex: swipeIndex,
        continuation
      });
      const controller = new AbortController();
      this.generationController = controller;
      const generationExtra = {};
      const generationImages = [];
      let finalized = false;
      let generationModel = null;
      let generationUsage = null;
      let generationTimings = null;
      let generationFinishReason = null;
      let generationLogprobs = [];
      let toolCallCounter = 0;
      const generationMeta = () => ({
        model: generationModel,
        usage: generationUsage,
        timings: generationTimings,
        finishReason: generationFinishReason,
        logprobs: generationLogprobs,
        continuation
      });
      if (swipeIndex !== null) this.scrollMessageIntoView(swipeIndex);

      try {
        await this.ensureToolsLoaded();
        const toolDefinitions = this.enabledToolDefinitions();
        const toolMap = this.enabledToolMap();
        const card = await this.ensureCharacterCard();
        const persona = await this.resolvePersona();
        const history = swipeIndex === null ? this.messages : this.messages.slice(0, swipeIndex);
        const promptMessages = applyPromptTransforms(history, {
          chat: this.chatInfo(),
          characterName: this.selectedCharacter.name,
          userName: this.activeUserName,
          mode: swipeIndex === null ? 'generation' : 'swipe',
          targetIndex: swipeIndex,
          targetMessage: swipeIndex === null ? null : this.messages[swipeIndex],
          allMessages: this.messages,
          end: history.length,
          generationExtra
        });
        let inputIndex = -1;
        if (swipeIndex === null && promptMessages.length > 0) {
          const last = promptMessages[promptMessages.length - 1];
          if (last?.is_user && !last.is_system) inputIndex = promptMessages.length - 1;
        }
        const append = [];
        if (continuation && this.contextDoc) {
          const lifecycle = this.resolveLifecyclePrompt('continue_empty');
          if (lifecycle.text.trim()) append.push({ role: lifecycle.role, text: lifecycle.text, category: 'continuation' });
        }
        const prompt = buildPrompt(card, this.activeUserName, promptMessages, persona, {
          layout: this.contextDoc,
          inputIndex,
          append,
          continuation: this.contextDoc ? false : continuation
        });
        const requestOptions = collectGenerationOptions({
          chat: this.chatInfo(),
          mode: swipeIndex === null ? 'generation' : 'swipe',
          targetIndex: swipeIndex
        });
        if (toolDefinitions.length > 0) requestOptions.tools = toolDefinitions;
        this.generationStartedAt = new Date().toISOString();

        const conversation = [...prompt];
        let rounds = 0;

        while (true) {
          const pendingCalls = new Map();
          let roundText = '';
          let roundReasoning = '';
          let roundUsage = null;
          let roundTimings = null;

          await streamGenerate(conversation, controller.signal, event => {
            if (event.type === 'delta') {
              roundText += event.text;
              this.appendStreamingText(event.text);
              emitExtensionEvent('streamDelta', { text: event.text });
              this.scrollMessagesToBottom();
            } else if (event.type === 'reasoning') {
              roundReasoning += event.text;
              this.appendStreamingReasoning(event.text);
              this.scrollMessagesToBottom();
            } else if (event.type === 'tool_call') {
              const index = Number.isInteger(event.index) ? event.index : 0;
              let call = pendingCalls.get(index);
              if (!call) {
                call = { index, id: '', name: '', arguments: '' };
                pendingCalls.set(index, call);
              }
              if (typeof event.id === 'string' && event.id) call.id = event.id;
              if (typeof event.name === 'string' && event.name) call.name = event.name;
              if (typeof event.argumentsDelta === 'string') call.arguments += event.argumentsDelta;
            } else if (event.type === 'start') {
              if (typeof event.model === 'string' && event.model) generationModel = event.model;
            } else if (event.type === 'usage') {
              if (isPlainObjectValue(event.usage)) roundUsage = event.usage;
              if (isPlainObjectValue(event.timings)) roundTimings = event.timings;
            } else if (event.type === 'done') {
              if (typeof event.model === 'string' && event.model) generationModel = event.model;
              if (isPlainObjectValue(event.usage)) roundUsage = event.usage;
              if (isPlainObjectValue(event.timings)) roundTimings = event.timings;
              if (typeof event.finishReason === 'string') generationFinishReason = event.finishReason;
            } else if (event.type === 'logprobs') {
              if (Array.isArray(event.tokens) && event.tokens.length > 0) generationLogprobs = generationLogprobs.concat(event.tokens);
            } else if (event.type === 'error') {
              controller.abort();
              throw new Error(event.error || 'Generation failed');
            }
          }, requestOptions);

          if (roundUsage) generationUsage = mergeNumericObjects(generationUsage, roundUsage);
          if (roundTimings) generationTimings = mergeTimings(generationTimings, roundTimings);

          const calls = [...pendingCalls.values()]
            .filter(call => call.name)
            .sort((a, b) => a.index - b.index);
          if (calls.length === 0) break;

          rounds += 1;
          if (rounds > MAX_TOOL_ROUNDS) {
            this.showError('Tool call limit reached', 'Generation stopped');
            break;
          }

          for (const call of calls) {
            if (!call.id) call.id = `call-${Date.now()}-${++toolCallCounter}`;
          }

          const assistantMessage = {
            role: 'assistant',
            content: roundText || null,
            tool_calls: calls.map(call => ({
              id: call.id,
              type: 'function',
              function: { name: call.name, arguments: call.arguments || '{}' }
            }))
          };
          if (roundReasoning.trim()) assistantMessage.reasoning_content = roundReasoning;
          conversation.push(assistantMessage);

          for (const call of calls) {
            const tool = toolMap.get(call.name);
            let result = '';
            let display = '';
            let error = '';
            let data = null;
            const pendingLabel = typeof tool?.pendingLabel === 'string' ? tool.pendingLabel.trim() : '';
            if (pendingLabel) {
              this.pushStreamingTool({
                callId: call.id,
                name: call.name,
                arguments: call.arguments,
                pending: true,
                pendingLabel
              });
            }
            if (!tool) {
              error = `Unknown tool: ${call.name}`;
              result = `Error: ${error}`;
              display = result;
            } else {
              try {
                const args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
                const output = await tool.execute(args, {
                  chat: this.chatInfo(),
                  callId: call.id,
                  name: call.name
                });
                const normalized = normalizeToolOutput(output);
                result = normalized.content;
                display = normalized.display;
                error = normalized.error;
                data = normalized.data;
                if (normalized.images.length > 0) generationImages.push(...normalized.images);
              } catch (toolError) {
                error = toolError?.message || 'Tool failed';
                result = `Error: ${error}`;
                display = result;
              }
            }
            conversation.push({ role: 'tool', tool_call_id: call.id, content: result });
            const part = {
              callId: call.id,
              name: call.name,
              arguments: call.arguments,
              result,
              display,
              error,
              data,
              hidden: Boolean(tool?.hidden)
            };
            if (pendingLabel) this.replaceStreamingTool(call.id, part);
            else this.pushStreamingTool(part);
          }
        }

        const snapshot = this.generationSnapshot();
        const meta = generationMeta();
        const added = swipeIndex === null ? this.finalizeAssistantMessage(snapshot, meta, generationExtra) : this.finalizeSwipeMessage(swipeIndex, snapshot, meta, generationExtra);
        finalized = true;
        if (added) await this.attachGeneratedImages(swipeIndex === null ? this.messages.length - 1 : swipeIndex, generationImages);
        await this.persistChat();
        if (added) {
          emitExtensionEvent('messagesChanged', {
            source: 'assistant-message',
            messages: cloneMessages(this.messages),
            chat: this.chatInfo()
          });
        }
        await this.loadChats(this.selectedCharacter);
      } catch (error) {
        const aborted = error?.name === 'AbortError';
        const snapshot = finalized ? null : this.generationSnapshot();
        const meta = generationMeta();
        const added = snapshot
          ? (swipeIndex === null ? this.finalizeAssistantMessage(snapshot, meta, generationExtra) : this.finalizeSwipeMessage(swipeIndex, snapshot, meta, generationExtra))
          : false;
        if (added) {
          await this.attachGeneratedImages(swipeIndex === null ? this.messages.length - 1 : swipeIndex, generationImages);
          try {
            await this.persistChat();
            emitExtensionEvent('messagesChanged', {
              source: 'assistant-message',
              messages: cloneMessages(this.messages),
              chat: this.chatInfo()
            });
          } catch (persistError) {
            this.showError(persistError.message, 'Save failed');
          }
        }
        if (!aborted) this.showError(error.message, 'Backend error');
        if (this.selectedCharacter) {
          try {
            await this.loadChats(this.selectedCharacter);
          } catch {}
        }
      } finally {
        this.isGenerating = false;
        endActivity('generating');
        this.generationController = null;
        this.resetStreamState();
        this.generationStartedAt = null;
        emitExtensionEvent('generationFinished', { chat: this.chatInfo() });
      }
    },
    triggerCardImport() {
      if (this.extensionBusy || this.cardImporting) return;
      this.$refs.cardImportInput?.click();
    },
    async importCard(event) {
      const input = event.target;
      const file = input.files?.[0] ?? null;
      input.value = '';
      if (!file || this.extensionBusy || this.cardImporting) return;
      this.cardImporting = true;
      this.error = '';
      try {
        const data = await httpApi.importCharacter(file);
        await this.loadCharacters();
        const created = this.characters.find(character => character.id === data.character.id) ?? await this.fetchCharacterMeta(data.character.id);
        if (created) await this.selectCharacter(created, true);
      } catch (error) {
        this.showError(error.message, 'Import failed');
      } finally {
        this.cardImporting = false;
      }
    },
    triggerAvatarUpload() {
      if (this.extensionBusy) return;
      this.$refs.avatarInput?.click();
    },
    clearPendingAvatarUpload() {
      if (this.avatarPendingUrl) URL.revokeObjectURL(this.avatarPendingUrl);
      this.avatarPendingFile = null;
      this.avatarPendingUrl = '';
    },
    uploadAvatar(event) {
      const input = event.target;
      const file = input.files?.[0] ?? null;
      input.value = '';
      if (!file || !this.selectedCharacter) return;
      this.clearPendingAvatarUpload();
      this.avatarPendingFile = file;
      this.avatarPendingUrl = URL.createObjectURL(file);
      this.avatarRemovePending = false;
      this.avatarError = '';
    },
    requestAvatarRemoval() {
      if (this.extensionBusy) return;
      if (!this.selectedCharacter?.hasAvatar && !this.avatarPendingUrl) return;
      const hadPersistedAvatar = Boolean(this.selectedCharacter?.hasAvatar);
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = hadPersistedAvatar;
      this.avatarError = '';
    },
    openCharacterModal() {
      if (this.extensionBusy) return;
      this.characterForm = emptyCharacterForm();
      this.characterError = '';
      this.characterModalOpen = true;
    },
    closeCharacterModal() {
      if (this.characterSaving) return;
      this.characterModalOpen = false;
    },
    async createCharacter() {
      if (this.extensionBusy) return;
      this.characterError = '';
      if (!this.characterForm.name.trim()) {
        this.characterError = 'Name is required.';
        return;
      }
      this.characterSaving = true;
      try {
        const data = await httpApi.createCharacter(this.characterForm);
        this.characterModalOpen = false;
        this.characterForm = emptyCharacterForm();
        await this.loadCharacters();
        const created = this.characters.find(character => character.id === data.character.id) ?? await this.fetchCharacterMeta(data.character.id);
        if (created) await this.selectCharacter(created, true);
      } catch (error) {
        this.characterError = error.message;
      } finally {
        this.characterSaving = false;
      }
    },
    async openConnections() {
      this.providerError = '';
      this.providerSaving = false;
      try {
        await this.loadBackends();
        await this.loadProviders();
        if (this.providers.length > 0) {
          const preferred = this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0];
          this.editProvider(preferred);
        } else {
          this.startNewProvider();
        }
      } catch (error) {
        this.showError(error.message, 'Connections unavailable');
      }
    },
    async loadBackends() {
      try {
        const data = await httpApi.backends();
        this.backends = data.backends;
      } finally {
        this.backendsLoaded = true;
      }
    },
    async loadProviders() {
      try {
        const data = await httpApi.providers();
        this.providers = data.providers;
        this.activeProviderId = data.defaultProvider;
      } finally {
        this.providersLoaded = true;
      }
    },
    startNewProvider() {
      this.providerOriginalId = null;
      this.providerForm = emptyProviderForm();
      this.providerApiKeyDirty = false;
      this.parameterDialogOpen = false;
      this.providerTesting = false;
      this.providerTestResult = null;
      this.providerTestError = '';
      this.providerError = '';
    },
    editProvider(provider) {
      this.providerOriginalId = provider.id;
      this.providerForm = {
        id: provider.id,
        type: provider.type || 'generic',
        baseUrl: provider.baseUrl,
        apiKey: '',
        defaultModel: provider.defaultModel,
        defaultParams: JSON.stringify(provider.defaultParams || {}, null, 2),
        clearApiKey: false
      };
      this.providerApiKeyDirty = false;
      this.parameterDialogOpen = false;
      this.providerTesting = false;
      this.providerTestResult = null;
      this.providerTestError = '';
      this.providerError = '';
    },
    onProviderTypeChange() {
      const backend = this.selectedBackend;
      this.providerApiKeyDirty = false;
      this.parameterDialogOpen = false;
      this.providerTestResult = null;
      this.providerTestError = '';
      if (!backend) return;
      if (!this.providerForm.baseUrl.trim() && backend.defaultBaseUrl) {
        this.providerForm.baseUrl = backend.defaultBaseUrl;
      }
    },
    isSliderParameter(field) {
      if (field.type !== 'number' && field.type !== 'integer') return false;
      if (!Number.isFinite(field.min) || !Number.isFinite(field.max)) return false;
      return field.max > field.min && field.max - field.min <= 1000;
    },
    isWideParameter(field) {
      return field.type === 'text' || field.type === 'json' || field.type === 'string-list';
    },
    parameterStep(field) {
      if (Number.isFinite(field.step)) return field.step;
      return field.type === 'integer' ? 1 : 'any';
    },
    parameterPlaceholder(field) {
      if (field.type === 'json') return '{}';
      if (field.type === 'string-list') return 'One value per line';
      if (field.type === 'text') return 'unset';
      return 'unset';
    },
    parameterRows(field) {
      if (field.type === 'json') return 6;
      if (field.type === 'text') return 5;
      if (field.type === 'string-list') return 4;
      return 4;
    },
    parameterValueToEditor(field, value) {
      if (field.type === 'boolean') {
        if (value === true) return 'true';
        if (value === false) return 'false';
        return '';
      }
      if (field.type === 'string-list') {
        if (Array.isArray(value)) return value.map(item => String(item)).join('\n');
        return value === undefined || value === null ? '' : String(value);
      }
      if (field.type === 'json') {
        try {
          return JSON.stringify(value, null, 2);
        } catch {
          return '';
        }
      }
      return value === undefined || value === null ? '' : String(value);
    },
    parameterEditorToValue(field, raw) {
      const label = field.label || field.name;
      if (field.type === 'boolean') {
        if (raw === '' || raw === null || raw === undefined) return { set: false };
        return { set: true, value: raw === 'true' };
      }
      if (field.type === 'number' || field.type === 'integer') {
        if (raw === '' || raw === null || raw === undefined) return { set: false };
        const value = Number(raw);
        if (!Number.isFinite(value)) throw new Error(`${label} must be a number.`);
        return { set: true, value };
      }
      if (field.type === 'string-list') {
        if (typeof raw !== 'string' || !raw.trim()) return { set: false };
        return {
          set: true,
          value: raw.split(/\r?\n/).map(item => item.trim()).filter(item => item.length > 0)
        };
      }
      if (field.type === 'json') {
        if (typeof raw !== 'string' || !raw.trim()) return { set: false };
        try {
          return { set: true, value: JSON.parse(raw) };
        } catch {
          throw new Error(`${label} must be valid JSON.`);
        }
      }
      if (field.type === 'enum') {
        if (raw === '' || raw === null || raw === undefined) return { set: false };
        const option = (field.options || []).find(item => String(item.value) === String(raw));
        return { set: true, value: option ? option.value : raw };
      }
      if (raw === '' || raw === null || raw === undefined) return { set: false };
      return { set: true, value: String(raw) };
    },
    openParameterDialog() {
      this.parameterDialogError = '';
      this.providerError = '';
      let parsed;
      try {
        parsed = JSON.parse(this.providerForm.defaultParams || '{}');
      } catch {
        this.providerError = 'Request parameters must be valid JSON before using the editor.';
        return;
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        this.providerError = 'Request parameters must be a JSON object before using the editor.';
        return;
      }

      const fields = this.providerParameterFields;
      const names = new Set(fields.map(field => field.name));
      const values = {};
      for (const field of fields) {
        values[field.name] = Object.prototype.hasOwnProperty.call(parsed, field.name)
          ? this.parameterValueToEditor(field, parsed[field.name])
          : '';
      }
      const extra = {};
      for (const [key, value] of Object.entries(parsed)) {
        if (!names.has(key)) extra[key] = value;
      }

      this.parameterDialogValues = values;
      this.parameterDialogOrder = Object.keys(parsed);
      this.parameterDialogExtra = JSON.stringify(extra, null, 2);
      this.parameterDialogOpen = true;
    },
    closeParameterDialog() {
      this.parameterDialogOpen = false;
      this.parameterDialogError = '';
    },
    saveParameterDialog() {
      this.parameterDialogError = '';
      let extra;
      try {
        extra = JSON.parse(this.parameterDialogExtra || '{}');
      } catch {
        this.parameterDialogError = 'Extra parameters must be valid JSON.';
        return;
      }
      if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
        this.parameterDialogError = 'Extra parameters must be a JSON object.';
        return;
      }

      const fields = this.providerParameterFields;
      const extraValues = { ...extra };
      for (const field of fields) delete extraValues[field.name];

      const knownValues = {};
      for (const field of fields) {
        try {
          const converted = this.parameterEditorToValue(field, this.parameterDialogValues[field.name]);
          if (converted.set) knownValues[field.name] = converted.value;
        } catch (error) {
          this.parameterDialogError = error.message;
          return;
        }
      }

      const result = {};
      for (const key of this.parameterDialogOrder) {
        if (Object.prototype.hasOwnProperty.call(knownValues, key)) {
          result[key] = knownValues[key];
        } else if (Object.prototype.hasOwnProperty.call(extraValues, key)) {
          result[key] = extraValues[key];
        }
      }
      for (const field of fields) {
        if (Object.prototype.hasOwnProperty.call(knownValues, field.name)) {
          result[field.name] = knownValues[field.name];
        }
      }
      for (const [key, value] of Object.entries(extraValues)) {
        if (!Object.prototype.hasOwnProperty.call(result, key)) result[key] = value;
      }

      this.providerForm.defaultParams = JSON.stringify(result, null, 2);
      this.parameterDialogOpen = false;
    },
    buildProviderPayload() {
      const id = this.providerForm.id.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
        throw new Error('Connection id must use lowercase letters, numbers, and hyphens.');
      }
      if (!this.providerOriginalId && this.providers.some(provider => provider.id === id)) {
        throw new Error('A connection with that id already exists.');
      }
      if (!this.providerForm.baseUrl.trim()) {
        throw new Error('Base URL is required.');
      }
      let defaultParams;
      try {
        defaultParams = JSON.parse(this.providerForm.defaultParams || '{}');
      } catch {
        throw new Error('Request parameters must be valid JSON.');
      }
      if (!defaultParams || typeof defaultParams !== 'object' || Array.isArray(defaultParams)) {
        throw new Error('Request parameters must be a JSON object.');
      }
      const payload = {
        type: this.providerForm.type,
        baseUrl: this.providerForm.baseUrl.trim(),
        defaultModel: this.providerForm.defaultModel.trim(),
        defaultParams
      };
      const apiKey = this.providerForm.apiKey.trim();
      if (apiKey) payload.apiKey = apiKey;
      else if (this.providerForm.clearApiKey) payload.clearApiKey = true;
      return { id, payload };
    },
    async loadProviderModelOptions() {
      this.providerError = '';
      this.providerTestError = '';
      const built = this.buildProviderPayload();
      const data = await httpApi.providerModels(built.id, built.payload);
      const models = data.models || [];
      return models.map(model => ({
        value: model.id,
        label: model.name,
        description: model.name !== model.id ? model.id : ''
      }));
    },
    handleProviderPickerError(message) {
      this.providerError = '';
      this.providerTestResult = null;
      this.providerTestError = message;
    },
    async testProviderConnection() {
      this.providerError = '';
      this.providerTestError = '';
      this.providerTestResult = null;
      let built;
      try {
        built = this.buildProviderPayload();
      } catch (error) {
        this.providerTestError = error.message;
        return;
      }
      this.providerTesting = true;
      try {
        this.providerTestResult = await httpApi.testProvider(built.id, built.payload);
      } catch (error) {
        this.providerTestError = error.message;
      } finally {
        this.providerTesting = false;
      }
    },
    parameterLabel(key) {
      const spaced = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2');
      return spaced.charAt(0).toUpperCase() + spaced.slice(1).toLowerCase();
    },
    parameterValue(key, value) {
      if (key === 'sizeBytes' && Number.isFinite(value)) return `${(value / 1e9).toFixed(1)} GB`;
      if (key === 'parameterCount' && Number.isFinite(value)) return `${(value / 1e9).toFixed(1)}B`;
      return String(value);
    },
    async saveProvider() {
      this.providerError = '';
      let built;
      try {
        built = this.buildProviderPayload();
      } catch (error) {
        this.providerError = error.message;
        return;
      }
      this.providerSaving = true;
      try {
        const data = await httpApi.saveProvider(built.id, built.payload);
        await this.loadProviders();
        const saved = this.providers.find(provider => provider.id === data.provider.id);
        if (saved) this.editProvider(saved);
      } catch (error) {
        this.showError(error.message, 'Connection not saved');
      } finally {
        this.providerSaving = false;
      }
    },
    revertProviderChanges() {
      const stored = this.providers.find(provider => provider.id === this.providerOriginalId);
      if (!stored) return;
      this.editProvider(stored);
    },
    async activateProvider() {
      if (!this.providerOriginalId) return;
      this.providerSaving = true;
      this.providerError = '';
      try {
        await httpApi.saveProvider(this.providerOriginalId, { makeDefault: true });
        await this.loadProviders();
      } catch (error) {
        this.showError(error.message, 'Connection not activated');
      } finally {
        this.providerSaving = false;
      }
    },
    async deleteProvider() {
      if (!this.providerOriginalId) return;
      if (!window.confirm(`Delete connection "${this.providerOriginalId}"?`)) return;
      this.providerSaving = true;
      this.providerError = '';
      try {
        const data = await httpApi.deleteProvider(this.providerOriginalId);
        this.providers = data.providers;
        this.activeProviderId = data.defaultProvider;
        if (this.providers.length > 0) {
          const next = this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0];
          this.editProvider(next);
        } else {
          this.startNewProvider();
        }
      } catch (error) {
        this.showError(error.message, 'Connection not deleted');
      } finally {
        this.providerSaving = false;
      }
    },
    async loadTools() {
      this.toolsError = '';
      try {
        const data = await httpApi.tools();
        this.toolsDraft = { ...(data.tools || {}) };
        this.toolsLoaded = true;
      } catch (error) {
        this.toolsError = error.message;
      }
    },
    async ensureToolsLoaded() {
      if (!this.toolsLoaded) await this.loadTools();
    },
    async setToolsEnabled(ids, enabled) {
      const previous = { ...this.toolsDraft };
      const next = { ...this.toolsDraft };
      for (const id of ids) next[id] = enabled;
      this.toolsDraft = next;
      this.toolsError = '';
      this.toolsSaving = true;
      try {
        const data = await httpApi.saveTools(next);
        this.toolsDraft = { ...(data.tools || {}) };
      } catch (error) {
        this.toolsDraft = previous;
        this.toolsError = error.message;
      } finally {
        this.toolsSaving = false;
      }
    },
    async setToolEnabled(id, enabled) {
      await this.setToolsEnabled([id], enabled);
    },
    async setToolGroupEnabled(groupId, enabled) {
      const group = this.toolGroups.find(item => item.id === groupId);
      if (!group) return;
      await this.setToolsEnabled(group.tools.map(tool => tool.id), enabled);
    },
    isToolEnabled(tool) {
      if (!tool.group) return this.toolsDraft[tool.id] === true;
      const group = this.toolGroups.find(item => item.id === `group:${tool.group.id}`);
      return Boolean(group?.enabled);
    },
    enabledToolDefinitions() {
      return this.availableTools
        .filter(tool => this.isToolEnabled(tool))
        .map(tool => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters
          }
        }));
    },
    enabledToolMap() {
      const map = new Map();
      for (const tool of this.availableTools) {
        if (this.isToolEnabled(tool)) map.set(tool.name, tool);
      }
      return map;
    },
    async openExtensions() {
      this.extensionsError = '';
      this.extensionsSaving = false;
      try {
        const data = await httpApi.extensions();
        this.extensionsList = data.extensions;
        const draft = {};
        for (const extension of data.extensions) draft[extension.id] = extension.enabled;
        this.extensionsDraft = draft;
      } catch (error) {
        this.extensionsError = error.message;
      }
    },
    async applyExtensions() {
      if (!this.hasExtensionChanges) return;
      this.extensionsError = '';
      this.extensionsSaving = true;
      const updates = {};
      for (const extension of this.extensionsList) {
        const enabled = Boolean(this.extensionsDraft[extension.id]);
        if (enabled !== extension.enabled) updates[extension.id] = enabled;
      }
      try {
        await httpApi.setExtensions(updates);
        window.location.reload();
      } catch (error) {
        this.extensionsError = error.message;
        this.extensionsSaving = false;
      }
    }
  }
});

const NOTES_PREVIEW_STYLES = `
:host {
  display: block;
  color: var(--text);
  font: inherit;
  line-height: 1.55;
  overflow: visible;
  overflow-wrap: anywhere;
}
:host img,
:host video,
:host svg {
  max-width: 100%;
  height: auto;
}
:host a {
  color: var(--accent-strong);
}
:host p {
  margin: 0.2em 0;
}
:host h1,
:host h2,
:host h3,
:host h4,
:host h5,
:host h6 {
  margin: 0.7em 0 0.3em;
  font-size: 1em;
}
:host h1 {
  font-size: 1.25em;
}
:host h2 {
  font-size: 1.15em;
}
:host h3 {
  font-size: 1.05em;
}
:host ul,
:host ol {
  margin: 0.4em 0;
  padding-left: 1.4em;
}
:host li {
  margin: 0.15em 0;
}
:host blockquote {
  margin: 0.5em 0;
  padding-left: 0.75em;
  border-left: 3px solid var(--border);
}
:host code {
  padding: 0.1em 0.3em;
  background: rgba(35, 42, 52, 0.55);
  border-radius: 4px;
  font-size: 0.88em;
}
:host pre {
  margin: 0.6em 0;
  padding: 0.75rem;
  overflow-x: auto;
  background: rgba(16, 19, 26, 0.55);
  border: 1px solid var(--border);
  border-radius: 8px;
}
:host pre code {
  padding: 0;
  background: transparent;
}
:host table {
  width: 100%;
  border-collapse: collapse;
}
:host th,
:host td {
  padding: 0.3em 0.5em;
  border: 1px solid var(--border);
}
`;

app.directive('notes-preview', {
  mounted(element, binding) {
    const root = element.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = NOTES_PREVIEW_STYLES;
    root.appendChild(style);
    element.notesPreviewContent = document.createElement('div');
    root.appendChild(element.notesPreviewContent);
    element.notesPreviewUpdate = value => {
      element.notesPreviewContent.innerHTML = value || '';
    };
    element.notesPreviewUpdate(binding.value);
  },
  updated(element, binding) {
    if (!element.notesPreviewUpdate || binding.value === binding.oldValue) return;
    element.notesPreviewUpdate(binding.value);
  },
  unmounted(element) {
    element.notesPreviewUpdate = null;
    element.notesPreviewContent = null;
  }
});

app.directive('autosize', {
  mounted(element) {
    element.classList.add('auto-grow');
    const resize = () => {
      if (!element.offsetParent) return;
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
      element.autosizeValue = element.value;
    };
    element.autosize = resize;
    element.addEventListener('input', resize);
    window.addEventListener('resize', resize);
    resize();
    requestAnimationFrame(resize);
  },
  updated(element) {
    if (!element.autosize) return;
    if (element.value !== element.autosizeValue) element.autosize();
  },
  unmounted(element) {
    element.removeEventListener('input', element.autosize);
    window.removeEventListener('resize', element.autosize);
  }
});

window.tavern = extensionApi;

app.component('editable-picker', EditablePicker);
app.component('slider-input', SliderInput);
app.component('extension-anchor', ExtensionAnchor);
app.component('imagegen-profiles', ImagegenProfiles);
app.component('imagegen-connections', ImagegenConnections);

loadExtensions(extensionApi)
  .catch(error => console.error('Failed to load extensions', error))
  .finally(() => app.mount('#app'));
