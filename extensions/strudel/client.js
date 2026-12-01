import { reactive, watch } from 'vue';
import { closestMatch } from '@tavern/fuzzy';
import { createStrudelPlayer } from './player.js';

const BASE = '/api/extensions/strudel';
const TOOL_ID = 'strudel-playsound';
const COMPOSE_ID = 'strudel-compose';
const TOTAL_SOUND_LIMIT = 200;
const DEFAULT_VOLUME = 0.8;
const STRUDEL_GROUP = {
  id: 'strudel',
  name: 'Strudel',
  description: 'Play saved clips and compose Strudel patterns.',
  summary: 'Play clips and compose Strudel code.'
};

function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}

async function requestJson(path, options = {}) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, options);
  } catch (error) {
    throw new Error(`Strudel request failed: ${errorMessage(error)}`);
  }
  const type = response.headers.get('content-type') || '';
  const payload = type.includes('application/json') ? await response.json().catch(() => null) : null;
  if (!response.ok) throw new Error(payload?.error || `${response.status} ${response.statusText}`);
  return payload;
}

function parseArguments(part) {
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

function clampVolume(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_VOLUME;
  return Math.min(1, Math.max(0, number));
}

function formatScratch(title, code) {
  const name = String(title ?? '').trim() || 'Untitled';
  const body = String(code ?? '').trim();
  return body ? `/// ${name}\n${body}\n` : `/// ${name}\n`;
}

function formatSeconds(value) {
  const seconds = Number(value);
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  return `${seconds < 10 ? seconds.toFixed(1) : Math.round(seconds)}s`;
}

const LOOP_SUFFIX = /;\s*(?:music|looping|looing)\s*=\s*1\s*$/i;

function splitSoundTitle(value) {
  const raw = String(value ?? '').trim();
  return {
    title: raw.replace(LOOP_SUFFIX, '').trim() || 'Untitled',
    loop: LOOP_SUFFIX.test(raw)
  };
}

function parseSoundBlocks(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let title = null;
  let body = [];
  const flush = () => {
    const code = body.join('\n').trim();
    if (title === null && !code) {
      body = [];
      return;
    }
    blocks.push({ title: title ?? 'Untitled', code });
    body = [];
  };
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('///')) {
      flush();
      title = trimmed.slice(3).trim() || 'Untitled';
      continue;
    }
    body.push(line);
  }
  flush();
  return blocks;
}

function soundTitleKey(value) {
  return splitSoundTitle(value).title.toLocaleLowerCase();
}

function loopTitle(title, loop) {
  return loop ? `${title}; music=1` : title;
}

export function firstBlockSource(text) {
  const source = String(text ?? '');
  const starts = [];
  let offset = 0;
  for (const line of source.split('\n')) {
    if (line.trim().startsWith('///')) starts.push(offset);
    offset += line.length + 1;
  }
  if (!starts.length) return source;
  if (source.slice(0, starts[0]).trim()) return source.slice(0, starts[0]);
  return starts.length > 1 ? source.slice(0, starts[1]) : source;
}

function parseCompose(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let titleIndex = -1;
  let rawTitle = '';
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed.startsWith('///')) continue;
    titleIndex = index;
    rawTitle = trimmed.slice(3).trim();
    break;
  }
  const body = titleIndex === -1
    ? lines
    : [...lines.slice(0, titleIndex), ...lines.slice(titleIndex + 1)];
  const title = splitSoundTitle(rawTitle);
  return { title: title.title, loop: title.loop, code: body.join('\n').trim() };
}

function composePartId(part, code) {
  let hash = 2166136261;
  const text = String(code ?? '');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `compose:${part?.callId || 'inline'}:${(hash >>> 0).toString(36)}`;
}

export async function setup(api, extension) {
  const player = createStrudelPlayer(`${BASE}/library`, `${BASE}/soundfonts`);
  let stored = {};
  let toolDispose = null;
  let loadTimer = 0;
  const slotTokens = { music: 0, effects: 0 };
  const codeBlocks = new Map();
  const enhancedFrames = new WeakSet();
  let codeBlockCounter = 0;
  let codeBlockObserver = null;
  let codeBlockClick = null;
  let chatMessages = [];

  try {
    stored = await api.storage.get(extension.id);
    if (!stored || typeof stored !== 'object' || Array.isArray(stored)) stored = {};
  } catch (error) {
    console.error('Failed to load Strudel settings', error);
    stored = {};
  }

  const excluded = Array.isArray(stored.excluded)
    ? [...new Set(stored.excluded.filter(id => typeof id === 'string' && id))]
    : [];

  const settingsState = await api.settings.createDraft({
    id: extension.id,
    defaults: { volume: DEFAULT_VOLUME, showEditButton: true, showSoundTab: false },
    normalize: value => ({
      volume: clampVolume(value.volume),
      showEditButton: value.showEditButton !== false,
      showSoundTab: value.showSoundTab === true
    }),
    save: async value => {
      stored = { ...stored, ...value };
      await api.storage.set(extension.id, stored);
    },
    onApply: value => {
      player.setVolume(value.volume);
      syncCodeBlockButtons();
    }
  });
  const settings = settingsState.applied;

  const state = reactive({
    sounds: [],
    excluded,
    loading: true,
    error: '',
    library: { status: 'idle', version: '', files: 0, error: '' },
    slots: { music: null, effects: null },
    playerError: '',
    soundTab: 'shipped',
    scratch: '',
    scratchError: '',
    saving: false,
    chatSounds: []
  });

  player.setVolume(settings.volume);
  const stopVolumeWatch = watch(
    () => settingsState.draft.volume,
    value => player.setVolume(clampVolume(value))
  );

  const userSounds = () => state.sounds.filter(sound => sound.source === 'user');
  const builtInSounds = () => state.sounds.filter(sound => sound.source === 'builtin');
  const availableToModel = sound => sound.suppressed !== true && !state.excluded.includes(sound.id);
  const soundSlot = sound => (sound?.loop === true ? 'music' : 'effects');
  const scratchBlocks = () => parseSoundBlocks(state.scratch);
  const firstScratchBlock = () => scratchBlocks()[0] || null;
  const scratchSlot = () => (splitSoundTitle(firstScratchBlock()?.title).loop ? 'music' : 'effects');
  const isScratchPlaying = () => state.slots[scratchSlot()]?.id === 'scratch';

  function findSound(id) {
    return state.sounds.find(sound => sound.id === id) || null;
  }

  function findByName(name) {
    return state.sounds.find(sound => sound.name === name) || null;
  }

  function normalizeSoundName(value) {
    return String(value ?? '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, '');
  }

  function matchSoundName(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return { sound: null, fuzzy: false };
    const sounds = toolSounds();
    const unavailable = state.sounds.find(sound => sound.name === raw);
    if (unavailable && !sounds.some(sound => sound.id === unavailable.id)) {
      return { sound: null, fuzzy: false };
    }
    const exact = sounds.find(sound => sound.name === raw);
    if (exact) return { sound: exact, fuzzy: false };
    const key = normalizeSoundName(raw);
    if (!key) return { sound: null, fuzzy: false };

    const candidates = sounds
      .map(sound => ({ key: normalizeSoundName(sound.name), value: sound }))
      .filter(candidate => candidate.key);
    const best = closestMatch(key, candidates, {
      maxDistance: length => (length <= 2 ? 0 : length <= 4 ? 1 : length <= 8 ? 2 : 3)
    });
    return { sound: best ? best.value : null, fuzzy: Boolean(best) };
  }

  function toolSounds() {
    return state.sounds.filter(sound => sound.code.trim() && availableToModel(sound));
  }

  function toolDescription() {
    const sounds = toolSounds();
    if (!sounds.length) return 'Play a named clip. No clips are currently available.';
    const effects = sounds.filter(sound => !sound.loop);
    const music = sounds.filter(sound => sound.loop);
    const lines = ['Play one of the named clips. Use only the exact names listed here.'];
    if (effects.length) {
      lines.push('', 'Sound effects (play once in the effects slot):');
      for (const sound of effects) lines.push(`- ${sound.name}`);
    }
    if (music.length) {
      lines.push('', 'Music (loops until stopped or replaced in the music slot):');
      for (const sound of music) lines.push(`- ${sound.name}`);
    }
    return lines.join('\n');
  }

  function refreshTool() {
    if (toolDispose) {
      toolDispose();
      toolDispose = null;
    }
    const sounds = toolSounds();
    if (!sounds.length) return;
    const exampleName = String(sounds[0].name).replace(/[<>]/g, '').trim() || 'Sad trombone';
    toolDispose = api.tools.register({
      id: TOOL_ID,
      name: 'playsound',
      inline: true,
      inlineExample: `<playsound>${exampleName}</playsound>`,
      group: STRUDEL_GROUP,
      description: toolDescription(),
      summary: 'Play a named sound once, or start it as looping music.',
      pendingLabel: 'Starting sound',
      parameters: {
        type: 'object',
        properties: {
          name: {
            type: 'string',
            enum: sounds.map(sound => sound.name),
            description: 'Exact name of the sound to play.'
          }
        },
        required: ['name'],
        additionalProperties: false
      },
      component: PlaySoundPart,
      async execute(args, context) {
        const name = typeof args?.name === 'string' ? args.name.trim() : '';
        const match = matchSoundName(name);
        if (!match.sound) {
          const missing = name || 'Unknown sound';
          return { content: `Sound not found: ${missing}`, data: { name: missing, title: missing, missing: true } };
        }
        const sound = match.sound;
        const slot = soundSlot(sound);
        const playId = `playsound:${context?.callId || 'inline'}:${sound.id}`;
        playSound(sound, slot, playId).catch(error => {
          api.ui.toast.error(errorMessage(error), 'Strudel');
        });
        return {
          content: slot === 'music' ? `Started looping "${sound.name}".` : `Started "${sound.name}".`,
          data: { id: sound.id, name: sound.name, title: sound.title, loop: sound.loop === true, slot, playId }
        };
      },
      preview(args, part) {
        const name = typeof args?.name === 'string' ? args.name.trim() : '';
        const match = matchSoundName(name);
        if (!match.sound) {
          const missing = name || 'Unknown sound';
          return { content: '', data: { name: missing, title: missing, missing: true } };
        }
        const sound = match.sound;
        const slot = soundSlot(sound);
        return {
          content: slot === 'music' ? `Started looping "${sound.name}".` : `Started "${sound.name}".`,
          data: {
            id: sound.id,
            name: sound.name,
            title: sound.title,
            loop: sound.loop === true,
            slot,
            playId: `playsound:${part?.callId || 'inline'}:${sound.id}`
          }
        };
      }
    });
  }

  async function saveExcluded(next) {
    const unique = [...new Set(next)];
    state.excluded = unique;
    stored = { ...stored, excluded: unique };
    try {
      await api.storage.set(extension.id, stored);
    } catch (error) {
      api.ui.toast.error(`Could not save sound visibility: ${errorMessage(error)}`, 'Strudel');
    }
  }

  function toggleModel(sound) {
    if (sound.suppressed) return;
    if (availableToModel(sound)) {
      saveExcluded([...state.excluded, sound.id]);
    } else {
      saveExcluded(state.excluded.filter(id => id !== sound.id));
    }
    refreshTool();
  }

  function applyPayload(payload) {
    state.sounds = Array.isArray(payload?.sounds) ? payload.sounds : [];
    if (payload?.library && typeof payload.library === 'object') state.library = payload.library;
    const known = new Set(state.sounds.map(sound => sound.id));
    const kept = state.excluded.filter(id => known.has(id));
    if (kept.length !== state.excluded.length) state.excluded = kept;
    refreshTool();
    refreshChatSounds();
    scheduleLibraryPoll();
  }

  function scheduleLibraryPoll() {
    if (loadTimer) return;
    if (state.library.status !== 'building') return;
    loadTimer = setTimeout(() => {
      loadTimer = 0;
      loadSounds();
    }, 1200);
  }

  async function loadSounds() {
    try {
      const payload = await requestJson('/sounds');
      state.error = '';
      applyPayload(payload);
    } catch (error) {
      state.error = errorMessage(error);
    } finally {
      state.loading = false;
    }
  }

  async function playSound(sound, requestedSlot, partId = '') {
    const slot = requestedSlot === 'music' || requestedSlot === 'effects' ? requestedSlot : soundSlot(sound);
    const token = ++slotTokens[slot];
    state.playerError = '';
    state.slots[slot] = { id: sound.id, name: sound.name || sound.title || 'Sound', partId };
    syncCodeBlockButtons();
    try {
      await player.play(sound, slot);
    } catch (error) {
      if (token === slotTokens[slot]) {
        state.playerError = errorMessage(error);
        state.slots[slot] = null;
        syncCodeBlockButtons();
      }
      throw error;
    } finally {
      if (slot !== 'music' && token === slotTokens[slot]) {
        state.slots[slot] = null;
        syncCodeBlockButtons();
      }
    }
  }

  function stopSlot(slot) {
    slotTokens[slot] += 1;
    state.slots[slot] = null;
    syncCodeBlockButtons();
    player.stop(slot);
  }

  function stopAll() {
    slotTokens.music += 1;
    slotTokens.effects += 1;
    state.slots.music = null;
    state.slots.effects = null;
    syncCodeBlockButtons();
    player.stop();
  }

  function messagePillIds(messages) {
    const ids = new Set();
    for (const message of Array.isArray(messages) ? messages : []) {
      const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
      for (const part of parts) {
        if (part?.type !== 'tool' || (part.name !== 'playsound' && part.name !== 'compose')) continue;
        const data = part.data && typeof part.data === 'object' ? part.data : null;
        if (!data) continue;
        const id = data.playId || data.id;
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
    return ids;
  }

  function stopMissingPillSounds(messages) {
    const ids = messagePillIds(messages);
    for (const slot of ['music', 'effects']) {
      const active = state.slots[slot];
      if (!active?.partId || active.partId.startsWith('codeblock:')) continue;
      if (ids.has(active.partId)) continue;
      stopSlot(slot);
    }
  }

  function stopPillSounds() {
    for (const slot of ['music', 'effects']) {
      if (state.slots[slot]?.partId) stopSlot(slot);
    }
  }

  function syncCodeBlockButtons() {
    for (const record of codeBlocks.values()) {
      const parsed = parseCompose(record.code.textContent ?? '');
      const slot = parsed.loop ? 'music' : 'effects';
      const playing = state.slots[slot]?.partId === record.id;
      record.icon.className = `strudel-icon ${playing ? 'strudel-icon-stop' : 'strudel-icon-play'}`;
      record.button.title = playing ? 'Stop' : 'Play';
      record.button.setAttribute('aria-label', playing ? 'Stop' : 'Play');
      record.editButton.classList.toggle('strudel-hidden', !settings.showEditButton);
    }
  }

  function enhanceCodeBlock(code) {
    const isStrudel = Array.from(code.classList).some(name => name.toLowerCase() === 'language-strudel');
    if (!isStrudel) return;
    const frame = code.closest('.markdown-code-frame');
    if (!frame || enhancedFrames.has(frame)) return;
    const actions = frame.querySelector('.code-block-actions');
    if (!actions) return;

    enhancedFrames.add(frame);
    const id = `codeblock:${++codeBlockCounter}`;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'message-action code-block-action strudel-code-action';
    button.dataset.strudelCodeAction = 'toggle';
    button.dataset.strudelBlockId = id;
    button.title = 'Play';
    button.setAttribute('aria-label', 'Play');
    const icon = document.createElement('span');
    icon.className = 'strudel-icon strudel-icon-play';
    icon.setAttribute('aria-hidden', 'true');
    button.append(icon);

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = 'message-action code-block-action strudel-code-action';
    editButton.dataset.strudelCodeAction = 'edit';
    editButton.dataset.strudelBlockId = id;
    editButton.title = 'Open in Strudel editor';
    editButton.setAttribute('aria-label', 'Open in Strudel editor');
    const editIcon = document.createElement('span');
    editIcon.className = 'icon icon-strudel-editing';
    editIcon.setAttribute('aria-hidden', 'true');
    editButton.append(editIcon);

    actions.prepend(button, editButton);
    codeBlocks.set(id, { id, code, frame, button, editButton, icon });
    syncCodeBlockButtons();
  }

  function scanCodeBlocks(root) {
    if (!root) return;
    const codes = [];
    if (root.nodeType === 1 && root.matches?.('pre code')) codes.push(root);
    root.querySelectorAll?.('pre code').forEach(code => codes.push(code));
    for (const code of codes) enhanceCodeBlock(code);
  }

  function toggleCodeBlock(record) {
    const parsed = parseCompose(record.code.textContent ?? '');
    const slot = parsed.loop ? 'music' : 'effects';
    if (state.slots[slot]?.partId === record.id) {
      stopSlot(slot);
      return;
    }
    if (!parsed.code) {
      api.ui.toast.error('This code block has no Strudel code.', 'Strudel');
      return;
    }
    playSound({ id: record.id, name: parsed.title, title: parsed.title, code: parsed.code, loop: parsed.loop }, slot, record.id).catch(error => {
      api.ui.toast.error(errorMessage(error), 'Strudel');
    });
  }

  function openEditor(text) {
    state.scratch = String(text ?? '');
    state.scratchError = '';
    api.ui.openTemporaryTab({
      label: 'Sound',
      icon: 'icon-strudel-editing',
      component: SoundEditor
    });
  }

  function openCodeInEditor(record) {
    openEditor(record.code.textContent ?? '');
  }

  function stopDetachedCodeBlocks() {
    for (const [id, record] of codeBlocks) {
      if (record.frame.isConnected) continue;
      const parsed = parseCompose(record.code.textContent ?? '');
      const slot = parsed.loop ? 'music' : 'effects';
      if (state.slots[slot]?.partId === id) stopSlot(slot);
      codeBlocks.delete(id);
    }
  }

  function startCodeBlockActions() {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined' || !document.body) return;
    scanCodeBlocks(document);
    codeBlockObserver = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) scanCodeBlocks(node);
      }
      stopDetachedCodeBlocks();
    });
    codeBlockObserver.observe(document.body, { childList: true, subtree: true });
    codeBlockClick = event => {
      const button = event.target?.closest?.('[data-strudel-code-action]');
      if (!button) return;
      const record = codeBlocks.get(button.dataset.strudelBlockId);
      if (!record) return;
      event.preventDefault();
      event.stopPropagation();
      if (button.dataset.strudelCodeAction === 'edit') openCodeInEditor(record);
      else toggleCodeBlock(record);
    };
    document.addEventListener('click', codeBlockClick, true);
  }

  function disposeCodeBlockActions() {
    if (codeBlockObserver) {
      codeBlockObserver.disconnect();
      codeBlockObserver = null;
    }
    if (codeBlockClick && typeof document !== 'undefined') {
      document.removeEventListener('click', codeBlockClick, true);
      codeBlockClick = null;
    }
    for (const record of codeBlocks.values()) {
      record.button.remove();
      record.editButton.remove();
    }
    codeBlocks.clear();
  }

  function previewSound(sound, partId = '') {
    if (!sound.code.trim()) return;
    playSound(sound, undefined, partId).catch(error => {
      if (state.playerError) return;
      api.ui.toast.error(errorMessage(error), 'Strudel');
    });
  }

  function isRowPlaying(sound) {
    const active = state.slots[soundSlot(sound)];
    if (!active) return false;
    if (sound.source === 'chat') return active.partId === sound.playId;
    return !active.partId && active.id === sound.id;
  }

  function toggleRowSound(sound) {
    const slot = soundSlot(sound);
    if (isRowPlaying(sound)) {
      stopSlot(slot);
      return;
    }
    if (!sound.code.trim()) {
      api.ui.toast.error('This sound has no code yet.', 'Strudel');
      return;
    }
    const partId = sound.source === 'chat' ? sound.playId : '';
    playSound({ id: sound.id || partId, name: sound.name, title: sound.title, code: sound.code, loop: sound.loop === true }, slot, partId).catch(error => {
      api.ui.toast.error(errorMessage(error), 'Strudel');
    });
  }

  function editRowSound(sound) {
    openEditor(sound.editText || formatScratch(sound.title, sound.code));
  }

  function remapExclusions(entries, previousUserSounds, nextUserSounds) {
    const previous = new Map(previousUserSounds.map(sound => [sound.id, sound]));
    const next = new Set(state.excluded);
    entries.forEach((entry, index) => {
      if (!entry.originalId) return;
      const before = previous.get(entry.originalId);
      if (!before || !state.excluded.includes(entry.originalId)) return;
      const after = nextUserSounds[index];
      if (!after) return;
      next.delete(entry.originalId);
      next.add(after.id);
    });
    const known = new Set(state.sounds.map(sound => sound.id));
    const kept = [...next].filter(id => known.has(id));
    if (kept.length !== state.excluded.length || kept.some((id, index) => id !== state.excluded[index])) {
      saveExcluded(kept);
    }
  }

  async function saveUserList(entries) {
    const payload = await requestJson('/sounds', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sounds: entries.map(entry => ({ title: entry.title, code: entry.code })) })
    });
    const previous = userSounds();
    state.sounds = Array.isArray(payload?.sounds) ? payload.sounds : state.sounds;
    if (payload?.library) state.library = payload.library;
    const nextUser = userSounds();
    remapExclusions(entries, previous, nextUser);
    refreshTool();
    return nextUser;
  }

  function toggleScratchPlayback() {
    const block = firstScratchBlock();
    if (!block || !block.code) {
      state.scratchError = 'Add some code to play';
      return '';
    }
    const slot = splitSoundTitle(block.title).loop ? 'music' : 'effects';
    if (state.slots[slot]?.id === 'scratch') {
      stopSlot(slot);
      return '';
    }
    state.scratchError = '';
    const title = splitSoundTitle(block.title);
    playSound({ id: 'scratch', name: title.title, title: block.title, code: firstBlockSource(state.scratch), loop: title.loop }, slot).catch(error => {
      state.scratchError = errorMessage(error);
    });
    return slot;
  }

  async function saveScratch() {
    if (state.saving) return;
    const blocks = scratchBlocks();
    if (!blocks.length) {
      state.scratchError = 'Add some code before saving';
      return;
    }
    const entries = userSounds().map(sound => ({
      originalId: sound.id,
      title: sound.title,
      code: sound.code
    }));
    for (const block of blocks) {
      const title = block.title.trim() || 'Untitled';
      const key = soundTitleKey(title);
      const existing = entries.find(entry => soundTitleKey(entry.title) === key);
      if (existing) {
        existing.title = title;
        existing.code = block.code;
        continue;
      }
      if (entries.length >= TOTAL_SOUND_LIMIT) {
        state.scratchError = `At most ${TOTAL_SOUND_LIMIT} sounds can be saved`;
        return;
      }
      entries.push({ originalId: '', title, code: block.code });
    }
    state.saving = true;
    state.scratchError = '';
    try {
      await saveUserList(entries);
      state.soundTab = 'user';
    } catch (error) {
      state.scratchError = errorMessage(error);
    } finally {
      state.saving = false;
    }
  }

  async function deleteSound(sound) {
    if (sound.source !== 'user' || state.saving) return;
    if (!window.confirm(`Delete "${sound.name}"?`)) return;
    state.saving = true;
    try {
      const entries = userSounds()
        .filter(item => item.id !== sound.id)
        .map(item => ({ originalId: item.id, title: item.title, code: item.code }));
      await saveUserList(entries);
    } catch (error) {
      api.ui.toast.error(errorMessage(error), 'Strudel');
    } finally {
      state.saving = false;
    }
  }

  function resolvePartSound(part) {
    const data = part?.data && typeof part.data === 'object' ? part.data : {};
    if (data.compose === true) {
      const args = parseArguments(part);
      const parsed = parseCompose(typeof args.code === 'string' ? args.code : '');
      if (!parsed.code) return null;
      return {
        id: data.id || composePartId(part, parsed.code),
        name: parsed.title,
        title: loopTitle(parsed.title, parsed.loop),
        code: parsed.code,
        loop: parsed.loop
      };
    }
    return findSound(data.id) || findByName(data.name) || findByName(parseArguments(part).name);
  }

  function collectChatSounds(messages) {
    const result = [];
    const seen = new Set();
    for (const message of Array.isArray(messages) ? messages : []) {
      const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
      for (const part of parts) {
        if (part?.type !== 'tool') continue;
        if (part.name === 'compose') {
          const args = parseArguments(part);
          const parsed = parseCompose(typeof args.code === 'string' ? args.code : '');
          if (!parsed.code) continue;
          const key = `compose:${parsed.title}`;
          if (seen.has(key)) continue;
          seen.add(key);
          const title = loopTitle(parsed.title, parsed.loop);
          result.push({
            key,
            id: part.data?.id || '',
            name: parsed.title,
            title,
            code: parsed.code,
            loop: parsed.loop,
            playId: part.data?.playId || part.data?.id || '',
            source: 'chat',
            editText: formatScratch(title, parsed.code)
          });
          continue;
        }
        if (part.name !== 'playsound') continue;
        const sound = resolvePartSound(part);
        if (!sound) continue;
        const key = `playsound:${sound.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        result.push({
          key,
          id: sound.id,
          name: sound.name,
          title: sound.title,
          code: sound.code,
          loop: sound.loop === true,
          playId: part.data?.playId || part.data?.id || sound.id,
          source: 'chat',
          editText: formatScratch(sound.title, sound.code)
        });
      }
    }
    return result;
  }

  function refreshChatSounds() {
    state.chatSounds = collectChatSounds(chatMessages);
  }

  const PlaySoundPart = {
    props: ['part'],
    computed: {
      data() {
        return this.part?.data && typeof this.part.data === 'object' ? this.part.data : {};
      },
      pending() {
        return this.part?.pending === true;
      },
      pendingLabel() {
        return typeof this.part?.pendingLabel === 'string' && this.part.pendingLabel
          ? this.part.pendingLabel
          : 'Composing';
      },
      title() {
        return this.data.name || this.data.title || parseArguments(this.part).name || 'Sound';
      },
      looping() {
        return this.data.loop === true;
      },
      slot() {
        if (this.data.slot === 'music' || this.data.slot === 'effects') return this.data.slot;
        return this.data.loop === true ? 'music' : 'effects';
      },
      partId() {
        return this.data.playId || this.data.id || '';
      },
      available() {
        if (this.data.compose === true) return true;
        return Boolean(this.data.id && findSound(this.data.id)) || Boolean(findByName(this.data.name));
      },
      missing() {
        return this.data.missing === true || (!this.data.compose && !this.available);
      },
      playing() {
        return Boolean(this.partId) && state.slots[this.slot]?.partId === this.partId;
      },
      showEditButton() {
        return settings.showEditButton;
      },
      editText() {
        if (this.missing) return '';
        const sound = resolvePartSound(this.part);
        return sound ? formatScratch(sound.title, sound.code) : '';
      }
    },
    methods: {
      replay() {
        if (this.missing) return;
        if (this.playing) {
          stopSlot(this.slot);
          return;
        }
        const sound = resolvePartSound(this.part);
        if (!sound) {
          api.ui.toast.error('This sound is no longer available.', 'Strudel');
          return;
        }
        previewSound(sound, this.partId);
      },
      edit() {
        if (!this.editText) return;
        openEditor(this.editText);
      }
    },
    template: `
      <div v-if="pending" class="strudel-play" role="status">
        <span class="strudel-play-pending">{{ pendingLabel }}</span>
      </div>
      <div v-else class="strudel-play">
        <button
          type="button"
          class="strudel-icon-button"
          :disabled="missing"
          :aria-label="missing ? 'Sound not found' : (playing ? 'Stop' : 'Play')"
          :title="missing ? 'Sound not found' : (playing ? 'Stop' : 'Play')"
          @click.stop="replay"
        >
          <span class="strudel-icon" :class="playing ? 'strudel-icon-stop' : 'strudel-icon-play'" aria-hidden="true"></span>
        </button>
        <span class="strudel-play-name">{{ title }}</span>
        <span v-if="looping" class="strudel-loop" role="img" aria-label="Looping" title="Looping"><span class="strudel-icon strudel-icon-loop" aria-hidden="true"></span></span>
        <button
          v-if="showEditButton && editText"
          type="button"
          class="strudel-pill-edit"
          title="Edit sound"
          aria-label="Edit sound"
          @click.stop="edit"
        >
          <span class="icon icon-strudel-editing" aria-hidden="true"></span>
        </button>
      </div>
    `
  };

  const composeTool = {
    id: COMPOSE_ID,
    name: 'compose',
    group: STRUDEL_GROUP,
    description: [
      'Compose and play a Strudel pattern in one step.',
      'Write the pattern code. Start with a /// title line. Add ; music=1 to that line to loop it in the music slot; otherwise it plays once in the effects slot.',
      'The standard sample maps and GM instruments are available.',
      'The code is compiled before anything plays. The result says whether it compiled, how long the pattern lasts, and which sounds it uses. When it does not compile, nothing is played and the error says what to fix.'
    ].join('\n'),
    summary: 'Compose, compile, and play arbitrary Strudel code.',
    pendingLabel: 'Composing sound',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'Strudel pattern code, starting with a /// title line.'
        }
      },
      required: ['code'],
      additionalProperties: false
    },
    component: PlaySoundPart,
    async execute(args, context) {
      const parsed = parseCompose(typeof args?.code === 'string' ? args.code : '');
      if (!parsed.code) {
        const message = 'Compose needs some Strudel code.';
        return {
          content: message,
          error: message,
          data: { name: parsed.title, title: parsed.title, compose: true }
        };
      }
      const slot = parsed.loop ? 'music' : 'effects';
      let info;
      try {
        info = await player.check(parsed.code, slot);
      } catch (error) {
        const message = errorMessage(error);
        return {
          content: `"${parsed.title}" failed validation. Nothing was played.\n${message}\nFix the code and call compose again.`,
          error: message,
          data: { name: parsed.title, title: parsed.title, loop: parsed.loop, slot, compose: true, compileError: message }
        };
      }
      const id = composePartId(context, parsed.code);
      playSound({ id, name: parsed.title, title: parsed.title, code: parsed.code, loop: parsed.loop }, slot, id).catch(error => {
        api.ui.toast.error(errorMessage(error), 'Strudel');
      });
      const length = formatSeconds(info.seconds);
      const timing = length ? slot === 'music' ? ` (about ${length} per loop)` : ` (about ${length})` : '';
      const sounds = info.sounds.length ? ` Sounds used: ${info.sounds.join(', ')}.` : '';
      const silent = info.events > 0 ? '' : ' The pattern produced no audible events.';
      return {
        content: `Compiled "${parsed.title}" and started it ${slot === 'music' ? 'looping' : 'once'}${timing}.${sounds}${silent}`,
        data: {
          id,
          name: parsed.title,
          title: parsed.title,
          loop: parsed.loop,
          slot,
          compose: true,
          playId: id,
          seconds: info.seconds,
          sounds: info.sounds
        }
      };
    }
  };

  const SoundPanel = {
    computed: {
      state() {
        return state;
      },
      loading() {
        return state.loading;
      },
      listSounds() {
        if (state.soundTab === 'user') return userSounds();
        if (state.soundTab === 'chat') return state.chatSounds;
        if (state.soundTab === 'character') return [];
        return builtInSounds();
      },
      emptyMessage() {
        if (state.soundTab === 'user') return 'No sounds of your own yet. Use the editor to create one.';
        if (state.soundTab === 'chat') return 'No sounds have been played in this chat.';
        if (state.soundTab === 'character') return 'Sounds from character cards are not supported yet.';
        return 'No shipped sounds.';
      }
    },
    methods: {
      setTab(tab) {
        state.soundTab = tab;
      },
      isRowPlaying(sound) {
        return isRowPlaying(sound);
      },
      toggleRowSound(sound) {
        toggleRowSound(sound);
      },
      editRowSound(sound) {
        editRowSound(sound);
      },
      availableToModel(sound) {
        return availableToModel(sound);
      },
      toggleModel(sound) {
        toggleModel(sound);
      },
      deleteSound(sound) {
        deleteSound(sound);
      },
      stopSlot(slot) {
        stopSlot(slot);
      }
    },
    template: `
      <div class="strudel-sound-panel">
        <div class="panel-body strudel-sound-body">
          <div class="strudel-playing">
            <div class="strudel-slot" :class="{ active: state.slots.music }">
              <span class="strudel-slot-label" title="Music" aria-label="Music"><span class="strudel-icon strudel-icon-music" aria-hidden="true"></span></span>
              <span class="strudel-slot-name">{{ state.slots.music ? state.slots.music.name : 'idle' }}</span>
              <button type="button" class="strudel-icon-button strudel-slot-stop" title="Stop music" aria-label="Stop music" :disabled="!state.slots.music" @click="stopSlot('music')">
                <span class="strudel-icon strudel-icon-stop" aria-hidden="true"></span>
              </button>
            </div>
            <div class="strudel-slot" :class="{ active: state.slots.effects }">
              <span class="strudel-slot-label" title="Effects" aria-label="Effects"><span class="strudel-icon strudel-icon-effects" aria-hidden="true"></span></span>
              <span class="strudel-slot-name">{{ state.slots.effects ? state.slots.effects.name : 'idle' }}</span>
              <button type="button" class="strudel-icon-button strudel-slot-stop" title="Stop effects" aria-label="Stop effects" :disabled="!state.slots.effects" @click="stopSlot('effects')">
                <span class="strudel-icon strudel-icon-stop" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <div v-if="state.error" class="ui-card strudel-error-card">{{ state.error }}</div>
          <div class="edit-tabs strudel-sound-tabs" role="tablist" aria-label="Sound source">
            <button type="button" role="tab" class="selectable edit-tab" :class="{ active: state.soundTab === 'shipped' }" :aria-selected="state.soundTab === 'shipped'" title="Shipped sounds" @click="setTab('shipped')">
              <span class="icon icon-strudel-shipped" aria-hidden="true"></span>
              Shipped
            </button>
            <button type="button" role="tab" class="selectable edit-tab" :class="{ active: state.soundTab === 'user' }" :aria-selected="state.soundTab === 'user'" title="Your sounds" @click="setTab('user')">
              <span class="icon icon-strudel-user" aria-hidden="true"></span>
              Yours
            </button>
            <button type="button" role="tab" class="selectable edit-tab" :class="{ active: state.soundTab === 'character' }" :aria-selected="state.soundTab === 'character'" title="Sounds from the character card" @click="setTab('character')">
              <span class="icon icon-strudel-character" aria-hidden="true"></span>
              Card
            </button>
            <button type="button" role="tab" class="selectable edit-tab" :class="{ active: state.soundTab === 'chat' }" :aria-selected="state.soundTab === 'chat'" title="Sounds found in this chat" @click="setTab('chat')">
              <span class="icon icon-strudel-chat" aria-hidden="true"></span>
              Chat
            </button>
          </div>
          <p v-if="loading" class="strudel-note">Loading sounds...</p>
          <div v-else-if="listSounds.length" class="strudel-rows">
            <div
              v-for="sound in listSounds"
              :key="sound.key || sound.id"
              class="strudel-row"
              :title="sound.suppressed ? 'Replaced by your sound with the same name. Only yours can be available to the model.' : null"
            >
              <button
                type="button"
                class="strudel-row-action strudel-row-play"
                :class="{ 'is-active': isRowPlaying(sound) }"
                :title="isRowPlaying(sound) ? 'Stop' : 'Play'"
                :aria-label="isRowPlaying(sound) ? 'Stop' : 'Play'"
                :disabled="!sound.code.trim()"
                @click.stop="toggleRowSound(sound)"
              >
                <span class="strudel-icon" :class="isRowPlaying(sound) ? 'strudel-icon-stop' : 'strudel-icon-play'" aria-hidden="true"></span>
              </button>
              <span class="strudel-row-title" :class="{ 'is-suppressed': sound.suppressed }">{{ sound.name }}</span>
              <span v-if="sound.loop" class="strudel-loop" role="img" aria-label="Looping" title="Looping"><span class="strudel-icon strudel-icon-loop" aria-hidden="true"></span></span>
              <span v-if="!sound.code.trim()" class="strudel-tag">empty</span>
              <span class="strudel-row-fill" aria-hidden="true"></span>
              <button
                v-if="sound.source !== 'character'"
                type="button"
                class="strudel-row-action"
                title="Edit sound"
                aria-label="Edit sound"
                @click.stop="editRowSound(sound)"
              >
                <span class="icon icon-strudel-editing" aria-hidden="true"></span>
              </button>
              <button
                v-if="sound.source === 'user'"
                type="button"
                class="strudel-row-action strudel-row-delete"
                :aria-label="'Delete ' + sound.name"
                title="Delete sound"
                @click.stop="deleteSound(sound)"
              >
                <span class="icon icon-delete" aria-hidden="true"></span>
              </button>
              <button
                v-if="sound.source === 'builtin' || sound.source === 'user'"
                type="button"
                class="strudel-row-action strudel-model-toggle"
                :class="{ 'is-on': availableToModel(sound) }"
                :aria-pressed="availableToModel(sound)"
                :disabled="sound.suppressed"
                :title="sound.suppressed ? 'Replaced by your sound with the same name' : (availableToModel(sound) ? 'Available to the model' : 'Hidden from the model')"
                :aria-label="sound.suppressed ? 'Replaced by your sound with the same name' : (availableToModel(sound) ? 'Available to the model' : 'Hidden from the model')"
                @click.stop="toggleModel(sound)"
              >
                <span class="icon icon-strudel-llm" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <p v-else class="strudel-note">{{ emptyMessage }}</p>
        </div>
      </div>
    `
  };

  const SoundEditor = {
    data() {
      return {
        highlights: [],
        highlightSlot: '',
        highlightFrame: 0,
        highlightTick: 0,
        highlightSignature: '',
        overlayHidden: true
      };
    },
    created() {
      this.resizeObserver = null;
    },
    computed: {
      state() {
        return state;
      },
      scratchPlaying() {
        return isScratchPlaying();
      },
      canPlay() {
        return Boolean(firstScratchBlock()?.code);
      },
      canSave() {
        return !state.saving && state.scratch.trim().length > 0;
      },
      segments() {
        const text = state.scratch;
        if (!text || !this.highlights.length) return [{ text, active: false }];
        const segments = [];
        let cursor = 0;
        for (const range of this.highlights) {
          if (range.start > cursor) segments.push({ text: text.slice(cursor, range.start), active: false });
          const start = Math.max(cursor, range.start);
          if (range.end > start) segments.push({ text: text.slice(start, range.end), active: true });
          cursor = Math.max(cursor, range.end);
        }
        if (cursor < text.length) segments.push({ text: text.slice(cursor), active: false });
        return segments;
      }
    },
    mounted() {
      this.$nextTick(() => {
        this.measureOverlay();
        if (typeof ResizeObserver !== 'undefined' && this.$refs.code) {
          this.resizeObserver = new ResizeObserver(() => this.measureOverlay());
          this.resizeObserver.observe(this.$refs.code);
        }
        window.addEventListener('resize', this.measureOverlay);
      });
    },
    beforeUnmount() {
      this.stopHighlighting();
      if (this.resizeObserver) {
        this.resizeObserver.disconnect();
        this.resizeObserver = null;
      }
      window.removeEventListener('resize', this.measureOverlay);
    },
    methods: {
      toggleScratch() {
        const slot = toggleScratchPlayback();
        if (slot) this.startHighlighting(slot);
        else this.stopHighlighting();
      },
      saveScratch() {
        saveScratch();
      },
      onEditorInput() {
        this.stopHighlighting();
        this.$nextTick(() => this.measureOverlay());
      },
      measureOverlay() {
        const code = this.$refs.code;
        const overlay = this.$refs.overlay;
        if (!code || !overlay) return;
        const width = code.clientWidth;
        const height = code.clientHeight;
        if (!width || !height) return;
        if (overlay.style.width !== `${width}px`) overlay.style.width = `${width}px`;
        if (overlay.style.height !== `${height}px`) overlay.style.height = `${height}px`;
        this.syncScroll();
      },
      syncScroll() {
        const code = this.$refs.code;
        const mirror = this.$refs.overlayMirror;
        if (!code || !mirror) return;
        mirror.style.transform = `translate(${-code.scrollLeft}px, ${-code.scrollTop}px)`;
      },
      startHighlighting(slot) {
        this.stopHighlighting();
        this.highlightSlot = slot;
        this.highlightTick = 0;
        this.highlightFrame = requestAnimationFrame(this.tickHighlight);
      },
      stopHighlighting() {
        if (this.highlightFrame) cancelAnimationFrame(this.highlightFrame);
        this.highlightFrame = 0;
        this.highlightSlot = '';
        this.highlightTick = 0;
        this.highlightSignature = '';
        this.highlights = [];
      },
      tickHighlight(time) {
        this.highlightFrame = requestAnimationFrame(this.tickHighlight);
        if (time - this.highlightTick < 33) return;
        this.highlightTick = time;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (!this.highlightSlot) {
          this.stopHighlighting();
          return;
        }
        if (state.slots[this.highlightSlot]?.id !== 'scratch') {
          this.stopHighlighting();
          return;
        }
        if (!this.$el || this.$el.offsetParent === null) {
          this.overlayHidden = true;
          return;
        }
        if (this.overlayHidden) {
          this.overlayHidden = false;
          this.$nextTick(() => this.measureOverlay());
        }
        const text = state.scratch;
        const ranges = player.activeLocations(this.highlightSlot)
          .map(range => ({ start: Math.max(0, range.start), end: Math.min(text.length, range.end) }))
          .filter(range => range.end > range.start);
        const signature = ranges.map(range => `${range.start}:${range.end}`).join(',');
        if (signature === this.highlightSignature) return;
        this.highlightSignature = signature;
        this.highlights = ranges;
      }
    },
    template: `
      <div class="strudel-editor">
        <div class="strudel-editor-field">
          <textarea ref="code" v-model="state.scratch" class="strudel-editor-code" spellcheck="false" aria-label="Sound editor" @scroll="syncScroll" @input="onEditorInput"></textarea>
          <div ref="overlay" class="strudel-editor-overlay" aria-hidden="true">
            <div ref="overlayMirror">
              <span v-for="(segment, index) in segments" :key="index" :class="{ 'strudel-editor-highlight': segment.active }">{{ segment.text }}</span>
            </div>
          </div>
        </div>
        <div class="strudel-editor-actions">
          <button type="button" class="strudel-icon-button" :title="scratchPlaying ? 'Stop' : 'Play'" :aria-label="scratchPlaying ? 'Stop' : 'Play'" :disabled="!scratchPlaying && !canPlay" @click="toggleScratch">
            <span class="strudel-icon" :class="scratchPlaying ? 'strudel-icon-stop' : 'strudel-icon-play'" aria-hidden="true"></span>
          </button>
          <button type="button" class="strudel-icon-button" title="Save" aria-label="Save" :disabled="!canSave" @click="saveScratch">
            <span class="icon icon-strudel-save" aria-hidden="true"></span>
          </button>
        </div>
        <p v-if="state.scratchError || state.playerError" class="strudel-error">{{ state.scratchError || state.playerError }}</p>
      </div>
    `
  };

  const StrudelSettings = {
    computed: {
      volumeValue() {
        return Math.round(settingsState.draft.volume * 100);
      },
      volumeChanged() {
        return settingsState.changed('volume');
      },
      showEditButton() {
        return settingsState.draft.showEditButton;
      },
      editChanged() {
        return settingsState.changed('showEditButton');
      },
      showSoundTab() {
        return settingsState.draft.showSoundTab;
      },
      soundTabChanged() {
        return settingsState.changed('showSoundTab');
      }
    },
    methods: {
      setVolume(value) {
        const percent = Number(value);
        if (!Number.isFinite(percent)) return;
        settingsState.draft.volume = clampVolume(percent / 100);
      },
      toggleEditButton(event) {
        settingsState.draft.showEditButton = event.target.checked;
      },
      toggleSoundTab(event) {
        settingsState.draft.showSoundTab = event.target.checked;
      }
    },
    template: `
      <div class="settings-options">
        <label class="ui-card settings-field" :class="{ 'changed-field': volumeChanged }">
          <span class="settings-field-head"><span>Volume</span></span>
          <slider-input :model-value="volumeValue" :min="0" :max="100" :step="1" input-label="Strudel volume" @update:model-value="setVolume"></slider-input>
          <small>Controls every Strudel sound played in chat.</small>
        </label>
        <label class="option-card settings-option" :class="{ 'changed-field': editChanged }">
          <input type="checkbox" :checked="showEditButton" aria-label="Show edit button" @change="toggleEditButton">
          <span class="settings-option-text">
            <span class="settings-option-title">Show edit button</span>
            <span class="settings-option-description">Shows edit actions on in-chat sound pills and Strudel code blocks.</span>
          </span>
        </label>
        <label class="option-card settings-option" :class="{ 'changed-field': soundTabChanged }">
          <input type="checkbox" :checked="showSoundTab" aria-label="Show SOUND tab" @change="toggleSoundTab">
          <span class="settings-option-text">
            <span class="settings-option-title">Show SOUND tab</span>
            <span class="settings-option-description">Adds the SOUND panel to the right sidebar.</span>
          </span>
        </label>
      </div>
    `
  };

  const disposers = [
    api.ui.registerSettingsPanel({ extension, component: StrudelSettings, order: 80 }),
    api.ui.registerRightSidebarTab({
      id: 'strudel.sounds',
      label: 'SOUND',
      icon: 'icon-strudel-tab',
      component: SoundPanel,
      order: 20,
      when: () => settings.showSoundTab
    }),
    api.tools.register(composeTool),
    api.events.on('messagesChanged', payload => {
      chatMessages = payload?.messages || api.messages.get() || [];
      refreshChatSounds();
      stopMissingPillSounds(chatMessages);
    }),
    api.events.on('chatOpened', payload => {
      chatMessages = payload?.messages || api.messages.get() || [];
      refreshChatSounds();
      stopPillSounds();
    }),
    api.events.on('chatClosed', () => {
      chatMessages = [];
      refreshChatSounds();
      stopPillSounds();
    }),
    settingsState.dispose
  ];

  await loadSounds();
  try {
    chatMessages = api.messages.get() || [];
  } catch {
    chatMessages = [];
  }
  refreshChatSounds();
  startCodeBlockActions();
  void player.prepare().catch(() => {});

  return () => {
    disposeCodeBlockActions();
    if (loadTimer) clearTimeout(loadTimer);
    if (toolDispose) toolDispose();
    stopVolumeWatch();
    stopAll();
    for (const dispose of disposers) dispose();
  };
}
