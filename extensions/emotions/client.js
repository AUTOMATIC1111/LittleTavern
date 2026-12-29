import { markRaw, reactive, shallowRef } from 'vue';
import {
  activeSwipeOf,
  messageIsHidden,
  messageIsSystem,
  messageIsUser,
  messageRawText,
  swipeExtensionValue
} from '@tavern/message-view';
import {
  DEFAULT_EMOTIONS_TEXT,
  emotionEventsFromText,
  emotionFromParts,
  emotionFromText,
  emotionLabelList,
  normalizeEmotionLabel,
  parseEmotionConfig,
  registerEmotionLabelSource,
  speakerMacroName
} from '@tavern/emotion-config';
import { generateMissingEmotions } from './generation.js';

const ROUTE = '/api/extensions/emotions';
const EMPTY_STATE = { base: null };
const INFER_IMAGE_PROMPT_ID = 'image_prompt_from_image';
const INFER_CHARACTER_PROMPT_ID = 'image_prompt_from_character';

const imageUrls = reactive({});
const currentEmotion = shallowRef(new Map());
const messageEmotions = shallowRef(new Map());
const messageSpeakerEmotions = shallowRef(new Map());
const avatarLabelCache = new WeakMap();
const activeTab = shallowRef(null);
let api = null;

async function requestJson(path, options = {}) {
  const response = await fetch(`${ROUTE}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!response.ok) throw new Error(data?.error || `Request failed (${response.status})`);
  return data ?? {};
}

function setCharacterImages(characterId, images) {
  if (!characterId) return;
  const urls = {};
  for (const image of images) {
    if (image?.label && image?.url) urls[image.label] = image.url;
  }
  imageUrls[characterId] = urls;
}

async function loadCharacter(characterId) {
  if (!characterId) return null;
  const data = await requestJson(`/state?character=${encodeURIComponent(characterId)}`);
  const state = data?.state && typeof data.state === 'object' ? data.state : EMPTY_STATE;
  const images = Array.isArray(data?.images) ? data.images : [];
  setCharacterImages(characterId, images);
  return { state, images };
}

function chatCharacterIds(chat) {
  const ids = new Set();
  if (chat?.characterId) ids.add(chat.characterId);
  for (const character of chat?.characters || []) {
    if (character?.id) ids.add(character.id);
  }
  return [...ids];
}

function emotionLabelsWithImages(chat, emotionsText) {
  const configured = parseEmotionConfig(emotionsText);
  const ids = chatCharacterIds(chat);
  if (ids.length === 0) return [];
  if (ids.some(id => imageUrls[id] === undefined)) return configured.map(item => item.label);
  const available = new Set();
  for (const id of ids) {
    for (const label of Object.keys(imageUrls[id] || {})) available.add(label);
  }
  return configured
    .filter(item => available.has(item.label))
    .map(item => item.label);
}

function emotionStateList(message) {
  const stored = swipeExtensionValue(message, 'emotions');
  return Array.isArray(stored) ? stored : null;
}

function emotionFromMessage(message) {
  if (!message) return '';
  const fromText = emotionFromText(messageRawText(message));
  if (fromText) return fromText;
  const stored = swipeExtensionValue(message, 'emotions');
  if (!Array.isArray(stored)) return '';
  let found = '';
  for (const item of stored) {
    const label = normalizeEmotionLabel(item?.label);
    if (label) found = label;
  }
  return found;
}

function canonicalSpeaker(message) {
  const swipe = activeSwipeOf(message);
  if (swipe?.speaker && typeof swipe.speaker === 'object') return swipe.speaker;
  return message?.name ? { name: message.name } : null;
}

function storedEmotionEvents(message) {
  const stored = emotionStateList(message);
  if (!stored || stored.length === 0) return null;
  const events = [];
  const speakers = [];
  for (const item of stored) {
    const label = normalizeEmotionLabel(item?.label);
    const id = typeof item?.id === 'string' ? item.id : '';
    if (!label || !id) continue;
    events.push({ speakerId: id, label });
    if (!speakers.includes(id)) speakers.push(id);
  }
  return events.length > 0 ? { speakers, events } : null;
}

function storedEmotionForSpeaker(message, speakerId) {
  const stored = emotionStateList(message);
  if (!stored || !speakerId) return '';
  let found = '';
  for (const item of stored) {
    if (item?.id !== speakerId) continue;
    const label = normalizeEmotionLabel(item.label);
    if (label) found = label;
  }
  return found;
}

function messageEmotionEvents(message, fallbackSpeakerId, byName) {
  const stored = storedEmotionEvents(message);
  if (stored) return stored;
  const text = messageRawText(message);
  const pattern = /<(speaker|emotion)>\s*([^<]*?)\s*<\/\1>/gi;
  let speakerId = fallbackSpeakerId;
  let lastSpeakerId = fallbackSpeakerId;
  const speakers = fallbackSpeakerId ? [fallbackSpeakerId] : [];
  const seen = new Set(speakers);
  const events = [];
  let match;
  while ((match = pattern.exec(text))) {
    if (match[1].toLowerCase() === 'speaker') {
      const rawName = match[2].trim();
      const macro = speakerMacroName(rawName);
      if (macro === 'user') {
        speakerId = '';
        continue;
      }
      if (macro === 'char') {
        speakerId = lastSpeakerId || '';
        continue;
      }
      const id = byName.get(rawName) || '';
      speakerId = id;
      if (id) {
        lastSpeakerId = id;
        if (!seen.has(id)) {
          seen.add(id);
          speakers.push(id);
        }
      }
      continue;
    }
    const label = normalizeEmotionLabel(match[2]);
    if (label && speakerId) events.push({ speakerId, label });
  }
  if (events.length === 0) {
    const label = emotionFromMessage(message);
    if (label && speakerId) events.push({ speakerId, label });
  }
  return { speakers, events };
}

function emotionTimeline(chat, messages, excludeIndex = null) {
  const byName = new Map();
  if (chat?.characterId) byName.set(chat.characterName, chat.characterId);
  for (const character of chat?.characters || []) {
    if (character?.id && character?.name) byName.set(character.name, character.id);
  }
  const byMessage = new Map();
  const bySpeaker = new Map();
  const current = new Map();
  const lastByCharacter = new Map();
  for (let index = 0; index < messages.length; index += 1) {
    if (index === excludeIndex) continue;
    const message = messages[index];
    if (!message) continue;
    if (messageIsUser(message) || messageIsSystem(message) || messageIsHidden(message)) continue;
    const speaker = canonicalSpeaker(message);
    const speakerName = speaker?.name || message.name;
    const fallbackId = speaker?.id || byName.get(speakerName) || chat?.characterId;
    if (!fallbackId) continue;
    const parsed = messageEmotionEvents(message, fallbackId, byName);
    for (const event of parsed.events) lastByCharacter.set(event.speakerId, event.label);
    const effective = new Map();
    for (const id of parsed.speakers) {
      const label = lastByCharacter.get(id);
      if (label) {
        current.set(id, label);
        effective.set(id, label);
      }
    }
    bySpeaker.set(index, effective);
    byMessage.set(index, lastByCharacter.get(fallbackId) || '');
  }
  return { byMessage, bySpeaker, current };
}

function emotionLabelForMessage(context) {
  const source = context?.segment || context?.message;
  if (!source || typeof source !== 'object') return '';
  const parts = Array.isArray(context?.segment?.parts) ? context.segment.parts : null;
  const mes = messageRawText(context?.message);
  const characterId = context?.characterId || '';
  const speakerId = context?.speaker?.id || '';
  const index = context?.index;
  const timeline = messageEmotions.value;
  const speakers = messageSpeakerEmotions.value;
  const current = currentEmotion.value;
  const cached = avatarLabelCache.get(source);
  if (cached
    && cached.parts === parts
    && cached.mes === mes
    && cached.characterId === characterId
    && cached.speakerId === speakerId
    && cached.index === index
    && cached.timeline === timeline
    && cached.speakers === speakers
    && cached.current === current) {
    return cached.label;
  }
  if (speakerId && Number.isInteger(index)) {
    const perSpeaker = speakers.get(index);
    if (perSpeaker && perSpeaker.has(speakerId)) {
      const label = perSpeaker.get(speakerId) || '';
      avatarLabelCache.set(source, { parts, mes, characterId, speakerId, index, timeline, speakers, current, label });
      return label;
    }
  }
  const fromParts = parts && parts.length > 0 ? emotionFromParts(parts) : '';
  let label = storedEmotionForSpeaker(context?.message, speakerId) || fromParts || emotionFromMessage(context?.message);
  if (!label) {
    if (Number.isInteger(index) && timeline.has(index)) label = timeline.get(index);
    else label = current.get(characterId) || '';
  }
  avatarLabelCache.set(source, { parts, mes, characterId, speakerId, index, timeline, speakers, current, label });
  return label;
}

function setEmotionTimeline(chat, messages) {
  const timeline = emotionTimeline(chat, messages);
  messageEmotions.value = timeline.byMessage;
  messageSpeakerEmotions.value = timeline.bySpeaker;
  currentEmotion.value = timeline.current;
}

function loadChatCharacters(payload = null) {
  const chat = payload?.chat || api.chat.get();
  if (!chat) {
    messageEmotions.value = new Map();
    messageSpeakerEmotions.value = new Map();
    currentEmotion.value = new Map();
    return;
  }
  const messages = Array.isArray(payload?.messages) ? payload.messages : api.messages.get();
  setEmotionTimeline(chat, Array.isArray(messages) ? messages : []);
  const ids = new Set();
  if (chat.characterId) ids.add(chat.characterId);
  for (const character of chat.characters || []) {
    if (character?.id) ids.add(character.id);
  }
  for (const id of ids) {
    loadCharacter(id)
      .catch(error => console.error(`Failed to refresh emotions for ${id}`, error));
  }
}

async function saveState(characterId, value) {
  return requestJson('/state', {
    method: 'PUT',
    body: JSON.stringify({ character: characterId, ...value })
  });
}

async function saveBase(characterId, base) {
  return requestJson('/base', {
    method: 'POST',
    body: JSON.stringify({
      character: characterId,
      data: base.image.base64,
      mime: base.image.mime,
      width: base.image.width,
      height: base.image.height,
      prompt: base.prompt,
      seed: base.seed,
      profile: base.profile,
      createdAt: base.createdAt
    })
  });
}

async function saveImage(characterId, label, image, prompt, profile) {
  return requestJson('/image', {
    method: 'POST',
    body: JSON.stringify({
      character: characterId,
      label,
      data: image.base64,
      mime: image.mime,
      width: image.width,
      height: image.height,
      seed: image.seed,
      prompt,
      profile
    })
  });
}

async function deleteImage(characterId, label) {
  return requestJson(`/image?character=${encodeURIComponent(characterId)}&label=${encodeURIComponent(label)}`, {
    method: 'DELETE'
  });
}

function blobFromBase64(base64, mime) {
  const binary = atob(String(base64 ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mime || 'image/png' });
}

function base64FromBuffer(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

async function imageDataFromUrl(url) {
  if (!url) return null;
  if (url.startsWith('data:')) {
    const comma = url.indexOf(',');
    if (comma < 0) return null;
    const mimeMatch = /^data:([^;,]+)/.exec(url);
    return {
      base64: url.slice(comma + 1),
      mime: mimeMatch?.[1] || 'image/png'
    };
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error('The image could not be loaded');
  const blob = await response.blob();
  return {
    base64: base64FromBuffer(await blob.arrayBuffer()),
    mime: blob.type || 'image/png'
  };
}

function toastError(message, title = 'Emotion generation') {
  try {
    api.ui.toast.error(String(message || 'Generation failed'), title);
  } catch {
    console.error(message);
  }
}

function characterFieldsText(form) {
  const fields = [
    ['Description', form?.description],
    ['Personality', form?.personality],
    ['Scenario', form?.scenario],
    ['First greeting', form?.greetings?.[0]?.text]
  ];
  return fields
    .map(([label, value]) => [label, String(value ?? '').trim()])
    .filter(([, value]) => value)
    .map(([label, value]) => `${label}:\n${value}`)
    .join('\n\n');
}

function inferenceMessages(prompt, parts) {
  const text = String(prompt?.text ?? '').trim();
  if (!text) throw new Error('The inference prompt is empty.');
  const role = prompt?.role === 'user' || prompt?.role === 'assistant' ? prompt.role : 'system';
  if (role === 'user') {
    return [{ role, content: [{ type: 'text', text }, ...parts] }];
  }
  return [{ role, content: text }, { role: 'user', content: parts }];
}

function parseSeedValue(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const seed = Number(text);
  return Number.isInteger(seed) && seed >= 0 ? seed : NaN;
}

function randomSeed() {
  return Math.floor(Math.random() * 2147483647);
}

function finalizeEmotionMessage({ text, parts, speaker, chat }) {
  let events = emotionEventsFromText(text, {
    characterId: chat?.characterId,
    characterName: chat?.characterName,
    characters: chat?.characters,
    speaker
  });
  if (events.length === 0) {
    const fallbackId = speaker?.id || chat?.characterId || '';
    const fallbackName = speaker?.name || chat?.characterName || '';
    for (const part of Array.isArray(parts) ? parts : []) {
      if (part?.type !== 'tool' || part.name !== 'emotion') continue;
      let args = null;
      try {
        args = JSON.parse(typeof part.arguments === 'string' ? (part.arguments || '{}') : JSON.stringify(part.arguments || {}));
      } catch {
        args = null;
      }
      const label = normalizeEmotionLabel(args?.emotion ?? args?.label ?? args?.name);
      if (!label || !fallbackId) continue;
      events = [...events, { id: fallbackId, name: fallbackName, label }];
    }
  }
  return {
    extra: {
      emotions: events.length > 0 ? events.map(event => ({ ...event, source: 'generated' })) : undefined
    }
  };
}

export async function setup(extensionApi, extension) {
  api = extensionApi;

  const settingsDraft = await api.settings.define({
    id: extension.id,
    defaults: { emotionsText: DEFAULT_EMOTIONS_TEXT },
    normalize: value => {
      const emotionsText = typeof value?.emotionsText === 'string' ? value.emotionsText : DEFAULT_EMOTIONS_TEXT;
      return {
        emotionsText,
        labelList: emotionLabelList(emotionsText)
      };
    },
    fields: [
      {
        path: 'emotionsText',
        label: 'Emotion list',
        type: 'textarea',
        rows: 24,
        hint: 'One emotion per line. Write label or label: prompt addition. A bare label is also used as the prompt addition. The default list has 28 emotions. The prompt only offers labels that already have an image for the character or group participant.'
      }
    ]
  });

  const SettingsPanel = {
    setup() {
      return { settingsDraft };
    },
    computed: {
      count() {
        return parseEmotionConfig(settingsDraft.draft.emotionsText).length;
      }
    },
    template: `
      <div class="settings-options emotions-settings">
        <settings-fields :settings="settingsDraft"></settings-fields>
        <p class="muted">{{ count }} emotions configured.</p>
      </div>
    `
  };

  const EmotionTab = {
    props: ['characterId', 'avatarUrl', 'form'],
    data() {
      return {
        loading: true,
        loadError: '',
        profiles: [],
        profilesError: '',
        profile: '',
        prompt: '',
        seed: '',
        preview: null,
        previewGenerated: false,
        savedState: { ...EMPTY_STATE },
        savedImages: [],
        draftImages: [],
        deleted: [],
        recordedBase: null,
        generatingBase: false,
        running: false,
        inferring: false,
        inferringMode: '',
        progress: null,
        queue: [],
        activeLabels: [],
        controller: null,
        cancelRemove: null,
        baseWidth: 140,
        baseObserver: null,
        baseWidthFrame: null
      };
    },
    created() {
      activeTab.value = this;
    },
    computed: {
      configured() {
        return parseEmotionConfig(settingsDraft.applied.emotionsText);
      },
      visibleImages() {
        const deleted = new Set(this.deleted);
        return [
          ...this.savedImages.filter(image => !deleted.has(image.label)),
          ...this.draftImages
        ];
      },
      imageByLabel() {
        return new Map(this.visibleImages.map(image => [image.label, image]));
      },
      missingCount() {
        return this.configured.filter(emotion => !this.imageByLabel.has(emotion.label)).length;
      },
      activeBase() {
        const base = this.recordedBase || this.savedState.base;
        if (!base || !base.prompt || !base.profile || !Number.isInteger(base.seed)) return null;
        return base;
      },
      baseDirty() {
        if (!this.recordedBase) return false;
        if (this.recordedBase.image) return true;
        const saved = this.savedState.base;
        if (!saved) return true;
        return this.recordedBase.prompt !== (saved.prompt || '')
          || this.recordedBase.profile !== (saved.profile || '')
          || this.recordedBase.seed !== saved.seed;
      },
      canGenerateBase() {
        return Boolean(this.prompt.trim() && this.profile && this.profiles.length)
          && !this.generatingBase
          && !this.running
          && !this.inferring
          && !this.loading;
      },
      canUse() {
        return Boolean(this.preview) && !this.generatingBase && !this.running && !this.inferring;
      },
      canGenerateMissing() {
        return Boolean(this.activeBase)
          && this.missingCount > 0
          && !this.generatingBase
          && !this.running
          && !this.inferring
          && !this.loading;
      },
      baseRatio() {
        const profile = this.profiles.find(item => item.name === this.profile);
        const width = profile?.params?.width;
        const height = profile?.params?.height;
        return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
          ? width / height
          : 2 / 3;
      },
      generateDisabled() {
        return !this.generatingBase && !this.canGenerateBase;
      },
      statusText() {
        if (this.inferring) {
          return this.inferringMode === 'character'
            ? 'inferring prompt from character fields...'
            : 'inferring prompt from image...';
        }
        if (this.generatingBase) return 'generating base image...';
        if (this.running && this.progress) {
          return `generating ${this.progress.label} (${this.progress.done}/${this.progress.total})`;
        }
        if (this.running) return 'generating emotions...';
        if (this.loading) return 'loading...';
        return 'idle';
      },
      showProgress() {
        return Boolean(this.running && this.progress);
      },
      generateMissingDisabled() {
        return !this.running && !this.canGenerateMissing;
      }
    },
    watch: {
      characterId: {
        immediate: true,
        handler() {
          this.load();
        }
      },
      profile() {
        this.scheduleBaseWidth();
      },
      baseRatio() {
        this.scheduleBaseWidth();
      }
    },
    mounted() {
      window.addEventListener('beforeunload', this.warnBeforeUnload);
      this.refreshProfiles();
      this.$nextTick(() => this.observeBaseWidth());
    },
    beforeUnmount() {
      window.removeEventListener('beforeunload', this.warnBeforeUnload);
      this.cancel();
      if (this.baseWidthFrame) cancelAnimationFrame(this.baseWidthFrame);
      this.baseWidthFrame = null;
      this.baseObserver?.disconnect();
      this.baseObserver = null;
      if (activeTab.value === this) activeTab.value = null;
    },
    methods: {
      async load() {
        const characterId = this.characterId;
        if (!characterId) return;
        this.cancel();
        this.loading = true;
        this.loadError = '';
        try {
          const data = await loadCharacter(characterId);
          if (this.characterId !== characterId) return;
          this.savedState = data?.state ? { ...EMPTY_STATE, ...data.state } : { ...EMPTY_STATE };
          this.savedImages = Array.isArray(data?.images) ? data.images : [];
          this.draftImages = [];
          this.deleted = [];
          this.recordedBase = null;
          this.queue = [];
          this.progress = null;
          const base = this.savedState.base;
          this.prompt = base?.prompt || '';
          this.profile = base?.profile || this.profile;
          this.seed = Number.isInteger(base?.seed) ? String(base.seed) : '';
          this.preview = base?.url
            ? {
              src: base.url,
              savedUrl: base.url,
              prompt: base.prompt,
              profile: base.profile,
              seed: base.seed,
              width: base.width,
              height: base.height
            }
            : null;
          this.previewGenerated = false;
          if (!this.profile && this.profiles.length > 0) this.profile = this.profiles[0].name;
        } catch (error) {
          if (this.characterId === characterId) this.loadError = error.message;
        } finally {
          if (this.characterId === characterId) this.loading = false;
        }
      },
      async refreshProfiles() {
        this.profilesError = '';
        try {
          await api.imagegen.refresh();
          this.profiles = api.imagegen.profiles().filter(profile => profile.available !== false);
          if (!this.profile && this.profiles.length > 0) this.profile = this.profiles[0].name;
        } catch (error) {
          this.profilesError = error.message;
        }
      },
      scheduleBaseWidth() {
        if (this.baseWidthFrame) return;
        this.baseWidthFrame = requestAnimationFrame(() => {
          this.baseWidthFrame = null;
          this.updateBaseWidth();
        });
      },
      updateBaseWidth() {
        const frame = this.$refs.baseFrame;
        const row = this.$refs.baseRow;
        if (!frame || !row) return;
        const frameHeight = frame.getBoundingClientRect().height;
        if (!frameHeight) return;
        const rowWidth = row.getBoundingClientRect().width || 0;
        const maxWidth = rowWidth > 0 ? Math.max(90, rowWidth - 304) : 360;
        const width = Math.max(80, Math.min(maxWidth, frameHeight * this.baseRatio + 2));
        this.baseWidth = Math.round(width);
      },
      observeBaseWidth() {
        this.scheduleBaseWidth();
        if (typeof ResizeObserver !== 'function' || !this.$refs.baseRow) return;
        this.baseObserver?.disconnect();
        this.baseObserver = markRaw(new ResizeObserver(() => this.scheduleBaseWidth()));
        this.baseObserver.observe(this.$refs.baseRow);
      },
      cancel() {
        this.queue = [];
        this.activeLabels = [];
        if (this.controller) this.controller.abort();
      },
      warnBeforeUnload(event) {
        if (!this.canRevert() && !this.running && !this.generatingBase && !this.inferring) return;
        event.preventDefault();
        event.returnValue = '';
      },
      isDirty() {
        return this.draftImages.length > 0 || this.deleted.length > 0 || this.baseDirty;
      },
      canRevert() {
        return this.isDirty() || this.previewGenerated;
      },
      baseFieldChanged(field) {
        if (!this.recordedBase) return false;
        const saved = this.savedState.base;
        if (!saved) return true;
        return this.recordedBase[field] !== saved[field];
      },
      seedValue() {
        const value = parseSeedValue(this.seed);
        return Number.isNaN(value) ? null : value;
      },
      openPreview() {
        if (!this.preview?.src) return;
        api.ui.openImagePreview(this.preview.src, 'Base picture');
      },
      openImage(image) {
        if (!image?.url) return;
        api.ui.openImagePreview(image.url, image.label || 'Emotion');
      },
      async inferPrompt(kind = 'image') {
        if (this.inferring || this.generatingBase || this.running) return;
        const previous = this.prompt;
        let source = '';
        let parts = null;
        let promptId = INFER_IMAGE_PROMPT_ID;
        if (kind === 'character') {
          const text = characterFieldsText(this.form);
          if (!text) {
            toastError('The character has no description, personality, scenario, or first greeting.', 'Infer prompt');
            return;
          }
          parts = [{ type: 'text', text }];
          promptId = INFER_CHARACTER_PROMPT_ID;
        } else {
          source = this.preview?.src || this.avatarUrl;
          if (!source) {
            toastError('Generate or select an image first.', 'Infer prompt');
            return;
          }
        }
        this.inferring = true;
        this.inferringMode = kind;
        this.prompt = '';
        this.controller = new AbortController();
        this.cancelRemove = api.activity.registerCancel(() => this.cancel());
        api.activity.begin('emotions', { slow: true });
        try {
          if (kind !== 'character') {
            const support = await api.providers.visionSupport('image-prompt');
            if (!support?.vision) throw new Error('The current model does not support vision.');
            const image = await imageDataFromUrl(source);
            if (!image) throw new Error('The image could not be loaded.');
            parts = [{ type: 'image_url', image_url: { url: `data:${image.mime};base64,${image.base64}` } }];
          }
          const definition = api.context.prompt(promptId);
          let text = '';
          await api.generate.stream(inferenceMessages(definition, parts), {
            signal: this.controller.signal,
            tools: [],
            llmRequestType: 'image-prompt',
            onEvent: event => {
              if (event.type === 'delta' && typeof event.text === 'string') {
                text += event.text;
                this.prompt = text;
              }
              if (event.type === 'error') throw new Error(event.error || 'Generation failed');
            }
          });
          const cleaned = text.trim().replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim();
          if (!cleaned) throw new Error('The model returned an empty prompt.');
          this.prompt = cleaned.slice(0, 2000);
        } catch (error) {
          if (!this.prompt.trim()) this.prompt = previous;
          if (error?.name !== 'AbortError') {
            toastError(error.message, 'Infer prompt');
          }
        } finally {
          this.cancelRemove?.();
          this.cancelRemove = null;
          this.controller = null;
          this.inferring = false;
          this.inferringMode = '';
          api.activity.end('emotions');
        }
      },
      async generateBase() {
        const prompt = this.prompt.trim();
        const seed = this.seedValue();
        if (seed === null && String(this.seed).trim()) {
          toastError('Seed must be a whole number.', 'Base image');
          return;
        }
        if (!prompt || !this.profile || this.generatingBase || this.running || this.inferring) return;
        this.generatingBase = true;
        this.controller = new AbortController();
        this.cancelRemove = api.activity.registerCancel(() => this.cancel());
        api.activity.begin('emotions', { slow: true });
        try {
          const usedSeed = seed ?? randomSeed();
          const result = await api.imagegen.generate(
            { profile: this.profile, prompt, seed: usedSeed, batchSize: 1 },
            { signal: this.controller.signal }
          );
          const image = Array.isArray(result?.images) ? result.images[0] : null;
          if (!image?.base64) throw new Error('Image generation returned no image.');
          this.preview = {
            src: `data:${image.mime || 'image/png'};base64,${image.base64}`,
            base64: image.base64,
            mime: image.mime || 'image/png',
            width: Number.isInteger(image.width) ? image.width : null,
            height: Number.isInteger(image.height) ? image.height : null,
            seed: Number.isInteger(image.seed) ? image.seed : usedSeed,
            prompt,
            profile: this.profile
          };
          this.previewGenerated = true;
        } catch (error) {
          if (error?.name !== 'AbortError') toastError(error.message, 'Base image');
        } finally {
          this.cancelRemove?.();
          this.cancelRemove = null;
          this.controller = null;
          this.generatingBase = false;
          api.activity.end('emotions');
        }
      },
      async useBase(setAvatar) {
        if (!this.canUse || !this.preview) return;
        const fieldSeed = this.seedValue();
        if (fieldSeed === null && String(this.seed).trim()) {
          toastError('Seed must be a whole number.', 'Base image');
          return;
        }
        const seed = fieldSeed === null
          ? (Number.isInteger(this.preview.seed) ? this.preview.seed : null)
          : fieldSeed;
        const prompt = String(this.preview.prompt || this.prompt).trim();
        const profile = this.preview.profile || this.profile;
        this.recordedBase = {
          prompt,
          profile,
          seed,
          image: this.preview.base64
            ? {
              base64: this.preview.base64,
              mime: this.preview.mime,
              width: this.preview.width,
              height: this.preview.height
            }
            : null,
          savedUrl: this.preview.savedUrl || null,
          width: this.preview.width,
          height: this.preview.height,
          createdAt: new Date().toISOString()
        };
        this.prompt = prompt;
        this.profile = profile;
        if (seed !== null) this.seed = String(seed);
        if (setAvatar) await this.stagePreviewAvatar();
      },
      async stagePreviewAvatar() {
        if (!this.preview) return;
        try {
          let image = this.preview.base64
            ? { base64: this.preview.base64, mime: this.preview.mime }
            : await imageDataFromUrl(this.preview.savedUrl);
          if (!image) throw new Error('The image could not be loaded.');
          const bytes = blobFromBase64(image.base64, image.mime);
          const file = new File([bytes], 'emotion-base.png', { type: image.mime || 'image/png' });
          api.characters.stageAvatar(file);
        } catch (error) {
          toastError(error.message, 'Set avatar');
        }
      },
      queueAllMissing() {
        if (!this.canGenerateMissing) return;
        const labels = this.configured
          .filter(emotion => !this.imageByLabel.has(emotion.label))
          .map(emotion => emotion.label);
        this.queueEmotions(labels);
      },
      queueEmotion(label) {
        this.queueEmotions([label]);
      },
      queueEmotions(labels) {
        if (this.inferring || this.generatingBase) return;
        if (!this.activeBase) {
          toastError('Use a base image with a seed first.', 'Emotion generation');
          return;
        }
        const queued = new Set(this.queue);
        const active = new Set(this.activeLabels);
        for (const label of labels) {
          if (!label || this.imageByLabel.has(label) || queued.has(label) || active.has(label)) continue;
          this.queue.push(label);
          queued.add(label);
        }
        if (!this.running) this.processQueue();
      },
      async processQueue() {
        if (this.running || this.queue.length === 0) return;
        const base = this.activeBase;
        if (!base) {
          toastError('Use a base image with a seed first.', 'Emotion generation');
          return;
        }
        this.running = true;
        this.controller = new AbortController();
        this.cancelRemove = api.activity.registerCancel(() => this.cancel());
        api.activity.begin('emotions', { slow: true });
        const failures = [];
        try {
          while (this.queue.length > 0) {
            const batchLabels = this.queue.splice(0);
            const emotions = batchLabels
              .map(label => this.configured.find(emotion => emotion.label === label))
              .filter(Boolean);
            if (emotions.length === 0) continue;
            this.activeLabels = emotions.map(emotion => emotion.label);
            const result = await generateMissingEmotions({
              emotions,
              existingLabels: new Set(this.visibleImages.map(image => image.label)),
              base,
              generate: ({ profile, prompt, seed, signal }) => api.imagegen.generate({ profile, prompt, seed, batchSize: 1 }, { signal }),
              save: (label, image, prompt) => this.stageGeneratedImage(label, image, prompt),
              signal: this.controller.signal,
              onProgress: progress => {
                this.progress = {
                  label: progress.label,
                  done: progress.done,
                  total: progress.total
                };
              }
            });
            failures.push(...result.failed);
            this.activeLabels = [];
          }
        } catch (error) {
          if (error?.name !== 'AbortError') failures.push({ label: '', message: error.message });
        } finally {
          this.cancelRemove?.();
          this.cancelRemove = null;
          this.controller = null;
          this.running = false;
          this.progress = null;
          this.activeLabels = [];
          api.activity.end('emotions');
        }
        if (failures.length > 0) {
          const names = failures.map(item => item.label).filter(Boolean).join(', ');
          const first = failures.find(item => item.message)?.message || '';
          toastError(`${failures.length} failed${names ? `: ${names}` : ''}${first ? ` (${first})` : ''}`, 'Emotion generation');
        }
      },
      stageGeneratedImage(label, image, prompt) {
        const base = this.activeBase || this.recordedBase || this.savedState.base;
        const record = {
          label,
          url: `data:${image.mime || 'image/png'};base64,${image.base64}`,
          base64: image.base64,
          mime: image.mime || 'image/png',
          width: Number.isInteger(image.width) ? image.width : null,
          height: Number.isInteger(image.height) ? image.height : null,
          seed: Number.isInteger(image.seed) ? image.seed : base?.seed ?? null,
          prompt,
          profile: base?.profile || '',
          createdAt: new Date().toISOString(),
          staged: true
        };
        this.draftImages = [...this.draftImages.filter(item => item.label !== label), record];
        return record;
      },
      deleteEmotion(image) {
        if (!image || this.generatingBase || this.running || this.inferring) return;
        if (image.staged) {
          this.draftImages = this.draftImages.filter(item => item.label !== image.label);
          return;
        }
        if (!this.deleted.includes(image.label)) this.deleted = [...this.deleted, image.label];
      },
      deleteAll() {
        if (this.generatingBase || this.running || this.inferring) return;
        if (this.visibleImages.length === 0) return;
        const labels = this.savedImages.map(image => image.label);
        this.deleted = [...new Set([...this.deleted, ...labels])];
        this.draftImages = [];
      },
      async commit() {
        if (!this.isDirty()) return;
        if (this.running || this.generatingBase || this.inferring) {
          api.ui.toast.info('Stop the current generation before applying emotion changes.', 'Emotions');
          return;
        }
        for (const label of this.deleted) {
          await deleteImage(this.characterId, label);
        }
        for (const image of this.draftImages) {
          await saveImage(this.characterId, image.label, image, image.prompt, image.profile);
        }
        if (this.recordedBase && this.baseDirty) {
          if (this.recordedBase.image) {
            await saveBase(this.characterId, this.recordedBase);
          } else {
            await saveState(this.characterId, {
              base: {
                prompt: this.recordedBase.prompt,
                seed: this.recordedBase.seed,
                profile: this.recordedBase.profile,
                width: this.recordedBase.width,
                height: this.recordedBase.height,
                createdAt: this.recordedBase.createdAt
              }
            });
          }
        }
        await this.load();
      },
      async discard() {
        await this.load();
      }
    },
    template: `
      <div class="emotions-tab">
        <div class="emotions-status-line">
          <span>Status: {{ statusText }}</span>
          <progress v-if="showProgress" class="emotions-progress" :value="progress.done" :max="progress.total"></progress>
        </div>
        <p v-if="loadError" class="error">{{ loadError }}</p>
        <section class="emotions-panel ui-card">
            <div class="emotions-panel-head">
              <h3 class="emotions-panel-title">Base picture</h3>
              <div class="emotions-infer-actions">
                <icon-button
                  icon="icon-emotions-infer"
                  label="Infer prompt from image"
                  :disabled="inferring || generatingBase || running"
                  @click="inferPrompt('image')"
                ></icon-button>
                <icon-button
                  icon="icon-emotions-infer-text"
                  label="Infer prompt from character fields"
                  :disabled="inferring || generatingBase || running"
                  @click="inferPrompt('character')"
                ></icon-button>
              </div>
            </div>
            <div ref="baseRow" class="emotions-base">
              <div class="emotion-card emotions-base-card" :class="{ 'emotions-base-empty': !preview }" :style="{ width: baseWidth + 'px' }" @click="openPreview">
                <div ref="baseFrame" class="emotions-base-frame">
                  <img v-if="preview" :src="preview.src" class="emotions-base-image" alt="Base picture">
                  <div v-else class="emotions-base-shape"><span class="emotion-card-empty">+</span></div>
                </div>
                <div class="emotion-card-meta">
                  <span class="emotion-card-label">base</span>
                </div>
              </div>
              <div class="emotions-base-fields">
                <label class="settings-field" :class="{ 'changed-field': baseFieldChanged('prompt') }">
                  <textarea v-model="prompt" rows="3" placeholder="Base prompt" aria-label="Base prompt" :readonly="inferring"></textarea>
                </label>
                <div class="emotions-field-row">
                  <label class="settings-field emotions-profile" :class="{ 'changed-field': baseFieldChanged('profile') }">
                    <span class="settings-field-head"><span>Image profile</span></span>
                    <select v-model="profile" aria-label="Image generation profile">
                      <option value="">Select a profile</option>
                      <option v-for="option in profiles" :key="option.name" :value="option.name">{{ option.name }}</option>
                    </select>
                  </label>
                  <label class="settings-field emotions-seed" :class="{ 'changed-field': baseFieldChanged('seed') }">
                    <span class="settings-field-head"><span>Seed</span></span>
                    <input v-model="seed" type="text" inputmode="numeric" placeholder="Random" aria-label="Seed" @keydown.enter.prevent>
                  </label>
                </div>
                <div class="emotions-base-actions">
                  <button type="button" class="btn btn-primary emotions-generate" :disabled="generateDisabled" @click="generatingBase ? cancel() : generateBase()">
                    {{ generatingBase ? 'Cancel' : 'Generate' }}
                  </button>
                  <button type="button" class="btn btn-secondary" :disabled="!canUse" title="Record this image as base for emotions" @click="useBase(false)">Use</button>
                  <button type="button" class="btn btn-secondary" :disabled="!canUse" title="Record this image as base for emotions and set avatar to it" @click="useBase(true)">Use and set avatar</button>
                </div>
                <p v-if="profilesError" class="error">{{ profilesError }}</p>
                <empty-state v-else-if="!profiles.length" icon="icon-tab-imagegen" compact>No image generation profiles are available.<template #hint>Create one in Settings, Image generation.</template></empty-state>
              </div>
            </div>
          </section>

          <section class="emotions-panel ui-card">
            <div class="emotions-list-head">
              <h3 class="emotions-panel-title">Emotions</h3>
              <div class="emotions-list-actions">
                <button type="button" class="btn emotions-generate-missing" :class="running ? 'btn-secondary' : 'btn-primary'" :disabled="generateMissingDisabled" @click="running ? cancel() : queueAllMissing()">
                  {{ running ? 'Cancel' : 'Generate missing (' + missingCount + ')' }}
                </button>
                <button type="button" class="btn btn-ghost btn-sm" :disabled="!visibleImages.length || generatingBase || running || inferring" @click="deleteAll">Delete all</button>
              </div>
            </div>
            <div v-if="configured.length" class="emotions-grid" :style="{ '--emotion-card-aspect': baseRatio }">
              <div v-for="emotion in configured" :key="emotion.label" class="emotion-card" :class="{ 'emotion-card-missing': !imageByLabel.get(emotion.label) }" @click="imageByLabel.get(emotion.label) ? openImage(imageByLabel.get(emotion.label)) : queueEmotion(emotion.label)">
                <div class="emotion-card-image">
                  <img v-if="imageByLabel.get(emotion.label)" :src="imageByLabel.get(emotion.label).url" :alt="emotion.label">
                  <span v-else class="emotion-card-empty">+</span>
                </div>
                <div class="emotion-card-meta">
                  <span class="emotion-card-label">{{ emotion.label }}</span>
                  <span class="emotion-card-phrase" :title="emotion.phrase">{{ emotion.phrase }}</span>
                </div>
                <icon-button
                  icon="icon-delete"
                  label="Delete image"
                  class="emotion-card-delete"
                  v-if="imageByLabel.get(emotion.label)"
                  :disabled="generatingBase || running || inferring"
                  @click.stop="deleteEmotion(imageByLabel.get(emotion.label))"
                ></icon-button>
              </div>
            </div>
            <empty-state v-else icon="icon-emotions" compact>No emotions configured.<template #hint>Add them in Settings, Emotions.</template></empty-state>
          </section>
      </div>
    `
  };

  const emotionLabelsFor = chat => emotionLabelsWithImages(chat, settingsDraft.applied.emotionsText);
  const prepareEmotionLabels = chat => {
    const labels = emotionLabelsFor(chat);
    if (labels.length > 0) {
      settingsDraft.applied.labelList = labels.join(', ');
      settingsDraft.applied.exampleLabel = labels[0];
    }
    return labels.length > 0;
  };

  const disposeEmotionLabels = registerEmotionLabelSource(async characterId => {
    const labels = parseEmotionConfig(settingsDraft.applied.emotionsText).map(item => item.label);
    if (!characterId) return labels;
    const data = await requestJson(`/state?character=${encodeURIComponent(characterId)}`);
    for (const image of Array.isArray(data?.images) ? data.images : []) {
      const label = normalizeEmotionLabel(image?.label);
      if (label) labels.push(label);
    }
    return labels;
  });

  const disposers = [
    api.messages.registerExtensionState('emotions', {
      dropOnTruncate: true,
      executionNames: ['emotion']
    }),
    disposeEmotionLabels,
    api.messages.registerFinalizer(finalizeEmotionMessage),
    api.ui.registerCharacterEditTab({
      id: 'emotions',
      label: 'Emotions',
      shortLabel: 'EMOTE',
      description: 'View and generate emotion portraits for this character.',
      icon: 'icon-emotions',
      order: 60,
      component: EmotionTab,
      dirty: () => Boolean(activeTab.value?.isDirty()),
      revertable: () => Boolean(activeTab.value?.canRevert()),
      apply: () => activeTab.value?.commit(),
      revert: () => activeTab.value?.discard()
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: SettingsPanel,
      settings: settingsDraft,
      order: 60
    }),
    api.context.registerBlock({
      id: 'emotions.reminder',
      label: 'Emotion reminder',
      description: 'Placed here by the Emotions extension and cannot be removed. Included in generation prompts when a character in the chat has an emotion portrait. Reminds the model to record the speaking character\'s emotion.',
      text: 'Record the speaking character\'s emotion with an <emotion> tag from the list.',
      role: 'system',
      place: 'beforeInput',
      requires: 'emotions',
      removable: false,
      modes: ['generation'],
      include: context => context?.mode === 'generation'
        && api.tools.enabled('emotion')
        && prepareEmotionLabels(context?.chat),
      inactive: context => {
        if (!api.tools.enabled('emotion')) return '<emotion> tool is disabled';
        if (emotionLabelsFor(context?.chat).length === 0) return 'No emotion portraits';
        return '';
      },
      order: 39
    }),
    api.tools.register({
      id: 'emotion',
      name: 'emotion',
      inline: true,
      hidden: true,
      blockBreak: true,
      stripFromDisplay: true,
      stripFromHistory: true,
      enabledByDefault: true,
      description: 'Records the current emotion of the speaking character. Write <emotion>label</emotion> on its own line at the start of the reply, or right after the <speaker> tag in a group chat. The tag is hidden from the user and selects that character\'s portrait. Choose exactly one label from: {{getopt::emotions.labelList}}.',
      summary: 'Set the reply emotion.',
      inlineExample: '<emotion>{{getopt::emotions.exampleLabel}}</emotion>',
      include: context => context?.mode === 'generation' && prepareEmotionLabels(context?.chat),
      parameters: {
        type: 'object',
        properties: {
          emotion: {
            type: 'string',
            description: 'Emotion label from the offered list.'
          }
        },
        required: ['emotion'],
        additionalProperties: false
      },
      preview(args) {
        const label = normalizeEmotionLabel(args?.emotion);
        return {
          content: '',
          display: '',
          data: label ? { label } : null
        };
      },
      execute(args) {
        const label = normalizeEmotionLabel(args?.emotion);
        return {
          content: '',
          display: '',
          data: label ? { label } : null
        };
      }
    }),
    api.ui.registerAvatarProvider(context => {
      const characterId = context?.characterId;
      if (context?.portrait) {
        if (Array.isArray(context.streamingParts)) {
          const speakerId = context.streamingSpeakerId;
          if (speakerId && speakerId !== characterId) return null;
          const label = context.streamingParts.length > 0 ? emotionFromParts(context.streamingParts) : '';
          return label ? imageUrls[characterId]?.[label] || null : null;
        }
        const messages = Array.isArray(context?.messages) ? context.messages : null;
        const label = messages && messages.length > 0
          ? emotionTimeline(context.chat || api.chat.get(), messages, context.excludeIndex).current.get(characterId) || ''
          : currentEmotion.value.get(characterId) || '';
        return label ? imageUrls[characterId]?.[label] || null : null;
      }
      const label = emotionLabelForMessage(context);
      return label ? imageUrls[characterId]?.[label] || null : null;
    }),
    api.events.on('chatOpened', payload => loadChatCharacters(payload)),
    api.events.on('messagesChanged', payload => loadChatCharacters(payload)),
    settingsDraft.dispose
  ];

  loadChatCharacters();

  return () => {
    for (const dispose of disposers) {
      try {
        dispose();
      } catch (error) {
        console.error('Failed to dispose emotions extension', error);
      }
    }
  };
}
