import { api as httpApi } from '../http.js';
import { applyCharacterExportSpec, characterCardName, characterCardPng, characterFileName } from '../card-export.js';
import { downloadBlob } from '../download.js';
import { parseMarkdown } from '../parser.js';
import { substitute } from '../context.js';
import { speakerSegmentText, speakerSegments, speakerToolSchema } from '../group-chat.js';
import { visibleInlineToolText } from '../inline-tools.js';
import { scanInlineTags } from '../inline-parser.js';
import { previewInlineExecution } from '../inline-materialize.js';
import { emit as emitExtensionEvent } from '../extension-core/events.js';
import { characterExportFormats as declaredCharacterExportFormats } from '../extension-core/exports.js';
import { characterImportFormats } from '../extension-core/imports.js';
import { anchorItems, characterEditTabs } from '../extension-core/registry.js';
import { CHARACTER_EDIT_FIELDS, characterFieldChanged as formFieldChanged, characterFormFromCard, characterGreetingFields, characterGreetingsChanged, cloneCharacterGreetings, emptyCharacterForm, greetingChanged as greetingFieldChanged } from '../forms.js';
import { collectCharacterChanges, revertCharacterChange } from '../character-changes.js';
import { clearCharacterChatDrafts, clearLastChat, readCharacterExportFormat, writeCharacterExportFormat } from '../session-prefs.js';
import { byDeclaredOrder, moveItem } from '../primitives.js';
import { caretLineTop, renderedClickTarget } from '../greeting-caret.js';
import { normalizeAvatarCrop, sameAvatarCrop } from '../avatar-crop.js';
import { greetingImageIds } from '../greetings.js';
import { approximateTokenCount } from '../tokenize.js';
import { messageIsAssistant } from '../message-view.js';
import { referencedAssetUris } from '../asset-uri.js';
import { runExclusiveChatAction } from './session-lock.js';
import { performSelectCharacter } from './navigation.js';
import { classForLabel } from '../tab-label.js';
import { coreDefault, isValidCoreSettingValue } from '../settings.js';

const REFERENCE_PICK_STATE = {
  characterPanelOpen: true,
  chatPanelOpen: ({ characterOnly }) => !characterOnly,
  sidebarTab: 'chats',
  sidebarTabReturn: '',
  personaPanelOpen: false,
  toastPanelOpen: false,
  rightExtensionPanelId: '',
  rightPanelReturn: '',
  groupAddMode: false,
  characterSource: 'active',
  characterSearch: '',
  characterPage: 1
};

function estimatedTokenCount(text, model = '') {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return 0;
  return approximateTokenCount(trimmed, 'en', undefined, model).count;
}

function summaryCount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : 0;
}

function summaryNumber(value) {
  return String(summaryCount(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function summaryBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1).replace(/\.0$/, '')} MB`;
}

function summaryMediaSkippedParts(media) {
  const parts = [];
  if (summaryCount(media?.unused) > 0) parts.push(`${summaryNumber(media.unused)} unused`);
  if (summaryCount(media?.unsupported) > 0) parts.push(`${summaryNumber(media.unsupported)} unsupported`);
  if (summaryCount(media?.overLimit) > 0) parts.push(`${summaryNumber(media.overLimit)} over limit`);
  if (summaryCount(media?.failed) > 0) parts.push(`${summaryNumber(media.failed)} unreadable`);
  return parts;
}

function summaryExtraWarnings(summary) {
  if (!Array.isArray(summary?.warnings)) return [];
  return summary.warnings
    .map(warning => (typeof warning === 'string' ? warning.trim() : ''))
    .filter(Boolean);
}

function importSummaryMessage(summary) {
  const lines = [];
  const file = [summary.format, summaryBytes(summary.bytes)].filter(Boolean).join(', ');
  if (file) lines.push(file);

  const details = [];
  if (Number.isFinite(Number(summary.greetings))) {
    const greetings = summaryCount(summary.greetings);
    details.push(`${summaryNumber(greetings)} greeting${greetings === 1 ? '' : 's'}`);
  }
  if (summary.lorebook && typeof summary.lorebook === 'object') {
    const entries = summaryCount(summary.lorebook.entries);
    const disabled = summaryCount(summary.lorebook.disabled);
    details.push(`${summaryNumber(entries)} lorebook entr${entries === 1 ? 'y' : 'ies'}${disabled > 0 ? ` (${summaryNumber(disabled)} disabled)` : ''}`);
  }
  if (Number.isFinite(Number(summary.tokens))) {
    details.push(`~${summaryNumber(summary.tokens)} tokens`);
  }
  if (details.length) lines.push(details.join(', '));

  const avatar = summary.avatar;
  if (avatar && typeof avatar === 'object') {
    const width = summaryCount(avatar.width);
    const height = summaryCount(avatar.height);
    const originalWidth = summaryCount(avatar.originalWidth);
    const originalHeight = summaryCount(avatar.originalHeight);
    if (avatar.imported !== true) {
      lines.push('Avatar: none');
    } else if (avatar.resized === true && width && height && originalWidth && originalHeight) {
      lines.push(`Avatar: ${originalWidth}x${originalHeight} resized to ${width}x${height}`);
    } else if (width && height) {
      lines.push(`Avatar: ${width}x${height}, original kept`);
    } else {
      lines.push('Avatar: imported');
    }
  }

  const extraWarnings = summaryExtraWarnings(summary);
  if (extraWarnings.length) lines.push(...extraWarnings);

  const media = summary.media;
  if (media && typeof media === 'object') {
    const skipped = summaryMediaSkippedParts(media);
    const total = summaryCount(media.total);
    const imported = summaryCount(media.imported);
    if (total === 0 && imported === 0 && skipped.length === 0) {
      lines.push('Images: none');
    } else {
      const skippedText = skipped.length ? ` (${skipped.join(', ')} skipped)` : '';
      lines.push(`Images: ${summaryNumber(imported)} of ${summaryNumber(total)} imported${skippedText}`);
    }
  }
  return lines.join('\n');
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

function scrollParent(element) {
  let parent = element?.parentElement;
  while (parent) {
    const style = getComputedStyle(parent);
    if (style.overflowY === 'auto' || style.overflowY === 'scroll') return parent;
    parent = parent.parentElement;
  }
  return null;
}

function stopInlineEdit(vm, editingKey) {
  vm[editingKey] = false;
  const selection = window.getSelection();
  if (selection && !selection.isCollapsed) selection.removeAllRanges();
}

function startInlineEdit(vm, event, options) {
  if (vm[options.editingKey]) return;
  const host = event?.currentTarget;
  const container = scrollParent(host);
  const scrollTop = container?.scrollTop ?? 0;
  const target = event
    ? renderedClickTarget(
      options.clickHost || host,
      event.clientX,
      event.clientY,
      options.clickText ?? options.rawText,
      options.caretOptions
    )
    : null;
  vm[options.editingKey] = true;
  vm.$nextTick(() => {
    const field = vm.$refs[options.inputRef];
    if (field && typeof field.autosize === 'function') field.autosize();
    requestAnimationFrame(() => {
      const input = vm.$refs[options.inputRef];
      if (!input) return;
      if (container) container.scrollTop = scrollTop;
      const caret = target === null
        ? options.rawText.length
        : Math.min((options.caretBase ?? 0) + target.offset, input.value.length);
      if (container && target && target.top !== null) {
        const lineTop = caretLineTop(input, caret);
        if (lineTop !== null) container.scrollTop = scrollTop + lineTop - target.top;
      }
      input.focus({ preventScroll: true });
      input.setSelectionRange(caret, caret);
    });
  });
}

function cloneLorebook(value) {
  return value ? JSON.parse(JSON.stringify(value)) : null;
}

function splitLorebookKeys(value) {
  return String(value ?? '').split(',').map(item => item.trim()).filter(Boolean);
}

function lorebookOrderValue(entry) {
  const value = entry?.insertionOrder;
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function sortLorebookEntries(entries) {
  const ordered = [];
  const unordered = [];
  entries.forEach((entry, index) => {
    const order = lorebookOrderValue(entry);
    if (order === null) unordered.push({ entry, index });
    else ordered.push({ entry, index, order });
  });
  ordered.sort((left, right) => left.order - right.order || left.index - right.index);
  return [...ordered.map(item => item.entry), ...unordered.map(item => item.entry)];
}

function lorebookEntryDraft(entry) {
  const source = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
  const secondaryKeys = source.selective === false || !Array.isArray(source.secondaryKeys) ? [] : source.secondaryKeys;
  return {
    id: source.id,
    name: String(source.name ?? ''),
    comment: String(source.comment ?? ''),
    keysText: Array.isArray(source.keys) ? source.keys.join(', ') : '',
    secondaryKeysText: secondaryKeys.join(', '),
    content: String(source.content ?? ''),
    enabled: source.enabled !== false,
    constant: Boolean(source.constant),
    position: source.position ?? 'before_char',
    depth: source.depth ?? 4,
    logic: source.logic ?? 'and-any',
    caseSensitive: typeof source.caseSensitive === 'boolean' ? source.caseSensitive : null
  };
}

function lorebookDraft(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Array.isArray(value.entries) ? sortLorebookEntries(value.entries) : [];
  return {
    name: String(value.name ?? ''),
    description: String(value.description ?? ''),
    scanDepth: value.scanDepth ?? null,
    tokenBudget: value.tokenBudget ?? null,
    recursiveScanning: Boolean(value.recursiveScanning),
    enabled: value.enabled !== false,
    entries: entries.map(lorebookEntryDraft)
  };
}

function lorebookEntryPayload(entry) {
  const payload = { ...entry };
  delete payload.keysText;
  delete payload.secondaryKeysText;
  payload.keys = splitLorebookKeys(entry.keysText);
  payload.secondaryKeys = splitLorebookKeys(entry.secondaryKeysText);
  return payload;
}

function lorebookPayload(value) {
  if (!value) return null;
  return {
    name: value.name ?? '',
    description: value.description ?? '',
    scanDepth: value.scanDepth ?? null,
    tokenBudget: value.tokenBudget ?? null,
    recursiveScanning: Boolean(value.recursiveScanning),
    enabled: value.enabled !== false,
    entries: Array.isArray(value.entries) ? value.entries.map(lorebookEntryPayload) : []
  };
}

function lorebookSignature(value) {
  return JSON.stringify(lorebookPayload(value));
}

export const charactersMethods = {
  characterCardClass(character) {
    return classForLabel('character-card', character?.id || character?.name || '');
  },
  personaCardClass(persona) {
    return classForLabel('persona-card', persona?.id || persona?.name || '');
  },
  groupParticipantClass(participant) {
    return classForLabel('chat-group-member', participant?.id || participant?.name || '');
  },
  personaFieldClass(field) {
    return classForLabel('persona-field-option', field?.id || field?.label || '');
  },
  async extensionOpenCharacterTab(tabId) {
    if (typeof tabId !== 'string' || !tabId.trim()) throw new Error('Character edit tab id is required');
    if (!this.selectedCharacter) return false;
    await this.selectTab('character');
    this.selectCharacterEditTab(tabId.trim());
    return true;
  },
  selectCharacterEditTab(tab) {
    if (this.characterEditTab === tab) return;
    if (this.referencePickMode) this.cancelReferencePick();
    this.characterEditTab = tab;
    if (tab !== 'greetings') this.characterGreetingEditing = false;
    this.characterCreatorNotesEditing = false;
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  selectGreeting(index) {
    if (index < 0 || index >= this.characterGreetingList.length) return;
    this.characterGreetingIndex = index;
  },
  startGreetingEdit(event, segment = null) {
    const raw = String(this.selectedGreetingText ?? '');
    startInlineEdit(this, event, {
      editingKey: 'characterGreetingEditing',
      inputRef: 'greetingEditInput',
      rawText: raw,
      clickText: typeof segment?.rawText === 'string' ? segment.rawText : raw,
      caretBase: Number.isFinite(segment?.rawStart) ? segment.rawStart : 0
    });
  },
  stopGreetingEdit() {
    stopInlineEdit(this, 'characterGreetingEditing');
  },
  startCreatorNotesEdit(event) {
    const shadowRoot = event?.currentTarget?.shadowRoot ?? null;
    startInlineEdit(this, event, {
      editingKey: 'characterCreatorNotesEditing',
      inputRef: 'creatorNotesEditInput',
      rawText: String(this.characterEditForm.creator_notes ?? ''),
      clickHost: shadowRoot ? shadowRoot.querySelector('.notes-preview-content') : event?.currentTarget,
      caretOptions: { shadowRoot }
    });
  },
  stopCreatorNotesEdit() {
    stopInlineEdit(this, 'characterCreatorNotesEditing');
  },
  greetingSnippet(text) {
    const name = this.characterEditForm.name || this.selectedCharacter?.name || 'Character';
    const visible = visibleInlineToolText(String(text ?? ''), [speakerToolSchema], { final: true });
    const value = substitute(visible, name, this.activeUserName).replace(/\s+/g, ' ').trim();
    return value || 'empty';
  },
  greetingPreviewToolBody(part) {
    if (!part || part.type !== 'tool' || part.inline !== true) return null;
    const tool = this.availableTools.find(item => item.name === part.name);
    return tool?.component || null;
  },
  setCharacterLorebook(value) {
    this.characterLorebook = value;
  },
  async extensionSetCharacterLorebook(characterId, lorebook) {
    const data = await httpApi.setCharacterLorebook(characterId, lorebook);
    const card = data.character;
    if (this.selectedCharacter?.id === characterId) {
      this.selectedCharacter = { ...this.selectedCharacter, lorebookEntries: card.lorebookEntries };
      if (this.characterCard?.id === characterId) this.characterCard = card;
      if (this.characterEditId === characterId && !this.characterEditDirty) {
        const draft = lorebookDraft(card.lorebook);
        this.characterLorebook = draft;
        this.characterLorebookOriginal = cloneLorebook(draft);
      }
    }
    return card;
  },
  extensionPickCharacterChat(options = {}) {
    if (this.extensionBusy) return Promise.resolve(null);
    if (this.referencePickResolve) this.finishReferencePick(null);
    const characterOnly = options?.characterOnly === true;
    this.referencePickPrevious = Object.fromEntries(
      Object.keys(REFERENCE_PICK_STATE).map(key => [key, this[key]])
    );
    this.referencePickMode = 'character';
    this.referencePickCharacterOnly = characterOnly;
    this.referencePickExcludeId = String(options?.excludeCharacterId ?? '');
    this.referencePickCharacter = null;
    this.referenceChats = [];
    this.referenceChatsLoading = false;
    this.referenceChatsError = '';
    this.referenceChatToken += 1;
    for (const [key, value] of Object.entries(REFERENCE_PICK_STATE)) {
      this[key] = typeof value === 'function' ? value({ characterOnly }) : value;
    }
    if (this.isSmallScreen()) this.chatPanelOpen = false;
    this.loadCharacters().catch(error => {
      this.referenceChatsError = error.message;
    });
    return new Promise(resolve => {
      this.referencePickResolve = resolve;
    });
  },
  chooseReferenceCharacter(character) {
    if (!this.referencePickMode || !character || character.deleted) return Promise.resolve([]);
    if (this.referencePickCharacterOnly && this.referencePickExcludeId
      && String(character.id) === String(this.referencePickExcludeId)) return Promise.resolve([]);
    if (this.referencePickCharacterOnly) {
      this.finishReferencePick({ character, chat: null });
      return Promise.resolve([]);
    }
    this.referencePickCharacter = character;
    this.referencePickMode = 'chat';
    if (this.isSmallScreen()) {
      this.characterPanelOpen = false;
      this.chatPanelOpen = true;
    }
    this.referenceChats = [];
    this.referenceChatsError = '';
    this.referenceChatsLoading = true;
    const token = ++this.referenceChatToken;
    const loading = httpApi.chats(character.id)
      .then(data => {
        if (token !== this.referenceChatToken) return [];
        this.referenceChats = Array.isArray(data?.chats) ? data.chats : [];
        return this.referenceChats;
      })
      .catch(error => {
        if (token === this.referenceChatToken) this.referenceChatsError = error.message;
        return [];
      })
      .finally(() => {
        if (token === this.referenceChatToken) this.referenceChatsLoading = false;
      });
    return loading;
  },
  pickReferenceChat(chat) {
    if (this.referencePickMode !== 'chat' || !chat || chat.error) return;
    const character = this.referencePickCharacter;
    this.finishReferencePick(character ? { character, chat } : null);
  },
  cancelReferencePick() {
    this.finishReferencePick(null);
  },
  finishReferencePick(selection) {
    const resolve = this.referencePickResolve;
    const previous = this.referencePickPrevious;
    this.referencePickResolve = null;
    this.referencePickPrevious = null;
    this.referencePickMode = '';
    this.referencePickCharacterOnly = false;
    this.referencePickExcludeId = '';
    this.referencePickCharacter = null;
    this.referenceChats = [];
    this.referenceChatsLoading = false;
    this.referenceChatsError = '';
    this.referenceChatToken += 1;
    if (previous) {
      const restorePage = previous.characterPage;
      const reloadCharacters = previous.characterSource !== this.characterSource
        || previous.characterSearch !== this.characterSearch
        || previous.characterPage !== this.characterPage;
      for (const key of Object.keys(REFERENCE_PICK_STATE)) {
        this[key] = previous[key];
      }
      this.savePanelState();
      if (reloadCharacters) this.loadCharacters().catch(error => this.showError(error.message));
      this.$nextTick(() => {
        this.characterPage = restorePage;
      });
    }
    resolve?.(selection);
  },
  addGreeting() {
    const greetings = cloneCharacterGreetings(this.characterEditForm.greetings);
    greetings.push({ text: '', images: [] });
    this.characterEditForm.greetings = greetings;
    this.characterGreetingIndex = greetings.length - 1;
  },
  deleteGreeting(index) {
    if (index < 0 || index >= this.characterGreetingList.length) return;
    const greetings = cloneCharacterGreetings(this.characterEditForm.greetings);
    const removed = greetings.splice(index, 1)[0];
    if (greetings.length === 0) greetings.push({ text: '', images: [] });
    this.characterEditForm.greetings = greetings;
    this.greetingImageStaging.release((removed?.images || []).map(record => record?.id).filter(Boolean));
    if (this.characterGreetingIndex > index) this.characterGreetingIndex -= 1;
    this.characterGreetingIndex = Math.max(0, Math.min(this.characterGreetingIndex, this.characterGreetingList.length - 1));
  },
  moveGreeting(fromIndex, toIndex) {
    const greetings = cloneCharacterGreetings(this.characterEditForm.greetings);
    if (fromIndex < 0 || fromIndex >= greetings.length) return;
    const selected = this.characterGreetingIndex;
    const target = moveItem(greetings, fromIndex, toIndex);
    this.characterEditForm.greetings = greetings;
    if (selected === fromIndex) {
      this.characterGreetingIndex = target;
    } else if (fromIndex < selected && selected < toIndex) {
      this.characterGreetingIndex = selected - 1;
    } else if (toIndex <= selected && selected < fromIndex) {
      this.characterGreetingIndex = selected + 1;
    }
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
      ['author_note', form.author_note],
      ['greeting', this.selectedGreetingText]
    ].map(([field, value]) => [field, String(value ?? '')]);
  },
  characterTokenTarget() {
    const provider = this.requestTypeProvider('chat');
    const model = this.requestTypeModel('chat');
    const backend = provider ? this.backends.find(item => item.id === provider.type) : null;
    const tokenCounting = this.uiSettings.tokenCounting === 'approximate' ? 'approximate' : 'backend';
    const backendCanCountTokens = Boolean(provider && backend && backend.supportsTokenCounting);
    const canCountTokens = tokenCounting === 'backend' && backendCanCountTokens;
    return {
      provider,
      model,
      canCountTokens,
      backendCanCountTokens,
      signature: `${tokenCounting}|${provider ? `${provider.id}|${provider.type}|${model}` : ''}`
    };
  },
  characterTokenStaleFields() {
    const target = this.characterTokenTarget();
    const counts = this.characterTokenProvider === target.signature ? this.characterTokenCounts : {};
    return this.characterTokenFields()
      .filter(([field, text]) => {
        const entry = counts[field];
        if (!entry || entry.text !== text || entry.failed) return true;
        return !entry.precise && entry.approximate !== !target.canCountTokens;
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
    const entry = this.characterTokenCounts[field];
    if (!entry || !Number.isFinite(entry.count)) return this.characterTokenPending[field] ? '...' : '';
    const approximation = entry.approximate && entry.count > 0 ? '~' : '';
    return `${approximation}${entry.count} token${entry.count === 1 ? '' : 's'}`;
  },
  characterFieldCountCanRefine(field) {
    if (this.characterTokenPending[field]) return false;
    const entry = this.characterTokenCounts[field];
    if (!entry || !entry.approximate || !Number.isFinite(entry.count) || entry.count <= 0) return false;
    return this.characterTokenTarget().backendCanCountTokens;
  },
  setCharacterTokenCount(field, entry) {
    this.characterTokenCounts = { ...this.characterTokenCounts, [field]: entry };
    this.clearCharacterTokenPending(field);
  },
  async refineCharacterFieldCount(field) {
    if (!this.characterFieldCountCanRefine(field)) return;
    const target = this.characterTokenTarget();
    const editId = this.characterEditId;
    const text = this.characterTokenFields().find(([name]) => name === field)?.[1] ?? '';
    if (!text.trim()) return;
    this.characterTokenPending = { ...this.characterTokenPending, [field]: true };
    try {
      const data = await httpApi.countTokens({ llmRequestType: 'chat', text });
      if (!Number.isFinite(data?.count)) throw new Error('Invalid token count');
      const current = this.characterTokenTarget();
      const currentText = this.characterTokenFields().find(([name]) => name === field)?.[1] ?? '';
      if (this.characterEditId !== editId || current.signature !== target.signature || currentText !== text) return;
      this.setCharacterTokenCount(field, { text, count: data.count, approximate: false, precise: true, failed: false });
    } catch (error) {
      const current = this.characterTokenTarget();
      const currentText = this.characterTokenFields().find(([name]) => name === field)?.[1] ?? '';
      if (this.characterEditId === editId && current.signature === target.signature && currentText === text) {
        this.showError(error.message, 'Precise count failed');
      }
    } finally {
      this.clearCharacterTokenPending(field);
    }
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

    const cached = (field, text, approximate) => {
      const entry = this.characterTokenCounts[field];
      if (!entry || entry.failed || entry.text !== text) return null;
      if (entry.precise) return entry;
      return entry.approximate === approximate ? entry : null;
    };

    if (!target.canCountTokens) {
      for (const [field, text] of fields) {
        if (cached(field, text, true)) {
          this.clearCharacterTokenPending(field);
          continue;
        }
        this.setCharacterTokenCount(field, { text, count: estimatedTokenCount(text, target.model), approximate: true, failed: false });
      }
      return;
    }

    await Promise.all(fields.map(async ([field, text]) => {
      if (cached(field, text, false)) {
        this.clearCharacterTokenPending(field);
        return;
      }
      if (!text.trim()) {
        this.setCharacterTokenCount(field, { text, count: 0, approximate: false, failed: false });
        return;
      }
      try {
        const data = await httpApi.countTokens({ llmRequestType: 'chat', text });
        if (run !== this.characterTokenRun) return;
        const valid = Number.isFinite(data.count);
        this.setCharacterTokenCount(field, {
          text,
          count: valid ? data.count : estimatedTokenCount(text, target.model),
          approximate: !valid,
          failed: !valid
        });
      } catch {
        if (run !== this.characterTokenRun) return;
        this.setCharacterTokenCount(field, { text, count: estimatedTokenCount(text, target.model), approximate: true, failed: true });
      }
    }));
  },
  characterFieldChanged(field) {
    return formFieldChanged(this.characterEditForm, this.characterEditOriginal, field);
  },
  greetingChanged(index) {
    return greetingFieldChanged(this.characterEditForm.greetings, this.characterEditOriginal?.greetings, index);
  },
  personaFieldChanged(fieldId) {
    if (!this.characterEditOriginal) return false;
    const current = this.characterEditForm.persona_fields ?? [];
    const original = this.characterEditOriginal.persona_fields ?? [];
    return current.includes(fieldId) !== original.includes(fieldId);
  },
  async loadCharacterEditor() {
    if (!this.selectedCharacter) {
      this.greetingImageStaging.release();
      this.characterEditId = null;
      this.characterEditForm = emptyCharacterForm();
      this.characterEditOriginal = null;
      this.characterLorebook = null;
      this.characterLorebookOriginal = null;
      this.characterAvatarCrop = null;
      this.characterAvatarCropOriginal = null;
      this.characterEditError = '';
      return;
    }
    if (this.characterEditId === this.selectedCharacter.id) return;
    this.characterEditLoading = true;
    this.characterEditError = '';
    this.characterAvatarCrop = normalizeAvatarCrop(this.selectedCharacter.avatarCrop);
    this.characterAvatarCropOriginal = this.characterAvatarCrop;
    this.avatarDrag = null;
    this.avatarPinch = null;
    try {
      const request = this.selectedCharacter.deleted
        ? httpApi.deletedCharacter(this.selectedCharacter.id)
        : httpApi.character(this.selectedCharacter.id);
      const data = await request;
      this.applyCharacterEditor(data.character);
      this.characterCard = data.character;
    } catch (error) {
      this.characterEditError = error.message;
      this.characterLorebook = null;
      this.characterLorebookOriginal = null;
      if (this.characterEditId !== this.selectedCharacter?.id) {
        this.greetingImageStaging.release();
        this.characterEditId = null;
        this.characterEditForm = emptyCharacterForm();
        this.characterEditOriginal = null;
      }
    } finally {
      this.characterEditLoading = false;
    }
  },
  applyCharacterEditor(card) {
    this.greetingImageStaging.release();
    const form = characterFormFromCard(card);
    const lorebook = lorebookDraft(card?.lorebook);
    this.characterLorebook = lorebook;
    this.characterLorebookOriginal = cloneLorebook(lorebook);
    this.characterTokenCounts = {};
    this.characterTokenPending = {};
    this.characterTokenProvider = null;
    this.characterEditId = card?.id ?? this.selectedCharacter?.id ?? null;
    this.characterEditForm = {
      ...form,
      greetings: cloneCharacterGreetings(form.greetings),
      persona_fields: [...form.persona_fields],
      extensions: JSON.parse(JSON.stringify(form.extensions ?? {}))
    };
    this.characterEditOriginal = {
      ...form,
      greetings: cloneCharacterGreetings(form.greetings),
      persona_fields: [...form.persona_fields],
      extensions: JSON.parse(JSON.stringify(form.extensions ?? {}))
    };
    this.characterGreetingIndex = Math.min(this.characterGreetingIndex, Math.max(0, form.greetings.length - 1));
    this.characterGreetingEditing = false;
    this.characterCreatorNotesEditing = false;
    this.characterEditError = '';
    this.characterAvatarCrop = normalizeAvatarCrop(card?.avatarCrop);
    this.characterAvatarCropOriginal = this.characterAvatarCrop;
    this.clearPendingAvatarUpload();
    this.avatarRemovePending = false;
    if (form.greetings.some(entry => Array.isArray(entry.images) && entry.images.length > 0)) this.ensureVisionSupport();
  },
  async revertCharacterEditor() {
    if (!this.characterEditOriginal) return;
    this.greetingImageStaging.release();
    this.characterEditForm = {
      ...this.characterEditOriginal,
      greetings: cloneCharacterGreetings(this.characterEditOriginal.greetings),
      persona_fields: [...this.characterEditOriginal.persona_fields],
      extensions: JSON.parse(JSON.stringify(this.characterEditOriginal.extensions ?? {}))
    };
    this.characterLorebook = cloneLorebook(this.characterLorebookOriginal);
    this.characterAvatarCrop = this.characterAvatarCropOriginal;
    this.characterGreetingIndex = Math.min(this.characterGreetingIndex, Math.max(0, this.characterEditOriginal.greetings.length - 1));
    this.characterGreetingEditing = false;
    this.characterCreatorNotesEditing = false;
    this.characterEditError = '';
    this.clearPendingAvatarUpload();
    this.avatarRemovePending = false;
    for (const tab of characterEditTabs) {
      if (typeof tab.revert !== 'function') continue;
      try {
        await tab.revert();
      } catch (error) {
        this.showError(error.message, 'Revert failed');
      }
    }
  },
  revertCharacterChange(groupKey, hunkKey = null) {
    if (this.characterEditSaving || this.extensionBusy) return;
    const group = this.characterChanges.find(item => item.key === groupKey);
    if (!group) return;
    const hunk = hunkKey === null ? null : group.hunks?.find(item => item.key === hunkKey);
    if (hunkKey !== null && !hunk) return;
    const action = hunk ? hunk.action : group.revert;
    if (action?.type === 'avatar') {
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = false;
      return;
    }
    const greetingImageIdsBefore = greetingImageIds(this.characterEditForm?.greetings?.map(entry => entry?.images));
    const changed = revertCharacterChange(group, hunk, {
      form: this.characterEditForm,
      original: this.characterEditOriginal,
      lorebook: this.characterLorebook,
      lorebookOriginal: this.characterLorebookOriginal,
      avatarCropOriginal: this.characterAvatarCropOriginal,
      setLorebook: value => {
        this.characterLorebook = value;
      },
      setAvatarCrop: this.setCharacterAvatarCrop
    });
    if (!changed) return;
    const greetingImageIdsAfter = greetingImageIds(this.characterEditForm?.greetings?.map(entry => entry?.images));
    const removedGreetingImageIds = [...greetingImageIdsBefore].filter(id => !greetingImageIdsAfter.has(id));
    if (removedGreetingImageIds.length > 0) this.greetingImageStaging.release(removedGreetingImageIds);
    this.characterGreetingIndex = Math.max(0, Math.min(this.characterGreetingIndex, this.characterGreetingList.length - 1));
    this.characterGreetingEditing = false;
    this.characterCreatorNotesEditing = false;
    this.$nextTick(() => this.resizeAutosizeTextareas());
  },
  setPersonaOverride() {
    if (!this.uiSettings.personaId) return;
    this.characterEditForm.persona_override = this.uiSettings.personaId;
  },
  clearPersonaOverride() {
    this.characterEditForm.persona_override = '';
  },
  setContextOverride() {
    if (!this.contextActive) return;
    this.characterEditForm.context_override = this.contextActive;
  },
  clearContextOverride() {
    this.characterEditForm.context_override = '';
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
  restoreCharacterExportFormat() {
    const saved = readCharacterExportFormat(localStorage, this.user);
    if (saved) this.characterExportFormat = saved;
  },
  saveCharacterExportFormat() {
    writeCharacterExportFormat(localStorage, this.user, this.characterExportFormat);
  },
  selectCharacterExportFormat(format) {
    if (!this.characterExportOptions.some(option => option.value === format)) return;
    this.characterExportFormat = format;
  },
  async exportCharacter(format) {
    const character = this.selectedCharacter;
    if (!character || this.characterExporting) return;
    this.characterExporting = true;
    try {
      if (format === 'json' || format === 'png') {
        const data = await httpApi.characterExport(character.id);
        const card = applyCharacterExportSpec(data.card, this.uiSettings?.cardExportSpec);
        const name = characterCardName(card);
        if (format === 'json') {
          const blob = new Blob([`${JSON.stringify(card, null, 2)}\n`], { type: 'application/json' });
          downloadBlob(blob, characterFileName(name, 'json'));
        } else {
          const blob = await characterCardPng(card, character.avatarUrl);
          downloadBlob(blob, characterFileName(name, 'png'));
        }
        return;
      }
      const file = await httpApi.characterExportFormat(character.id, format);
      downloadBlob(file.blob, file.filename || characterFileName(character.name, format));
    } catch (error) {
      this.showError(error.message, 'Export failed');
    } finally {
      this.characterExporting = false;
    }
  },
  async deleteSelectedCharacter() {
    return runExclusiveChatAction(this, { scope: 'navigation' }, async () => {
      const character = this.selectedCharacter;
      if (!character || character.deleted || this.characterEditSaving) return;
      this.characterEditSaving = true;
      this.error = '';
      try {
        await httpApi.deleteCharacter(character.id);
        const saved = this.readLastChat();
        if (saved?.characterId === character.id) clearLastChat(localStorage, this.user);
        this.clearSelection();
        await this.loadCharacters();
        if (this.characters.length > 0) {
          await performSelectCharacter(this, this.characters[0], true);
        }
      } catch (error) {
        this.showError(error.message);
      } finally {
        this.characterEditSaving = false;
      }
    });
  },
  confirmDiscardCharacterEdit() {
    if (!this.characterEditRevertable) return true;
    return window.confirm('Discard unsaved character changes?');
  },
  async toggleCharacterSource() {
    const next = this.characterSource === 'deleted' ? 'active' : 'deleted';
    if (next === 'deleted' && this.deletedCharacterCount === 0) return;
    if (!this.confirmDiscardCharacterEdit()) return;
    return runExclusiveChatAction(this, { scope: 'navigation' }, async () => {
      this.characterSource = next;
      this.characterPage = 1;
      this.error = '';
      this.clearSelection();
      try {
        await this.loadCharacters();
      } catch (error) {
        this.showError(error.message);
      }
    });
  },
  async restoreSelectedCharacter() {
    const character = this.selectedCharacter;
    if (!character?.deleted || this.characterEditSaving) return;
    return runExclusiveChatAction(this, { scope: 'navigation' }, async () => {
      this.characterEditSaving = true;
      this.error = '';
      try {
        const data = await httpApi.restoreCharacter(character.id);
        this.characterSource = 'active';
        this.clearSelection();
        await this.loadCharacters();
        const restored = this.characters.find(item => item.id === data.character.id) ?? data.character;
        if (restored) {
          await performSelectCharacter(this, restored, false, { keepEmpty: true });
        }
        if (data.renamed) {
          this.showToast({ title: 'Restored', message: `Saved as "${data.character.id}".` });
        }
      } catch (error) {
        this.showError(error.message);
      } finally {
        this.characterEditSaving = false;
      }
    });
  },
  async purgeSelectedCharacter() {
    const character = this.selectedCharacter;
    if (!character?.deleted || this.characterEditSaving) return;
    const label = character.name || character.originalId || character.id;
    if (!window.confirm(`Permanently delete "${label}" and all of its chats? This cannot be undone.`)) return;
    return runExclusiveChatAction(this, { scope: 'navigation' }, async () => {
      this.characterEditSaving = true;
      this.error = '';
      try {
        await httpApi.purgeCharacter(character.id);
        clearCharacterChatDrafts(localStorage, this.user, character.originalId || character.id);
        this.clearSelection();
        await this.loadCharacters();
        if (this.deletedCharacterCount === 0) {
          this.characterSource = 'active';
          await this.loadCharacters();
        }
      } catch (error) {
        this.showError(error.message);
      } finally {
        this.characterEditSaving = false;
      }
    });
  },
  async saveCharacterEditor() {
    if (this.characterEditSaving || !this.selectedCharacter || this.selectedCharacter.deleted) return;
    if (!this.characterEditForm.name.trim()) {
      this.characterEditError = 'Name is required.';
      return;
    }
    this.characterEditSaving = true;
    this.characterEditError = '';
    const previousName = this.characterEditOriginal?.name ?? '';
    let greetingSave = null;
    try {
      greetingSave = await this.prepareGreetingImagesForSave(this.selectedCharacter.id);
      const { greetings, ...formFields } = this.characterEditForm;
      const payload = {
        ...formFields,
        ...characterGreetingFields(greetings, greetingSave.lists),
        tags: this.characterEditForm.tags.split(',').map(tag => tag.trim()).filter(Boolean),
        avatar_crop: this.avatarRemovePending ? null : this.characterAvatarCrop
      };
      if (this.characterLorebookChanged) payload.lorebook = lorebookPayload(this.characterLorebook);
      const data = await httpApi.updateCharacter(this.selectedCharacter.id, payload);
      const save = greetingSave;
      greetingSave = null;
      save.commit();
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
      for (const tab of characterEditTabs) {
        if (typeof tab.apply !== 'function') continue;
        await tab.apply();
      }
      const greetingChanged = previousName !== character.name || characterGreetingsChanged(characterFormFromCard(character), this.characterEditOriginal);
      const previousCharacter = this.selectedCharacter ? { ...this.selectedCharacter } : null;
      this.applyCharacterEditor(character);
      if (previousCharacter) {
        this.selectedCharacter = {
          ...previousCharacter,
          hasAvatar: character.hasAvatar ?? false,
          avatarUrl: character.avatarUrl ?? null
        };
      }
      this.characterCard = character;
      this.syncGroupCharacterCard(character);
      emitExtensionEvent('characterSaved', { character });
      await this.loadCharacters();
      const updated = await this.characterById(this.selectedCharacter.id);
      if (updated) this.selectedCharacter = updated;
      if (this.selectedChat) this.selectedChat.characterName = character.name;
      if (greetingChanged && this.selectedChat && !this.selectedChat.draft && this.selectedChat.characterId === this.selectedCharacter.id && this.messages.length <= 1 && !this.isGenerating && !this.chatConflict) {
        await this.openChat({ name: this.selectedChat.name });
      }
    } catch (error) {
      if (greetingSave) await greetingSave.rollback();
      this.characterEditError = error.message;
    } finally {
      this.characterEditSaving = false;
    }
  },
  async loadCharacters() {
    const token = ++this.characterListToken;
    const options = {
      q: this.characterSearch.trim(),
      sort: this.characterSort,
      page: this.characterPage,
      pageSize: this.uiSettings.characterPageSize,
      seed: this.characterSort === 'random' ? this.characterOrderSeed : undefined
    };
    const data = this.characterSource === 'deleted'
      ? await httpApi.deletedCharacters(options)
      : await httpApi.characters(options);
    if (token !== this.characterListToken) return;
    this.characters = data.characters;
    this.characterTotal = data.total;
    this.characterAllTotal = data.allTotal;
    this.characterPageCount = data.pageCount;
    this.characterPage = data.page;
    if (Number.isFinite(data.deletedCount)) this.deletedCharacterCount = data.deletedCount;
    if (this.characterSort === 'random' && Number.isFinite(data.seed)) this.characterOrderSeed = data.seed;
    if (this.characterSource === 'deleted') {
      if (this.selectedCharacter?.deleted) {
        const current = data.characters.find(character => character.id === this.selectedCharacter.id);
        if (current) this.selectedCharacter = current;
      }
      return;
    }
    this.personas = data.personas;
    if (this.selectedCharacter && !this.selectedCharacter.deleted) {
      const current = data.characters.find(character => character.id === this.selectedCharacter.id);
      if (current) this.selectedCharacter = current;
    }
    if (this.uiSettings.personaId && !this.personas.some(persona => persona.id === this.uiSettings.personaId)) {
      if (this.portraitTarget === 'persona') this.portraitOpen = false;
      this.coreSettingsController.commitValue('personaId', '')
        .catch(error => this.showError(error.message, 'Settings not saved'));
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
  async characterById(characterId) {
    return this.characters.find(character => character.id === characterId) ?? await this.fetchCharacterMeta(characterId);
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
  async selectCharacter(character, openFirst = false, options = {}) {
    if (this.selectedCharacter && character && this.selectedCharacter.id !== character.id && !this.confirmDiscardCharacterEdit()) return;
    return runExclusiveChatAction(this, { scope: 'navigation', allowLoading: true }, () => performSelectCharacter(this, character, openFirst, options));
  },
  async loadCharacterAssets(characterId) {
    if (!characterId) return new Map();
    try {
      const data = await httpApi.characterAssets(characterId);
      const assets = Array.isArray(data?.assets) ? data.assets : [];
      const map = new Map();
      for (const asset of assets) {
        if (!asset || typeof asset.uri !== 'string' || !asset.uri || typeof asset.path !== 'string' || !asset.path) continue;
        map.set(asset.uri, asset);
      }
      return map;
    } catch {
      return new Map();
    }
  },
  async ensureCharacterCard() {
    if (this.characterCard && this.characterCard.id === this.selectedCharacter.id) {
      return this.characterCard;
    }
    const data = await httpApi.character(this.selectedCharacter.id);
    this.characterCard = data.character;
    return data.character;
  },
  triggerCardImport() {
    if (this.extensionBusy || this.cardImporting) return;
    this.$refs.cardImportInput?.click();
  },
  characterImportSummaryMode() {
    const value = this.uiSettings?.cardImportShowSummary;
    return isValidCoreSettingValue('cardImportShowSummary', value) ? value : coreDefault('cardImportShowSummary');
  },
  showCharacterImportSummary(summary, mode = 'warnings') {
    if (mode === 'never' || !summary || typeof summary !== 'object') return false;
    const warnings = [
      ...summaryMediaSkippedParts(summary.media),
      ...summaryExtraWarnings(summary)
    ];
    if (mode === 'warnings' && warnings.length === 0) return false;
    const message = importSummaryMessage(summary);
    if (!message) return false;
    this.showToast({
      type: 'info',
      title: warnings.length > 0 ? 'Card imported with warnings' : 'Card imported',
      message
    });
    return true;
  },
  async importCharacterFile(file, options = {}) {
    let data;
    try {
      data = await httpApi.importCharacter(file, { duplicatePolicy: options.duplicatePolicy });
    } catch (error) {
      const askDuplicate = this.uiSettings?.cardImportDuplicateNames === 'ask';
      if (error.status === 409 && !options.duplicatePolicy && askDuplicate) {
        if (!window.confirm(`${error.serverMessage || 'A character with this name already exists.'} Import it as a copy?`)) return null;
        data = await httpApi.importCharacter(file, { duplicatePolicy: 'rename' });
      } else {
        throw error;
      }
    }
    const summaryMode = this.characterImportSummaryMode();
    if (options.summary !== false && summaryMode !== 'never') {
      this.showCharacterImportSummary(data.character?.importSummary, summaryMode);
    }
    await this.loadCharacters();
    const created = await this.characterById(data.character.id);
    if (options.select !== false && created && this.uiSettings?.cardImportOpenAfterImport !== false) {
      await this.selectCharacter(created, true);
    }
    if (created && data.character?.importSummary) {
      return { ...created, importSummary: data.character.importSummary };
    }
    return created ?? data.character;
  },
  async importCard(event) {
    const input = event.target;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file || this.extensionBusy || this.cardImporting) return;
    this.cardImporting = true;
    this.error = '';
    try {
      await this.importCharacterFile(file);
    } catch (error) {
      this.showError(error.message, 'Import failed');
    } finally {
      this.cardImporting = false;
    }
  },
  openCharacterModal() {
    if (this.extensionBusy) return;
    this.newCharacterName = '';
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
    if (!this.newCharacterName.trim()) {
      this.characterError = 'Name is required.';
      return;
    }
    this.characterSaving = true;
    try {
      const data = await httpApi.createCharacter({ name: this.newCharacterName });
      this.characterModalOpen = false;
      this.newCharacterName = '';
      await this.loadCharacters();
      const created = await this.characterById(data.character.id);
      if (created) {
        await this.selectCharacter(created, true);
        await this.selectTab('character');
      }
    } catch (error) {
      this.characterError = error.message;
    } finally {
      this.characterSaving = false;
    }
  },
};

export const charactersComputed = {
  characterExportFormats() {
    return declaredCharacterExportFormats.slice().sort(byDeclaredOrder);
  },
  characterExportOptions() {
    return [
      { value: 'png', label: 'PNG', title: 'Export as PNG' },
      { value: 'json', label: 'JSON', title: 'Export as JSON' },
      ...this.characterExportFormats.map(format => ({
        value: format.id,
        label: format.label,
        title: format.title
      }))
    ];
  },
  characterExportSelectedFormat() {
    const options = this.characterExportOptions;
    return options.some(option => option.value === this.characterExportFormat)
      ? this.characterExportFormat
      : options[0].value;
  },
  characterImportAccept() {
    const values = ['image/png', 'application/json', '.png', '.json'];
    for (const format of characterImportFormats) {
      for (const extension of format.extensions) values.push(extension);
      for (const mime of format.mimeTypes) values.push(mime);
    }
    return [...new Set(values)].join(',');
  },
  characterCountLabel() {
    const suffix = this.characterSource === 'deleted' ? ' deleted' : '';
    const total = this.characterTotal === this.characterAllTotal
      ? `${this.characterAllTotal}${suffix}`
      : `${this.characterTotal} of ${this.characterAllTotal}${suffix}`;
    const noun = this.characterTotal === 1 && this.characterAllTotal === 1 ? 'character' : 'characters';
    return `${total} ${noun}`;
  },
  characterEditDirty() {
    if (!this.characterEditOriginal) return false;
    if (this.avatarPendingFile || this.avatarRemovePending) return true;
    if (this.characterAvatarCropChanged) return true;
    if (this.characterLorebookChanged) return true;
    if (CHARACTER_EDIT_FIELDS.some(field => this.characterFieldChanged(field))) return true;
    return characterEditTabs.some(tab => {
      if (typeof tab.dirty !== 'function') return false;
      try {
        return Boolean(tab.dirty());
      } catch (error) {
        console.error('Character edit tab dirty check failed', error);
        return false;
      }
    });
  },
  characterEditRevertable() {
    if (this.characterEditDirty) return true;
    return characterEditTabs.some(tab => {
      if (typeof tab.revertable !== 'function') return false;
      try {
        return Boolean(tab.revertable());
      } catch (error) {
        console.error('Character edit tab revert check failed', error);
        return false;
      }
    });
  },
  characterAvatarCropChanged() {
    return !sameAvatarCrop(this.characterAvatarCrop, this.characterAvatarCropOriginal);
  },
  avatarEditorChanged() {
    return Boolean(this.avatarPendingFile || this.avatarRemovePending || this.characterAvatarCropChanged);
  },
  characterChanges() {
    if (this.characterEditTab !== 'changes') return [];
    return collectCharacterChanges({
      form: this.characterEditForm,
      original: this.characterEditOriginal,
      lorebook: this.characterLorebook,
      lorebookOriginal: this.characterLorebookOriginal,
      avatarPendingFile: this.avatarPendingFile,
      avatarRemovePending: this.avatarRemovePending,
      avatarCrop: this.characterAvatarCrop,
      avatarCropOriginal: this.characterAvatarCropOriginal
    });
  },
  characterChangeSections() {
    const sections = [];
    for (const group of this.characterChanges) {
      const last = sections[sections.length - 1];
      if (last && last.name === group.section) last.groups.push(group);
      else sections.push({ name: group.section, groups: [group] });
    }
    return sections;
  },
  characterEditFill() {
    if (!this.characterEditTab) return false;
    const tab = this.characterExtensionTabs.find(item => item.id === this.characterEditTab);
    return tab?.fill === true;
  },
  characterLorebookChanged() {
    return lorebookSignature(this.characterLorebook) !== lorebookSignature(this.characterLorebookOriginal);
  },
  lorebookExtensionAvailable() {
    return anchorItems.some(item => item.anchor === 'character.lorebook');
  },
  personaOverrideInfo() {
    const id = this.characterEditForm.persona_override;
    if (!id) return null;
    return this.personas.find(persona => persona.id === id) || { id, name: id, hasAvatar: false, avatarUrl: null, avatarCrop: null };
  },
  contextOverrideInfo() {
    const name = this.characterEditForm.context_override;
    if (!name) return null;
    return this.contexts.find(entry => entry.name === name) || { name };
  },
  effectivePersonaId() {
    const override = this.selectedCharacter?.personaOverride;
    if (override && this.personas.some(persona => persona.id === override)) return override;
    return this.uiSettings.personaId;
  },
  openChatPersonaId() {
    const chat = this.selectedChat;
    const useSnapshot = Boolean(chat && chat.characterId && this.selectedCharacter && chat.characterId !== this.selectedCharacter.id);
    const override = useSnapshot ? chat.characterPersonaOverride : this.selectedCharacter?.personaOverride;
    if (override && this.personas.some(persona => persona.id === override)) return override;
    return this.uiSettings.personaId;
  },
  openChatPersona() {
    const id = this.openChatPersonaId;
    return id ? this.personas.find(persona => persona.id === id) || null : null;
  },
  activePersona() {
    const id = this.effectivePersonaId;
    return id ? this.personas.find(persona => persona.id === id) || null : null;
  },
  activeUserName() {
    return this.openChatPersona?.name || this.user?.name || 'User';
  },
  portraitEntity() {
    if (this.portraitTarget === 'persona' && this.activePersona) return this.activePersona;
    if (this.portraitTarget === 'speaker' && this.portraitSpeaker) return this.portraitSpeaker;
    return this.selectedCharacter;
  },
  portraitEmotionUrl() {
    const entity = this.portraitEntity;
    if (!entity) return null;
    return this.extensionAvatarUrl({
      portrait: true,
      characterId: entity.id,
      chat: this.chatInfo(),
      messages: this.messages,
      excludeIndex: this.isGenerating && Number.isInteger(this.swipeTargetIndex) ? this.swipeTargetIndex : null
    });
  },
  portraitAvatarUrl() {
    const entity = this.portraitEntity;
    if (!entity) return null;
    let streaming = null;
    if (this.isGenerating) {
      const segments = this.streamingSpeakerSegments;
      const segment = segments.length > 0 ? segments[segments.length - 1] : null;
      streaming = this.extensionAvatarUrl({
        portrait: true,
        characterId: entity.id,
        streamingParts: segment?.parts || this.streamingParts,
        streamingSpeakerId: segment?.speaker?.id || null
      });
    }
    return streaming || this.portraitEmotionUrl || entity.avatarUrl || null;
  },
  portraitHasAvatar() {
    return Boolean(this.portraitAvatarUrl);
  },
  portraitVisible() {
    return this.uiSettings.portraitTabs === 'all' || this.activeTab === 'chat';
  },
  characterGreetingList() {
    return (this.characterEditForm?.greetings || []).map(entry => String(entry?.text ?? ''));
  },
  selectedGreetingText: {
    get() {
      const entry = this.characterEditForm?.greetings?.[this.characterGreetingIndex];
      return String(entry?.text ?? '');
    },
    set(value) {
      const entry = this.characterEditForm?.greetings?.[this.characterGreetingIndex];
      if (entry) entry.text = value;
    }
  },
  selectedGreetingImages() {
    const entry = this.characterEditForm?.greetings?.[this.characterGreetingIndex];
    return Array.isArray(entry?.images) ? entry.images : [];
  },
  selectedTrailingGreetingImages() {
    const referenced = referencedAssetUris(this.selectedGreetingText);
    return this.selectedGreetingImages.filter(image => (
      !image?.assetUri || !referenced.has(image.assetUri)
    ));
  },
  greetingPreviewSegments() {
    const name = this.characterEditForm.name || this.selectedCharacter?.name || 'Character';
    const raw = String(this.selectedGreetingText ?? '');
    const characterSpeaker = { id: this.selectedCharacter?.id || '', name };
    const resolveAssetImage = this.markdownAssetImageResolver(
      this.selectedGreetingImages,
      image => this.greetingImageSrc(image),
      {
        disabled: !this.greetingCanEditImages(),
        openControl: false,
        fallbackAssets: this.characterAssets,
        fallbackSource: image => this.greetingImageSrc(image)
      }
    );
    const tools = new Map();
    for (const tool of this.inlineTools) {
      if (tool && tool.inline === true && typeof tool.name === 'string' && tool.name) tools.set(tool.name, tool);
    }
    if (!tools.has('speaker')) tools.set('speaker', speakerToolSchema);
    const { calls } = scanInlineTags(raw, tools, { final: true });
    const parts = [];
    const pushText = (start, end, text) => {
      if (!text) return;
      const last = parts[parts.length - 1];
      if (last?.type === 'text') {
        last.text += text;
        last.end = end;
        return;
      }
      parts.push({ type: 'text', text, start, end });
    };
    let cursor = 0;
    let callIndex = 0;
    for (const call of calls) {
      if (call.start > cursor) pushText(cursor, call.start, raw.slice(cursor, call.start));
      cursor = call.end;
      callIndex += 1;
      const tool = tools.get(call.name);
      if (call.name === 'speaker') {
        parts.push({
          type: 'tool',
          inline: true,
          name: 'speaker',
          arguments: JSON.stringify(call.arguments ?? {}),
          start: call.start,
          end: call.end
        });
        continue;
      }
      if (!tool || tool.hidden === true || (tool.stripFromDisplay === true && !tool.component)) continue;
      const callId = `greeting-${call.name}-${call.start}-${callIndex}`;
      const previewed = previewInlineExecution({
        id: callId,
        name: call.name,
        arguments: call.arguments ?? {}
      }, tool);
      const part = {
        type: 'tool',
        inline: true,
        callId,
        name: call.name,
        arguments: JSON.stringify(call.arguments ?? {}),
        result: previewed.display || previewed.error || '',
        display: previewed.display || '',
        error: previewed.error || '',
        start: call.start,
        end: call.end
      };
      if (previewed.data !== undefined) part.data = previewed.data;
      if (previewed.status) part.status = previewed.status;
      parts.push(part);
    }
    if (cursor < raw.length) pushText(cursor, raw.length, raw.slice(cursor));
    const segments = speakerSegments(parts, characterSpeaker, [], {
      userName: this.activeUserName,
      characterSpeaker
    });
    return segments.map(segment => {
      const speaker = segment.speaker || characterSpeaker;
      const user = speaker.user === true;
      const speakerName = String(speaker.name || name);
      const isCharacter = !user && (speaker.id === characterSpeaker.id || speakerName === name);
      const entity = user ? this.activePersona : (isCharacter ? this.selectedCharacter : null);
      const textParts = segment.parts.filter(part => part?.type === 'text');
      const rawStart = textParts.length > 0
        ? Math.min(...textParts.map(part => Number.isFinite(part.start) ? part.start : 0))
        : raw.length;
      const rawEnd = textParts.length > 0
        ? Math.max(...textParts.map(part => Number.isFinite(part.end) ? part.end : raw.length))
        : raw.length;
      const text = speakerSegmentText(segment);
      const avatarUrl = user
        ? (this.activePersona?.avatarUrl || null)
        : (isCharacter && this.selectedCharacter?.hasAvatar ? this.selectedCharacter.avatarUrl : null);
      const renderedParts = [];
      for (const part of segment.parts) {
        if (part?.type === 'text') {
          const text = substitute(part.text, name, this.activeUserName);
          const html = this.renderMarkdown(text, { resolveAssetImage });
          if (html) renderedParts.push({ type: 'text', text, html });
          continue;
        }
        if (part?.type === 'tool' && part.inline === true && part.name !== 'speaker') {
          renderedParts.push(part);
        }
      }
      if (renderedParts.length === 0) renderedParts.push({ type: 'text', html: '' });
      const html = renderedParts
        .filter(part => part.type === 'text')
        .map(part => part.html)
        .join('');
      return {
        name: speakerName,
        user,
        entity,
        avatarUrl,
        hasAvatar: Boolean(avatarUrl),
        initial: this.initial(speakerName),
        html,
        parts: renderedParts,
        resolveAssetImage,
        text,
        rawText: raw.slice(rawStart, rawEnd),
        rawStart
      };
    });
  },
  creatorNotesHtml() {
    const notes = String(this.characterEditForm.creator_notes ?? '');
    if (!this.uiSettings.renderNotesHtml || !notes.trim()) return '';
    return parseMarkdown(notes, { images: this.uiSettings.allowImages, html: true, styles: true });
  },
  lastCharacterMessageIndex() {
    for (let index = this.messages.length - 1; index >= 0; index -= 1) {
      const message = this.messages[index];
      if (message && messageIsAssistant(message)) return index;
    }
    return -1;
  },
};

export const charactersWatch = {
  characterCard(card) {
    this.syncGroupCharacterCard(card);
  },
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
  characterExportFormat() {
    this.saveCharacterExportFormat();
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
};
