import { reactive } from 'vue';
import { closestMatch } from '@tavern/fuzzy';
import { createStrudelPlayer } from './player.js';

const BASE = '/api/extensions/strudel';
const TOOL_ID = 'strudel-playsound';
const COMPOSE_ID = 'strudel-compose';
const TOTAL_SOUND_LIMIT = 200;
const DEFAULT_VOLUME = 0.8;
const SCRATCH_TEMPLATE = '/// New sound\nnote("c4 e4 g4").s("gm_piano").room(0.4)\n';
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

function titleFromScratch(text) {
  return splitSoundTitle(rawTitleFromScratch(text)).title;
}

const LOOP_SUFFIX = /;\s*(?:music|looping|looing)\s*=\s*1\s*$/i;

function rawTitleFromScratch(text) {
  for (const line of String(text ?? '').replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = line.trim();
    if (trimmed.startsWith('///')) return trimmed.slice(3).trim();
  }
  return '';
}

function splitSoundTitle(value) {
  const raw = String(value ?? '').trim();
  return {
    title: raw.replace(LOOP_SUFFIX, '').trim() || 'Untitled',
    loop: LOOP_SUFFIX.test(raw)
  };
}

function loopFromScratch(text) {
  return splitSoundTitle(rawTitleFromScratch(text)).loop;
}

function parseScratch(text) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  let titleIndex = -1;
  let title = '';
  for (let index = 0; index < lines.length; index += 1) {
    const trimmed = lines[index].trim();
    if (!trimmed.startsWith('///')) continue;
    if (titleIndex !== -1) throw new Error('Only one /// title line is allowed');
    titleIndex = index;
    title = trimmed.slice(3).trim();
  }
  const body = titleIndex === -1
    ? lines
    : [...lines.slice(0, titleIndex), ...lines.slice(titleIndex + 1)];
  return { title: title || 'Untitled', code: body.join('\n').trim() };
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
  const player = createStrudelPlayer(`${BASE}/library`);
  let stored = {};
  let toolDispose = null;
  let loadTimer = 0;
  const slotTokens = { music: 0, effects: 0 };
  const codeBlocks = new Map();
  const enhancedFrames = new WeakSet();
  let codeBlockCounter = 0;
  let codeBlockObserver = null;
  let codeBlockClick = null;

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
  const initialVolume = clampVolume(stored.volume);

  const state = reactive({
    sounds: [],
    excluded,
    loading: true,
    error: '',
    library: { status: 'idle', version: '', files: 0, error: '' },
    slots: { music: null, effects: null },
    playerError: '',
    volume: initialVolume,
    tab: 'builtin',
    selectedId: '',
    selectedSource: '',
    scratch: SCRATCH_TEMPLATE,
    scratchOriginal: SCRATCH_TEMPLATE,
    scratchError: '',
    saving: false
  });

  player.setVolume(initialVolume);

  const userSounds = () => state.sounds.filter(sound => sound.source === 'user');
  const builtInSounds = () => state.sounds.filter(sound => sound.source === 'builtin');
  const availableToModel = sound => !state.excluded.includes(sound.id);
  const soundSlot = sound => (sound?.loop === true ? 'music' : 'effects');
  const isScratchDirty = () => state.scratch !== state.scratchOriginal;
  const scratchSlot = () => (loopFromScratch(state.scratch) ? 'music' : 'effects');
  const isScratchPlaying = () => state.slots[scratchSlot()]?.id === 'scratch';

  function hasScratchCode() {
    try {
      return Boolean(parseScratch(state.scratch).code);
    } catch {
      return false;
    }
  }

  function scratchSourceLabel() {
    if (state.selectedSource === 'builtin') return 'built-in';
    if (state.selectedSource === 'user') return 'yours';
    return '';
  }

  function canSave() {
    if (state.saving || !hasScratchCode()) return false;
    return isScratchDirty() || !state.selectedId || state.selectedSource === 'builtin';
  }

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
    if (availableToModel(sound)) {
      saveExcluded(state.excluded.filter(id => id !== sound.id));
    } else {
      saveExcluded([...state.excluded, sound.id]);
    }
    refreshTool();
  }

  function applyPayload(payload) {
    state.sounds = Array.isArray(payload?.sounds) ? payload.sounds : [];
    if (payload?.library && typeof payload.library === 'object') state.library = payload.library;
    const known = new Set(state.sounds.map(sound => sound.id));
    const kept = state.excluded.filter(id => known.has(id));
    if (kept.length !== state.excluded.length) state.excluded = kept;
    if (state.selectedId && !known.has(state.selectedId)) {
      state.selectedId = '';
      state.selectedSource = '';
    }
    refreshTool();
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
    editIcon.className = 'icon icon-rename';
    editIcon.setAttribute('aria-hidden', 'true');
    editButton.append(editIcon);

    actions.prepend(button, editButton);
    codeBlocks.set(id, { id, code, frame, button, editButton, icon });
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

  function openCodeInEditor(record) {
    const code = record.code.textContent ?? '';
    if (isScratchDirty() && !window.confirm('Discard unsaved changes in the scratchpad?')) return;
    state.selectedId = '';
    state.selectedSource = '';
    state.scratch = code;
    state.scratchOriginal = code;
    state.scratchError = '';
    api.ui.openSettingsPanel(extension.id);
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

  function selectSound(sound) {
    if (state.selectedId === sound.id) return;
    if (isScratchDirty() && !window.confirm('Discard unsaved changes in the scratchpad?')) return;
    state.selectedId = sound.id;
    state.selectedSource = sound.source;
    state.scratch = formatScratch(sound.title, sound.code);
    state.scratchOriginal = state.scratch;
    state.scratchError = '';
  }

  function newScratch() {
    if (isScratchDirty() && !window.confirm('Discard unsaved changes in the scratchpad?')) return;
    state.selectedId = '';
    state.selectedSource = '';
    state.scratch = SCRATCH_TEMPLATE;
    state.scratchOriginal = SCRATCH_TEMPLATE;
    state.scratchError = '';
  }

  function playScratch() {
    state.scratchError = '';
    let parsed;
    try {
      parsed = parseScratch(state.scratch);
    } catch (error) {
      state.scratchError = errorMessage(error);
      return;
    }
    if (!parsed.code) {
      state.scratchError = 'Add some code to play';
      return;
    }
    const title = splitSoundTitle(parsed.title);
    playSound({ id: 'scratch', name: title.title, title: parsed.title, code: parsed.code }, title.loop ? 'music' : 'effects').catch(error => {
      state.scratchError = errorMessage(error);
    });
  }

  function onVolume(event) {
    const next = clampVolume(Number(event.target.value) / 100);
    state.volume = next;
    player.setVolume(next);
  }

  function saveVolume() {
    stored = { ...stored, volume: state.volume };
    api.storage.set(extension.id, stored).catch(error => {
      api.ui.toast.error(`Could not save Strudel volume: ${errorMessage(error)}`, 'Strudel');
    });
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

  async function saveScratch() {
    if (state.saving) return;
    let parsed;
    try {
      parsed = parseScratch(state.scratch);
    } catch (error) {
      state.scratchError = errorMessage(error);
      return;
    }
    if (!parsed.code) {
      state.scratchError = 'Add some code before saving';
      return;
    }
    const entries = userSounds().map(sound => ({
      originalId: sound.id,
      title: sound.title,
      code: sound.code
    }));
    const existing = state.selectedId
      ? entries.find(entry => entry.originalId === state.selectedId)
      : null;
    if (existing) {
      existing.title = parsed.title;
      existing.code = parsed.code;
    } else {
      if (entries.length >= TOTAL_SOUND_LIMIT) {
        state.scratchError = `At most ${TOTAL_SOUND_LIMIT} sounds can be saved`;
        return;
      }
      entries.push({ originalId: '', title: parsed.title, code: parsed.code });
    }
    state.saving = true;
    state.scratchError = '';
    try {
      const nextUser = await saveUserList(entries);
      const saved = existing ? nextUser[entries.indexOf(existing)] : nextUser[nextUser.length - 1];
      if (!saved) return;
      state.selectedId = saved.id;
      state.selectedSource = 'user';
      state.scratch = formatScratch(saved.title, saved.code);
      state.scratchOriginal = state.scratch;
      state.tab = 'user';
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
      if (state.selectedId === sound.id) {
        state.selectedId = '';
        state.selectedSource = '';
        state.scratchOriginal = state.scratch;
      }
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
        title: parsed.title,
        code: parsed.code,
        loop: parsed.loop
      };
    }
    return findSound(data.id) || findByName(data.name) || findByName(parseArguments(part).name);
  }

  const PlaySoundPart = {
    props: ['part'],
    computed: {
      data() {
        return this.part?.data && typeof this.part.data === 'object' ? this.part.data : {};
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
        const partId = this.data.playId || this.data.id;
        return Boolean(partId) && state.slots[this.slot]?.partId === partId;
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
      }
    },
    template: `
      <div class="strudel-play">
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
      </div>
    `
  };

  const composeTool = {
    id: COMPOSE_ID,
    name: 'compose',
    inline: true,
    inlineExample: '<compose>/// Bell\nnote("c5 e5 g5").s("gm_glockenspiel").room(0.6)</compose>',
    group: STRUDEL_GROUP,
    description: [
      'Compose and play a Strudel pattern in one step.',
      'Write the pattern code. Start with a /// title line. Add ; music=1 to that line to loop it in the music slot; otherwise it plays once in the effects slot.',
      'The standard sample maps and GM instruments are available.'
    ].join('\n'),
    summary: 'Compose and play arbitrary Strudel code.',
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
      const id = composePartId(context, parsed.code);
      if (!parsed.code) {
        return {
          content: 'Compose needs some Strudel code.',
          data: { name: parsed.title, title: parsed.title, missing: true, compose: true }
        };
      }
      const slot = parsed.loop ? 'music' : 'effects';
      playSound({ id, name: parsed.title, title: parsed.title, code: parsed.code, loop: parsed.loop }, slot, id).catch(error => {
        api.ui.toast.error(errorMessage(error), 'Strudel');
      });
      return {
        content: slot === 'music' ? `Started looping "${parsed.title}".` : `Started "${parsed.title}".`,
        data: { id, name: parsed.title, title: parsed.title, loop: parsed.loop, slot, compose: true, playId: id }
      };
    },
    preview(args, part) {
      const parsed = parseCompose(typeof args?.code === 'string' ? args.code : '');
      if (!parsed.code) {
        return {
          content: '',
          data: { name: parsed.title, title: parsed.title, missing: true, compose: true }
        };
      }
      const slot = parsed.loop ? 'music' : 'effects';
      const id = composePartId(part, parsed.code);
      return {
        content: slot === 'music' ? `Started looping "${parsed.title}".` : `Started "${parsed.title}".`,
        data: {
          id,
          name: parsed.title,
          title: parsed.title,
          loop: parsed.loop,
          slot,
          compose: true,
          playId: id
        }
      };
    }
  };

  function libraryText() {
    const library = state.library;
    if (library.status === 'ready') {
      return `Strudel ${library.version} is downloaded and served by this server. Samples and GM instruments load from Strudel sources when you first play.`;
    }
    if (library.status === 'building') return `Downloading Strudel ${library.version}...`;
    if (library.status === 'disabled') return 'Strudel library downloads are disabled on this server.';
    if (library.status === 'error') return `The Strudel library could not be downloaded: ${library.error}`;
    return 'The Strudel library will download when the server prepares it.';
  }

  const StrudelSettings = {
    computed: {
      state() {
        return state;
      },
      tabSounds() {
        return state.tab === 'user' ? userSounds() : builtInSounds();
      },
      volumePercent() {
        return Math.round(state.volume * 100);
      },
      scratchTitle() {
        return titleFromScratch(state.scratch);
      },
      scratchLoop() {
        return loopFromScratch(state.scratch);
      },
      saveTitle() {
        return state.selectedSource === 'builtin' ? 'Save as my sound' : 'Save';
      },
      scratchSourceLabel() {
        return scratchSourceLabel();
      },
      scratchDirty() {
        return isScratchDirty();
      },
      scratchHasCode() {
        return hasScratchCode();
      },
      canSave() {
        return canSave();
      },
      scratchPlaying() {
        return isScratchPlaying();
      },
      libraryText() {
        return libraryText();
      }
    },
    methods: {
      setTab(tab) {
        state.tab = tab;
      },
      isSelected(sound) {
        return state.selectedId === sound.id;
      },
      availableToModel(sound) {
        return availableToModel(sound);
      },
      toggleModel(sound) {
        toggleModel(sound);
      },
      selectSound(sound) {
        selectSound(sound);
      },
      newScratch() {
        newScratch();
      },
      saveScratch() {
        saveScratch();
      },
      toggleScratch() {
        if (isScratchPlaying()) stopSlot(scratchSlot());
        else playScratch();
      },
      stopSlot(slot) {
        stopSlot(slot);
      },
      deleteSound(sound) {
        deleteSound(sound);
      },
      onVolume(event) {
        onVolume(event);
      },
      saveVolume() {
        saveVolume();
      }
    },
    template: `
      <div class="strudel-settings">
        <div v-if="state.error" class="ui-card strudel-error-card">{{ state.error }}</div>
        <section class="ui-card strudel-scratch">
          <header class="strudel-scratch-head">
            <div class="strudel-scratch-title">
              <span class="strudel-scratch-name">{{ scratchTitle }}</span>
              <span v-if="scratchLoop" class="strudel-loop" role="img" aria-label="Looping" title="Looping"><span class="strudel-icon strudel-icon-loop" aria-hidden="true"></span></span>
              <span v-if="scratchSourceLabel" class="strudel-tag">{{ scratchSourceLabel }}</span>
              <span v-if="scratchDirty" class="strudel-tag strudel-dirty">unsaved</span>
            </div>
            <div class="strudel-scratch-actions">
              <button
                type="button"
                class="strudel-icon-button"
                :title="scratchPlaying ? 'Stop' : 'Play'"
                :aria-label="scratchPlaying ? 'Stop' : 'Play'"
                :disabled="!scratchPlaying && !scratchHasCode"
                @click="toggleScratch"
              >
                <span class="strudel-icon" :class="scratchPlaying ? 'strudel-icon-stop' : 'strudel-icon-play'" aria-hidden="true"></span>
              </button>
              <button type="button" class="strudel-icon-button" :title="saveTitle" :aria-label="saveTitle" :disabled="!canSave" @click="saveScratch">
                <span class="strudel-icon strudel-icon-save" aria-hidden="true"></span>
              </button>
            </div>
          </header>
          <textarea v-model="state.scratch" class="strudel-scratch-code" rows="10" spellcheck="false" aria-label="Sound scratchpad"></textarea>
          <p v-if="state.scratchError || state.playerError" class="strudel-error">{{ state.scratchError || state.playerError }}</p>
          <div class="strudel-slots">
            <div class="strudel-slot" :class="{ active: state.slots.music }">
              <span class="strudel-slot-label">Music</span>
              <span class="strudel-slot-name">{{ state.slots.music ? state.slots.music.name : 'idle' }}</span>
              <button type="button" class="strudel-icon-button strudel-slot-stop" title="Stop music" aria-label="Stop music" :disabled="!state.slots.music" @click="stopSlot('music')">
                <span class="strudel-icon strudel-icon-stop" aria-hidden="true"></span>
              </button>
            </div>
            <div class="strudel-slot" :class="{ active: state.slots.effects }">
              <span class="strudel-slot-label">Effects</span>
              <span class="strudel-slot-name">{{ state.slots.effects ? state.slots.effects.name : 'idle' }}</span>
              <button type="button" class="strudel-icon-button strudel-slot-stop" title="Stop effects" aria-label="Stop effects" :disabled="!state.slots.effects" @click="stopSlot('effects')">
                <span class="strudel-icon strudel-icon-stop" aria-hidden="true"></span>
              </button>
            </div>
          </div>
        </section>
        <div class="ui-card strudel-volume">
          <div class="strudel-volume-head">
            <span>Volume</span>
            <span class="strudel-volume-value">{{ volumePercent }}%</span>
          </div>
          <input type="range" min="0" max="100" step="1" :value="volumePercent" aria-label="Strudel volume" @input="onVolume" @change="saveVolume">
        </div>
        <section class="ui-card strudel-list">
          <div class="strudel-list-head">
            <div class="edit-tabs strudel-tabs" role="tablist" aria-label="Sound source">
              <button type="button" role="tab" class="selectable edit-tab" :class="{ active: state.tab === 'builtin' }" :aria-selected="state.tab === 'builtin'" @click="setTab('builtin')">Built-in</button>
              <button type="button" role="tab" class="selectable edit-tab" :class="{ active: state.tab === 'user' }" :aria-selected="state.tab === 'user'" @click="setTab('user')">Yours</button>
            </div>
            <button type="button" class="btn btn-secondary btn-sm" @click="newScratch">New</button>
          </div>
          <p v-if="state.loading" class="strudel-note">Loading sounds...</p>
          <div v-else-if="tabSounds.length" class="strudel-rows">
            <div
              v-for="(sound, soundIndex) in tabSounds"
              :key="sound.id"
              class="strudel-row"
              :class="{ selected: isSelected(sound) }"
              role="button"
              tabindex="0"
              @click="selectSound(sound)"
              @keydown.enter.prevent="selectSound(sound)"
              @keydown.space.prevent="selectSound(sound)"
            >
              <label class="strudel-check" title="Allow the model to play this sound">
                <input
                  type="checkbox"
                  :checked="availableToModel(sound)"
                  :aria-labelledby="'strudel-sound-label-' + soundIndex"
                  @click.stop
                  @change="toggleModel(sound)"
                >
              </label>
              <span :id="'strudel-sound-label-' + soundIndex" class="strudel-row-title">{{ sound.name }}</span>
              <span v-if="sound.loop" class="strudel-loop" role="img" aria-label="Looping" title="Looping"><span class="strudel-icon strudel-icon-loop" aria-hidden="true"></span></span>
              <span v-if="!sound.code.trim()" class="strudel-tag">empty</span>
              <span class="strudel-row-fill" aria-hidden="true"></span>
              <button
                v-if="sound.source === 'user'"
                type="button"
                class="strudel-trash"
                :aria-label="'Delete ' + sound.name"
                title="Delete sound"
                @click.stop="deleteSound(sound)"
              >
                <span class="icon icon-delete" aria-hidden="true"></span>
              </button>
            </div>
          </div>
          <p v-else class="strudel-note">{{ state.tab === 'user' ? 'No sounds of your own yet. Edit the scratchpad and press Save.' : 'No built-in sounds.' }}</p>
        </section>
        <p class="strudel-note strudel-library">{{ libraryText }}</p>
      </div>
    `
  };

  const disposers = [
    api.ui.registerSettingsPanel({ extension, component: StrudelSettings, order: 80 }),
    api.tools.register(composeTool),
    api.events.on('messagesChanged', payload => stopMissingPillSounds(payload?.messages)),
    api.events.on('chatOpened', () => stopPillSounds()),
    api.events.on('chatClosed', () => stopPillSounds())
  ];

  await loadSounds();
  startCodeBlockActions();
  void player.prepare().catch(() => {});

  return () => {
    disposeCodeBlockActions();
    if (loadTimer) clearTimeout(loadTimer);
    if (toolDispose) toolDispose();
    stopAll();
    for (const dispose of disposers) dispose();
  };
}
