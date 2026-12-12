import {
  EMPTY_CONTINUATION_PROMPT,
  DEFAULT_GROUP_CHARACTER_MESSAGE,
  DEFAULT_MACRO_DEFINITIONS_MESSAGE,
  DEFAULT_MACRO_MESSAGE,
  GROUP_FIELD_ID,
  INLINE_DEFINITIONS_FIELD_ID,
  MACRO_BLOCK_ID,
  buildPersonaText,
  contextDepthStates,
  fieldCategory,
  fieldValue,
  normalizeContextDocument,
  personaFieldForCharacterField,
  substitute
} from './context.js';
import { MacroRun } from './macros.js';
import { normalizeMergeSettings } from './merge-settings.js';
import { activateLorebook } from './lorebook.js';
import { authorNoteFromCard, authorNoteText, normalizeAuthorNote } from './author-note.js';
import { DEFAULT_MAX_CONTEXT_DEPTH } from './ui-settings-schema.js';
import { generateInlineToolDefinitions, parseInlineToolCalls } from './inline-tools.js';
import { messageCharacterSpeaker, resolveSpeaker, resolveTaggedSpeaker, speakerSegmentText, speakerSegments, speakerToolSchema, splitTextOnSpeaker } from './group-chat.js';

export { EMPTY_CONTINUATION_PROMPT } from './context.js';

const MERGE_ROLES = new Set(['system', 'user', 'assistant']);
const CHARACTER_FIELD_IDS = new Set(['character.description', 'character.personality', 'character.scenario']);
const EXAMPLE_FIELD_ID = 'character.mes_example';
const AUTHOR_NOTE_FIELD_ID = 'character.post_history_instructions';
const LOREBOOK_FIELD_POSITIONS = {
  'lorebook.before_char': 'before_char',
  'lorebook.after_char': 'after_char'
};

function messageImageUrls(message, imageUrls) {
  if (!(imageUrls instanceof Map)) return [];
  const images = Array.isArray(message?.extra?.images) ? message.extra.images : [];
  const urls = [];
  for (const image of images) {
    if (!image || image.modelVisible !== true) continue;
    const url = imageUrls.get(image.id);
    if (typeof url === 'string' && url) urls.push(url);
  }
  return urls;
}

function imageParts(urls) {
  return urls.map(url => ({ type: 'image_url', image_url: { url } }));
}

function promptContent(message, text, imageUrls) {
  const urls = messageImageUrls(message, imageUrls);
  if (urls.length === 0) return text;
  const parts = [];
  if (text) parts.push({ type: 'text', text });
  parts.push(...imageParts(urls));
  return parts;
}

function imageMessage(message, imageUrls) {
  const urls = messageImageUrls(message, imageUrls);
  if (urls.length === 0) return null;
  return { role: 'user', content: imageParts(urls) };
}

function normalizeMaxContextDepth(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return DEFAULT_MAX_CONTEXT_DEPTH;
  return Math.min(10, Math.max(1, Math.round(number)));
}

function groupContext(options) {
  const group = options?.group;
  if (!group || !Array.isArray(group.participants) || group.participants.length < 2) return null;
  return group;
}

function groupMacroNames(options) {
  const group = groupContext(options);
  if (!group) return [];
  return group.participants.map(participant => participant.name || participant.id).filter(Boolean);
}

function substituteAs(text, name, userName, run) {
  if (!run) return substitute(text, name, userName);
  const previous = run.characterName;
  run.characterName = name;
  try {
    return run.resolve(text);
  } finally {
    run.characterName = previous;
  }
}

function groupPreambleText(group, userName, run) {
  const names = group.participants.map(participant => participant.name || participant.id);
  const primary = group.participants.find(participant => participant.id === group.primaryId) || group.participants[0];
  const primaryName = primary?.name || primary?.id || 'Character';
  const template = group.preamble === undefined
    ? `This is a group chat with multiple characters: {{group}}. Only one character speaks at a time. Whenever the speaker changes, write <speaker>Character Name</speaker> immediately before that character's speech. You do not need to repeat the tag when the same character continues speaking. Use only the character names listed here. Do not write dialogue or actions for {{user}}.`
    : String(group.preamble?.text ?? '');
  const filled = template.replaceAll('{{group}}', names.join(', '));
  return substituteAs(filled, primaryName, userName, run);
}

function enabledCharacterFields(layout) {
  const enabled = new Set();
  for (const block of layout.blocks) {
    if (block.kind !== 'field' || block.enabled === false) continue;
    if (String(block.field).startsWith('character.')) enabled.add(block.field);
  }
  return enabled;
}

function characterDefinitionText(card, participant, userName, run, enabled = null) {
  const name = card?.name || participant.name || participant.id;
  const include = field => !enabled || enabled.has(field);
  const fields = [];
  const push = (label, value) => {
    const raw = substituteAs(String(value ?? ''), name, userName, run).trim();
    if (!raw) return;
    fields.push(`${label}${raw}`);
  };
  if (card?.system_prompt && include('character.system_prompt')) push('System prompt: ', card.system_prompt);
  if (include('character.description')) push('Description: ', card?.description);
  if (include('character.personality')) push('Personality: ', card?.personality);
  if (include('character.scenario')) push('Scenario: ', card?.scenario);
  if (card?.mes_example && include('character.mes_example')) push('Example messages:\n', card.mes_example);
  if (fields.length === 0) return `Character: ${name}\nNo further details are available.`;
  return `Character: ${name}\n${fields.join('\n')}`;
}

function groupCharacterMessage(options) {
  const value = options?.group?.characterMessage;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_GROUP_CHARACTER_MESSAGE;
  return {
    before: typeof value.before === 'string' ? value.before : DEFAULT_GROUP_CHARACTER_MESSAGE.before,
    after: typeof value.after === 'string' ? value.after : DEFAULT_GROUP_CHARACTER_MESSAGE.after,
    role: MERGE_ROLES.has(value.role) ? value.role : DEFAULT_GROUP_CHARACTER_MESSAGE.role
  };
}

function groupCharacterEntries(options, userName, run, enabled = null) {
  const group = groupContext(options);
  if (!group) return [];
  const wrapper = groupCharacterMessage(options);
  return group.participants.map(participant => {
    const card = group.cards?.[participant.id] || null;
    const name = card?.name || participant.name || participant.id;
    const before = substituteAs(wrapper.before, name, userName, run);
    const after = substituteAs(wrapper.after, name, userName, run);
    return {
      role: wrapper.role,
      text: `${before}${characterDefinitionText(card, participant, userName, run, enabled)}${after}`
    };
  });
}

function pushGroupField(rendered, segments, options, userName, run, block = null, enabled = null) {
  const group = groupContext(options);
  if (!group) return;
  const blockRole = MERGE_ROLES.has(block?.role) ? block.role : 'user';
  const before = substituteAs(block?.before ?? '', group.participants[0]?.name || 'Character', userName, run);
  const after = substituteAs(block?.after ?? '', group.participants[0]?.name || 'Character', userName, run);
  const groupMergeable = role => role === 'system';
  if (before.trim()) {
    rendered.push({ message: { role: blockRole, content: before }, mergeable: groupMergeable(blockRole), roleFixed: true });
    segments.push({ category: 'group', text: before });
  }
  const preamble = groupPreambleText(group, userName, run);
  const preambleRole = MERGE_ROLES.has(group.preamble?.role) ? group.preamble.role : 'system';
  if (preamble.trim()) {
    rendered.push({ message: { role: preambleRole, content: preamble }, mergeable: groupMergeable(preambleRole), roleFixed: true });
    segments.push({ category: 'group', text: preamble });
  }
  for (const entry of groupCharacterEntries(options, userName, run, enabled)) {
    rendered.push({ message: { role: entry.role, content: entry.text }, mergeable: groupMergeable(entry.role), roleFixed: true });
    segments.push({ category: 'group', text: entry.text });
  }
  if (after.trim()) {
    rendered.push({ message: { role: blockRole, content: after }, mergeable: groupMergeable(blockRole), roleFixed: true });
    segments.push({ category: 'group', text: after });
  }
}

function messageSpeakerEntry(options, index, message) {
  const group = groupContext(options);
  return (message ? group?.entryFor?.(message) : null) || group?.chain?.[index] || null;
}

function messageSpeakerName(options, index, fallback, message) {
  const entry = messageSpeakerEntry(options, index, message);
  return entry?.first?.name || entry?.start?.name || fallback;
}

function substituteMessageChunk(text, currentName, options, userName, run) {
  const group = groupContext(options);
  const source = String(text ?? '');
  if (!group) return { text: substituteAs(source, currentName, userName, run), currentName };
  let result = '';
  let cursor = 0;
  let name = currentName;
  for (const call of parseInlineToolCalls(source, new Map([['speaker', speakerToolSchema]]))) {
    result += substituteAs(source.slice(cursor, call.start), name, userName, run);
    result += source.slice(call.start, call.end);
    const resolved = resolveSpeaker(call.arguments?.name, group.participants);
    if (resolved?.name) name = resolved.name;
    cursor = call.end;
  }
  result += substituteAs(source.slice(cursor), name, userName, run);
  return { text: result, currentName: name };
}

function initialMessageSpeaker(options, index, speakerName, message) {
  const entry = messageSpeakerEntry(options, index, message);
  return entry?.first || entry?.start || { id: '', name: speakerName };
}

function speakerObject(value, fallback) {
  if (value && typeof value === 'object') return value;
  return { id: '', name: String(value || fallback) };
}

function roleMessageEntries(message, initialSpeaker, userName, options, run) {
  const group = groupContext(options);
  const participants = group?.participants || [];
  const characterSpeaker = speakerObject(initialSpeaker, '');
  const messageCharacter = messageCharacterSpeaker(message, participants, characterSpeaker);
  const segments = speakerSegments(
    splitTextOnSpeaker(message.mes),
    characterSpeaker,
    participants,
    { userSpeaker: options.userSpeaker, userName, characterSpeaker: messageCharacter }
  );
  const reasoning = typeof message.extra?.reasoning === 'string' ? message.extra.reasoning.trim() : '';
  const entries = [];
  let lastCharacter = characterSpeaker.name || '';
  let reasoningAttached = false;
  for (const segment of segments) {
    const text = speakerSegmentText(segment).trim();
    if (!text) continue;
    const user = segment.speaker?.user === true;
    if (!user && segment.speaker?.name) lastCharacter = segment.speaker.name;
    const speakerName = segment.speaker?.name || lastCharacter || '';
    const content = substituteAs(text, lastCharacter || speakerName, userName, run);
    if (!content.trim()) continue;
    const mapped = { role: user ? 'user' : 'assistant', content };
    if (options.includeNames === true) mapped.name = user ? userName : speakerName;
    const reasoningText = !user && !reasoningAttached && reasoning
      ? substituteAs(reasoning, speakerName, userName, run)
      : '';
    if (reasoningText) {
      mapped.reasoning_content = reasoningText;
      reasoningAttached = true;
    }
    entries.push({
      message: mapped,
      reasoning: reasoningText,
      category: user ? 'user' : 'character'
    });
  }
  return entries;
}

function preparedAuthorNote(note, name, userName, maxDepth, run) {
  const normalized = normalizeAuthorNote(note);
  const text = authorNoteText(normalized);
  if (!text) return null;
  return {
    role: normalized.role,
    depth: Math.min(normalized.depth, maxDepth),
    text: substitute(text, name, userName, run)
  };
}

function preparedAuthorNotes(sourceNotes, extraNotes, name, userName, maxDepth, run) {
  const notes = [
    ...(Array.isArray(sourceNotes) ? sourceNotes : []),
    ...(Array.isArray(extraNotes) ? extraNotes : [])
  ];
  const result = [];
  for (const note of notes) {
    const prepared = preparedAuthorNote(note, name, userName, maxDepth, run);
    if (prepared) result.push(prepared);
  }
  return result;
}

function authorNoteIndex(groups, depth) {
  if (groups.length === 0) return null;
  if (depth <= 0) return groups[groups.length - 1].end + 1;
  const target = groups.length - depth;
  return target < 0 ? groups[0].start : groups[target].start;
}

function orderedAuthorNotes(groups, notes, end) {
  return notes.map((note, order) => {
    const index = authorNoteIndex(groups, note.depth);
    return { note, index: index === null ? end : index, order };
  }).sort((left, right) => left.index - right.index || left.order - right.order);
}

function insertAuthorNotesMessages(history, groups, notes) {
  if (!Array.isArray(notes) || notes.length === 0) return;
  let offset = 0;
  for (const item of orderedAuthorNotes(groups, notes, history.length)) {
    history.splice(item.index + offset, 0, { role: item.note.role, content: item.note.text });
    offset += 1;
  }
}

function insertDepthBlockItems(rendered, entries) {
  if (!Array.isArray(entries) || entries.length === 0) return;
  const groups = conversationGroups(rendered);
  const items = entries.map((entry, order) => ({
    entry,
    index: groups.length === 0 ? rendered.length : authorNoteIndex(groups, entry.depth),
    order
  }));
  items.sort((left, right) => left.index - right.index || left.order - right.order);
  let offset = 0;
  for (const item of items) {
    if (item.entry.items.length === 0) continue;
    rendered.splice(item.index + offset, 0, ...item.entry.items);
    offset += item.entry.items.length;
  }
}

function conversationGroups(rendered) {
  const groups = [];
  const byKey = new Map();
  rendered.forEach((item, index) => {
    if (item.conversationKey === undefined) return;
    const existing = byKey.get(item.conversationKey);
    if (existing) {
      existing.end = index;
      return;
    }
    const group = { key: item.conversationKey, start: index, end: index };
    byKey.set(item.conversationKey, group);
    groups.push(group);
  });
  groups.sort((left, right) => left.start - right.start);
  return groups;
}

function insertAuthorNotesRendered(rendered, notes) {
  if (!Array.isArray(notes) || notes.length === 0) return;
  const groups = conversationGroups(rendered);
  let offset = 0;
  for (const item of orderedAuthorNotes(groups, notes, rendered.length)) {
    rendered.splice(item.index + offset, 0, {
      message: { role: item.note.role, content: item.note.text },
      mergeable: false,
      roleFixed: true
    });
    offset += 1;
  }
}

export function buildPrompt(character, userName, messages, persona, options = {}) {
  return buildPromptWithSegments(character, userName, messages, persona, options).messages;
}

export function buildPromptWithSegments(character, userName, messages, persona, options = {}) {
  const run = options.run instanceof MacroRun
    ? options.run
    : new MacroRun({
      characterName: character?.name || 'Character',
      userName,
      groupNames: groupMacroNames(options),
      chatSeed: options.chatSeed
    });
  return options.layout
    ? buildLayoutPrompt(character, userName, messages, persona, options, run)
    : buildLegacyPrompt(character, userName, messages, persona, options, run);
}

function buildLegacyPrompt(character, userName, messages, persona, options, run) {
  const name = character?.name || 'Character';
  const maxDepth = normalizeMaxContextDepth(options.maxContextDepth);

  const group = groupContext(options);
  const systemParts = [];
  const leading = [];
  if (group) {
    const preamble = groupPreambleText(group, userName, run);
    const preambleRole = MERGE_ROLES.has(group.preamble?.role) ? group.preamble.role : 'system';
    if (preamble.trim()) {
      if (preambleRole === 'system') systemParts.push({ category: 'group', text: preamble });
      else leading.push({ role: preambleRole, content: preamble, category: 'group' });
    }
    for (const entry of groupCharacterEntries(options, userName, run)) {
      leading.push({ role: entry.role, content: entry.text, category: 'group' });
    }
  } else {
    if (character?.system_prompt) {
      systemParts.push({ category: 'card', text: substitute(character.system_prompt, name, userName, run) });
    } else {
      systemParts.push({ category: 'system', text: `You are ${name}. Stay in character.` });
    }
    if (character?.description) {
      systemParts.push({ category: 'card', text: substitute(character.description, name, userName, run) });
    }
    if (character?.personality) {
      systemParts.push({ category: 'card', text: `Personality: ${substitute(character.personality, name, userName, run)}` });
    }
    if (character?.scenario) {
      systemParts.push({ category: 'card', text: `Scenario: ${substitute(character.scenario, name, userName, run)}` });
    }
  }
  const personaPart = buildPersonaText(persona, name, userName, run);
  if (personaPart) systemParts.push({ category: 'persona', text: personaPart });

  const postHistoryParts = [];
  if (character?.post_history_instructions) {
    postHistoryParts.push({ category: 'card', text: substitute(character.post_history_instructions, name, userName, run) });
  }
  if (persona) {
    const selected = Array.isArray(persona.personaFields) ? persona.personaFields : ['description'];
    const personaPostHistory = String(persona.post_history_instructions ?? '').trim();
    if (selected.includes('post_history_instructions') && personaPostHistory) {
      postHistoryParts.push({ category: 'persona', text: substitute(personaPostHistory, name, userName, run) });
    }
  }

  const history = [];
  const conversation = [];
  const segments = [...systemParts, ...leading].map(part => ({ ...part }));
  const list = Array.isArray(messages) ? messages : [];
  for (let index = 0; index < list.length; index += 1) {
    const message = list[index];
    if (message?.is_system) continue;
    if (typeof message?.mes !== 'string') continue;
    const start = history.length;
    const speakerName = messageSpeakerName(options, index, name, message);
    const parts = Array.isArray(message.extra?.parts) ? message.extra.parts : [];
    if (!message.is_user && parts.length > 0) {
      expandPartsMessage(message, parts, name, userName, history, segments, options.imageUrls, run, options, speakerName);
      if (history.length > start) conversation.push({ start, end: history.length - 1 });
      continue;
    }
    if (!message.is_user) {
      const initialSpeaker = initialMessageSpeaker(options, index, speakerName, message);
      const entries = roleMessageEntries(message, initialSpeaker, userName, options, run);
      for (const entry of entries) {
        if (entry.reasoning) segments.push({ category: 'reasoning', text: entry.reasoning });
        segments.push({ category: entry.category, text: entry.message.content });
        history.push(entry.message);
      }
      const images = imageMessage(message, options.imageUrls);
      if (images) history.push(images);
    } else {
      const content = substituteMessageChunk(message.mes, name, options, userName, run).text;
      const mapped = {
        role: 'user',
        content: promptContent(message, content, options.imageUrls)
      };
      if (options.includeNames === true) mapped.name = userName;
      segments.push({ category: 'user', text: content });
      history.push(mapped);
    }
    if (history.length > start) conversation.push({ start, end: history.length - 1 });
  }

  const authorNotes = preparedAuthorNotes(
    options.suppressCharacterAuthorNote === true ? [] : [authorNoteFromCard(character)],
    options.authorNotes,
    name,
    userName,
    maxDepth,
    run
  );
  insertAuthorNotesMessages(history, conversation, authorNotes);
  for (const note of authorNotes) segments.push({ category: 'author-note', text: note.text });

  const prompt = [];
  const systemText = systemParts.map(part => part.text).join('\n\n');
  if (systemText) prompt.push({ role: 'system', content: systemText });
  for (const part of leading) prompt.push({ role: part.role, content: part.content });
  prompt.push(...history);

  for (const part of postHistoryParts) {
    prompt.push({ role: 'system', content: part.text });
    segments.push(part);
  }

  if (options.continuation) {
    prompt.push({ role: 'user', content: EMPTY_CONTINUATION_PROMPT });
    segments.push({ category: 'continuation', text: EMPTY_CONTINUATION_PROMPT });
  }

  insertMessagesBeforeLast(prompt, segments, options.appendBeforeContinuation);
  appendMessages(prompt, segments, options.append);

  return { messages: prompt, segments };
}

function lorebookGroups(lorebook, lorebookMessage, maxDepth) {
  const before = String(lorebookMessage?.before ?? '');
  const after = String(lorebookMessage?.after ?? '');
  const defaultRole = ['system', 'user', 'assistant'].includes(lorebookMessage?.role) ? lorebookMessage.role : 'system';
  const groups = new Map();
  for (const entry of lorebook?.entries || []) {
    const position = entry.position || 'before_char';
    const isDepth = position.startsWith('depth:');
    const depth = isDepth ? Math.min(maxDepth, Math.max(0, Math.round(Number(entry.depth) || 0))) : null;
    const role = isDepth ? entry.role : defaultRole;
    const stable = !isDepth && entry.constant === true;
    const key = isDepth ? `${position}:${depth}` : `${position}:${stable ? 'stable' : 'dynamic'}`;
    if (!groups.has(key)) groups.set(key, { key, position, depth, role, stable, entries: [] });
    groups.get(key).entries.push(entry);
  }
  const result = [];
  for (const group of groups.values()) {
    const raw = `${before}${group.entries.map(entry => entry.content).join('\n')}${after}`;
    if (!raw.trim()) continue;
    result.push({ ...group, raw });
  }
  return result;
}

function lorebookAnchors(blocks) {
  let characterStart = -1;
  let characterEnd = -1;
  let example = -1;
  let authorNote = -1;
  blocks.forEach((block, index) => {
    if (block.enabled === false || block.kind !== 'field') return;
    if (CHARACTER_FIELD_IDS.has(block.field)) {
      if (characterStart === -1) characterStart = index;
      characterEnd = index + 1;
    }
    if (block.field === EXAMPLE_FIELD_ID && example === -1) example = index;
    if (block.field === AUTHOR_NOTE_FIELD_ID && authorNote === -1) authorNote = index;
  });
  return { characterStart, characterEnd, example, authorNote };
}

function pushLorebookGroup(rendered, segments, group, run) {
  const text = run.resolve(group.raw);
  if (!text.trim()) return;
  rendered.push({ message: { role: group.role, content: text }, mergeable: false, lorebook: true });
  segments.push({ category: 'lorebook', text });
}

function explicitLorebookPositions(blocks) {
  const positions = new Set();
  for (const block of blocks) {
    const position = LOREBOOK_FIELD_POSITIONS[block.field];
    if (position) positions.add(position);
  }
  return positions;
}

function lorebookGroup(groups, position, stable) {
  return groups.find(group => group.position === position && group.depth === null && group.stable === stable) || null;
}

function insertLorebookPosition(rendered, segments, groups, placed, position, deferred, run) {
  for (const stable of [true, false]) {
    const group = lorebookGroup(groups, position, stable);
    if (!group || placed.has(group.key)) continue;
    placed.add(group.key);
    if (!stable && deferred) {
      deferred.push(group);
      continue;
    }
    pushLorebookGroup(rendered, segments, group, run);
  }
}

function insertDepthLorebook(rendered, segments, groups, placed, run) {
  const chatGroups = conversationGroups(rendered);
  const items = [];
  groups.forEach((group, order) => {
    if (group.depth === null) return;
    const index = authorNoteIndex(chatGroups, Math.max(0, Number(group.depth) || 0));
    items.push({ group, index: index === null ? rendered.length : index, order });
  });
  items.sort((left, right) => left.index - right.index || left.order - right.order);
  let offset = 0;
  for (const item of items) {
    const text = run.resolve(item.group.raw);
    if (!text.trim()) continue;
    rendered.splice(item.index + offset, 0, {
      message: { role: item.group.role, content: text },
      mergeable: false,
      lorebook: true
    });
    segments.push({ category: 'lorebook', text });
    placed.add(item.group.key);
    offset += 1;
  }
}

function buildLayoutPrompt(character, userName, messages, persona, options, run) {
  const layout = normalizeContextDocument(options.layout);
  const merge = normalizeMergeSettings(options.merge);
  const name = character?.name || 'Character';
  const list = Array.isArray(messages) ? messages : [];
  const inputIndex = Number.isInteger(options.inputIndex) && options.inputIndex >= 0 && options.inputIndex < list.length
    ? options.inputIndex
    : -1;
  const rendered = [];
  const segments = [];
  const maxDepth = normalizeMaxContextDepth(options.maxContextDepth);
  const allowDisruptive = options.allowDisruptiveContext === true;
  const lorebook = activateLorebook(options.lorebookEnabled === false ? null : character?.lorebook, list);
  const groups = lorebookGroups(lorebook, layout.lorebookMessage, maxDepth);
  const placed = new Set();
  const anchors = lorebookAnchors(layout.blocks);
  const explicitLorebook = explicitLorebookPositions(layout.blocks);
  const chatIndex = layout.blocks.findIndex(block => block.kind === 'chat');
  const groupInfo = groupContext(options);
  const enabledCharacterFieldSet = enabledCharacterFields(layout);
  const hasGroupFieldBlock = layout.blocks.some(block => (
    block.kind === 'field' && block.field === GROUP_FIELD_ID
  ));
  let groupDefsPlaced = false;
  const deferred = [];
  const defer = preHistory => (!allowDisruptive && preHistory ? deferred : null);
  const inlineDefinitions = Array.isArray(options.inlineDefinitions) ? options.inlineDefinitions : [];
  const inlineTools = Array.isArray(options.inlineTools) ? options.inlineTools : [];
  const functionTools = options.functionTools === true;
  const hasDefinitionsField = layout.blocks.some(block => block.kind === 'field' && block.field === INLINE_DEFINITIONS_FIELD_ID);
  const hasMacrosBlock = layout.blocks.some(block => block.kind === MACRO_BLOCK_ID);
  let definitionsPlaced = false;
  const depthStates = contextDepthStates(layout.blocks);
  const depthItems = [];
  let pendingDepth = null;
  const stageDepthItems = () => {
    if (!pendingDepth) return;
    const items = rendered.splice(pendingDepth.start);
    for (const item of items) item.roleFixed = true;
    if (items.length > 0) depthItems.push({ items, depth: pendingDepth.depth });
    pendingDepth = null;
  };

  const pushInlineDefinitions = () => {
    if (definitionsPlaced) return;
    definitionsPlaced = true;
    for (const definition of inlineDefinitions) {
      const text = run.resolve(typeof definition?.text === 'string' ? definition.text : '');
      if (!text.trim()) continue;
      const role = MERGE_ROLES.has(definition?.role) ? definition.role : 'system';
      pushRendered(rendered, { role, content: text }, true);
      segments.push({ category: 'extension', text });
    }
    if (!hasMacrosBlock) {
      const text = run.resolve(generateInlineToolDefinitions(inlineTools, { functionTools }));
      if (text.trim()) {
        pushRendered(rendered, { role: 'system', content: text }, true);
        segments.push({ category: 'extension', text });
      }
    }
  };

  if (!hasDefinitionsField) pushInlineDefinitions();

  for (let index = 0; index < layout.blocks.length; index += 1) {
    const block = layout.blocks[index];
    stageDepthItems();
    if (block.enabled === false || block.kind === 'comment') continue;
    const preHistory = index < chatIndex;
    const depthState = depthStates.get(block);
    pendingDepth = depthState?.enabled ? { start: rendered.length, depth: depthState.depth } : null;

    if (block.kind === 'field' && block.field === INLINE_DEFINITIONS_FIELD_ID) {
      pushInlineDefinitions();
      continue;
    }

    if (block.kind === MACRO_BLOCK_ID) {
      const text = generateInlineToolDefinitions(inlineTools, {
        functionTools,
        macroDefinitions: {
          before: typeof block.before === 'string' ? block.before : DEFAULT_MACRO_DEFINITIONS_MESSAGE.before,
          after: typeof block.after === 'string' ? block.after : DEFAULT_MACRO_DEFINITIONS_MESSAGE.after
        },
        macroMessage: {
          before: typeof block.itemBefore === 'string' ? block.itemBefore : DEFAULT_MACRO_MESSAGE.before,
          after: typeof block.itemAfter === 'string' ? block.itemAfter : DEFAULT_MACRO_MESSAGE.after
        }
      });
      const content = substitute(text, name, userName, run);
      if (content.trim()) {
        const role = MERGE_ROLES.has(block.role) ? block.role : 'system';
        pushRendered(rendered, { role, content }, true);
        segments.push({ category: 'extension', text: content });
      }
      continue;
    }

    if (!explicitLorebook.has('before_char') && index === anchors.characterStart) {
      insertLorebookPosition(rendered, segments, groups, placed, 'before_char', defer(preHistory), run);
    }
    if (index === anchors.authorNote) {
      insertLorebookPosition(rendered, segments, groups, placed, '2', defer(preHistory), run);
    }
    if (index === anchors.example) {
      insertLorebookPosition(rendered, segments, groups, placed, '5', defer(preHistory), run);
    }

    if (block.kind === 'chat') {
      if (groupInfo && !hasGroupFieldBlock && !groupDefsPlaced) {
        pushGroupField(rendered, segments, options, userName, run, null, enabledCharacterFieldSet);
        groupDefsPlaced = true;
      }
      if (anchors.characterStart === -1 && !explicitLorebook.has('before_char')) {
        insertLorebookPosition(rendered, segments, groups, placed, 'before_char', defer(true), run);
      }
      if (anchors.characterEnd === -1 && !explicitLorebook.has('after_char')) {
        insertLorebookPosition(rendered, segments, groups, placed, 'after_char', defer(true), run);
      }
      if (anchors.authorNote === -1) {
        insertLorebookPosition(rendered, segments, groups, placed, '2', defer(true), run);
        insertLorebookPosition(rendered, segments, groups, placed, '3', defer(true), run);
      }
      if (anchors.example === -1) {
        insertLorebookPosition(rendered, segments, groups, placed, '5', defer(true), run);
        insertLorebookPosition(rendered, segments, groups, placed, '6', defer(true), run);
      }
      appendHistory(list, inputIndex, name, userName, rendered, segments, options.imageUrls, run, options);
      for (const group of deferred) pushLorebookGroup(rendered, segments, group, run);
      deferred.length = 0;
      insertLorebookPosition(rendered, segments, groups, placed, '7', null, run);
    } else if (block.kind === 'input') {
      appendInput(list, inputIndex, name, userName, rendered, segments, options.imageUrls, run, options);
    } else if (block.kind === 'field' && block.field === GROUP_FIELD_ID) {
      if (groupInfo) {
        pushGroupField(rendered, segments, options, userName, run, block, enabledCharacterFieldSet);
        groupDefsPlaced = true;
      }
    } else if (block.kind === 'field') {
      const lorebookPosition = LOREBOOK_FIELD_POSITIONS[block.field];
      if (lorebookPosition) {
        for (const stable of [true, false]) {
          const group = lorebookGroup(groups, lorebookPosition, stable);
          if (!group || placed.has(group.key)) continue;
          placed.add(group.key);
          if (!stable && !allowDisruptive && preHistory) {
            deferred.push(group);
            continue;
          }
          const content = `${run.resolve(block.before)}${run.resolve(group.raw)}${run.resolve(block.after)}`;
          if (!content.trim()) continue;
          rendered.push({ message: { role: block.role, content }, mergeable: true, lorebook: true });
          segments.push({ category: 'lorebook', text: content });
        }
        continue;
      }
      if (!(groupInfo && String(block.field).startsWith('character.') && block.field !== 'character.post_history_instructions')) {
        const raw = block.field === 'persona'
          ? renderPersonaContent(layout, character, userName, persona, run)
          : fieldValue(block.field, character, userName, persona, run);
        if (!raw || !raw.trim()) continue;
        const content = substitute(`${block.before}${raw}${block.after}`, name, userName, run);
        if (!content.trim()) continue;
        pushRendered(rendered, { role: block.role, content }, true);
        segments.push({ category: fieldCategory(block.field), text: content });
      }
    } else {
      const content = substitute(block.text, name, userName, run);
      const reasoning = block.kind === 'text' && block.role === 'assistant'
        ? substitute(String(block.reasoning ?? ''), name, userName, run)
        : '';
      if (!content.trim() && !reasoning.trim()) continue;
      const message = { role: block.role, content };
      if (reasoning.trim()) message.reasoning_content = reasoning;
      pushRendered(rendered, message, true);
      if (reasoning.trim()) segments.push({ category: 'reasoning', text: reasoning });
      if (content.trim()) segments.push({ category: roleCategory(block.role), text: content });
    }

    if (!explicitLorebook.has('after_char') && index === anchors.characterEnd - 1) {
      insertLorebookPosition(rendered, segments, groups, placed, 'after_char', defer(preHistory), run);
    }
    if (index === anchors.authorNote) {
      insertLorebookPosition(rendered, segments, groups, placed, '3', defer(preHistory), run);
    }
    if (index === anchors.example) {
      insertLorebookPosition(rendered, segments, groups, placed, '6', defer(preHistory), run);
    }
  }

  stageDepthItems();
  insertDepthBlockItems(rendered, depthItems);

  for (const group of deferred) pushLorebookGroup(rendered, segments, group, run);

  insertDepthLorebook(rendered, segments, groups, placed, run);

  for (const group of groups) {
    if (placed.has(group.key)) continue;
    if (group.depth === null && explicitLorebook.has(group.position)) continue;
    placed.add(group.key);
    pushLorebookGroup(rendered, segments, group, run);
  }

  const authorNotes = preparedAuthorNotes(
    options.suppressCharacterAuthorNote === true ? [] : [authorNoteFromCard(character)],
    options.authorNotes,
    name,
    userName,
    maxDepth,
    run
  );
  insertAuthorNotesRendered(rendered, authorNotes);
  for (const note of authorNotes) segments.push({ category: 'author-note', text: note.text });

  insertMessagesToRenderedBeforeLast(rendered, segments, options.appendBeforeContinuation);
  appendMessagesToRendered(rendered, segments, options.append);

  return {
    messages: finalizeRenderedMessages(rendered, layout, merge),
    segments,
    lorebook
  };
}

function finalizeRenderedMessages(rendered, layout, merge) {
  const ordered = merge.system === 'top' ? hoistSystemItems(rendered) : rendered;
  const wrapped = merge.system === 'user' ? wrapLooseSystemItems(ordered, layout.systemMessage) : ordered;
  const merged = merge.adjacent === 'merge' ? mergeAdjacent(wrapped) : wrapped;
  return merged.map(item => item.message);
}

function hoistSystemItems(items) {
  const hoisted = [];
  const rest = [];
  for (const item of items) {
    const message = item.message;
    const movable = message?.role === 'system' && item.roleFixed !== true && typeof message.content === 'string';
    if (movable) hoisted.push(item);
    else rest.push(item);
  }
  return hoisted.length > 0 ? [...hoisted, ...rest] : items;
}

function wrapLooseSystemItems(items, systemMessage) {
  const before = String(systemMessage?.before ?? '');
  const after = String(systemMessage?.after ?? '');
  let seenNonSystem = false;
  return items.map(item => {
    const message = item.message;
    if (message?.role !== 'system') {
      seenNonSystem = true;
      return item;
    }
    if (!seenNonSystem) return item;
    if (typeof message.content !== 'string') return item;
    if (item.lorebook === true || item.roleFixed === true) return item;
    return {
      ...item,
      message: {
        ...message,
        role: 'user',
        content: `${before}${message.content}${after}`
      }
    };
  });
}

function renderPersonaContent(layout, character, userName, persona, run) {
  if (!persona) return '';
  const name = character?.name || 'Character';
  const parts = [];
  for (const block of layout.blocks) {
    if (block.enabled === false || block.kind !== 'field') continue;
    const personaField = personaFieldForCharacterField(block.field);
    if (!personaField) continue;
    const raw = fieldValue(personaField, character, userName, persona, run);
    if (!raw || !raw.trim()) continue;
    const content = substitute(`${block.before}${raw}${block.after}`, name, userName, run);
    if (!content.trim()) continue;
    parts.push(content);
  }
  return parts.join('\n\n');
}

function insertMessagesBeforeLast(prompt, segments, append) {
  const insertAt = prompt.length > 0 ? prompt.length - 1 : 0;
  let offset = 0;
  for (const item of append || []) {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (!text.trim()) continue;
    const role = MERGE_ROLES.has(item.role) ? item.role : 'user';
    prompt.splice(insertAt + offset, 0, { role, content: text, mergeable: false });
    segments.push({ category: item.category || 'extension', text });
    offset += 1;
  }
}

function appendMessages(prompt, segments, append) {
  for (const item of append || []) {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (!text.trim()) continue;
    const role = MERGE_ROLES.has(item.role) ? item.role : 'user';
    prompt.push({ role, content: text });
    segments.push({ category: item.category || 'extension', text });
  }
}

function insertMessagesToRenderedBeforeLast(rendered, segments, append) {
  const insertAt = rendered.length > 0 ? rendered.length - 1 : 0;
  let offset = 0;
  for (const item of append || []) {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (!text.trim()) continue;
    const role = MERGE_ROLES.has(item.role) ? item.role : 'user';
    rendered.splice(insertAt + offset, 0, {
      message: { role, content: text, mergeable: false },
      mergeable: false
    });
    segments.push({ category: item.category || 'extension', text });
    offset += 1;
  }
}

function appendMessagesToRendered(rendered, segments, append) {
  for (const item of append || []) {
    const text = typeof item?.text === 'string' ? item.text : '';
    if (!text.trim()) continue;
    const role = MERGE_ROLES.has(item.role) ? item.role : 'user';
    pushRendered(rendered, { role, content: text }, true);
    segments.push({ category: item.category || 'extension', text });
  }
}

function appendHistory(messages, inputIndex, name, userName, rendered, segments, imageUrls, run, options = {}) {
  for (let index = 0; index < messages.length; index += 1) {
    if (index === inputIndex) continue;
    const message = messages[index];
    if (message?.is_system) continue;
    if (typeof message?.mes !== 'string') continue;

    const speakerName = messageSpeakerName(options, index, name, message);
    const parts = Array.isArray(message.extra?.parts) ? message.extra.parts : [];
    if (!message.is_user && parts.length > 0) {
      const expanded = [];
      expandPartsMessage(message, parts, name, userName, expanded, segments, imageUrls, run, options, speakerName);
      for (const entry of expanded) pushRendered(rendered, entry, false, index);
      continue;
    }

    if (!message.is_user) {
      const initialSpeaker = initialMessageSpeaker(options, index, speakerName, message);
      const entries = roleMessageEntries(message, initialSpeaker, userName, options, run);
      for (const entry of entries) {
        if (entry.reasoning) segments.push({ category: 'reasoning', text: entry.reasoning });
        segments.push({ category: entry.category, text: entry.message.content });
        pushRendered(rendered, entry.message, !entry.message.reasoning_content, index);
      }
      const images = imageMessage(message, imageUrls);
      if (images) pushRendered(rendered, images, false, index);
    } else {
      const content = substituteMessageChunk(message.mes, name, options, userName, run).text;
      const mapped = { role: 'user', content: promptContent(message, content, imageUrls) };
      if (options.includeNames === true) mapped.name = userName;
      segments.push({ category: 'user', text: content });
      pushRendered(rendered, mapped, true, index);
    }
  }
}

function appendInput(messages, inputIndex, name, userName, rendered, segments, imageUrls, run, options = {}) {
  if (inputIndex < 0) return;
  const message = messages[inputIndex];
  if (!message || message.is_user !== true || message.is_system) return;
  if (typeof message.mes !== 'string') return;
  const content = substitute(message.mes, name, userName, run);
  if (!content.trim() && messageImageUrls(message, imageUrls).length === 0) return;
  const mapped = { role: 'user', content: promptContent(message, content, imageUrls) };
  if (options.includeNames === true) mapped.name = userName;
  pushRendered(rendered, mapped, true, inputIndex);
  segments.push({ category: 'user', text: content });
}

function pushRendered(rendered, message, mergeable, conversationKey = null) {
  const item = { message, mergeable };
  if (conversationKey !== null) item.conversationKey = conversationKey;
  rendered.push(item);
}

function roleCategory(role) {
  if (role === 'user') return 'user';
  if (role === 'assistant') return 'character';
  return 'system';
}

function mergeAdjacent(items) {
  const output = [];
  for (const item of items) {
    const last = output[output.length - 1];
    if (last && canMerge(last, item)) {
      output[output.length - 1] = {
        message: {
          ...last.message,
          content: `${last.message.content}\n\n${item.message.content}`
        },
        mergeable: true,
        lorebook: last.lorebook === true && item.lorebook === true
      };
    } else {
      output.push(item);
    }
  }
  return output;
}

function canMerge(left, right) {
  if (!left.mergeable || !right.mergeable) return false;
  if (left.message.role !== right.message.role) return false;
  if (!MERGE_ROLES.has(left.message.role)) return false;
  if (typeof left.message.content !== 'string' || typeof right.message.content !== 'string') return false;
  if (left.message.reasoning_content || right.message.reasoning_content) return false;
  return true;
}

function toolResultText(part) {
  if (typeof part?.result === 'string' && part.result.trim()) return part.result;
  if (typeof part?.display === 'string' && part.display.trim()) return part.display;
  if (typeof part?.error === 'string' && part.error.trim()) return `Error: ${part.error}`;
  return '';
}

function expandPartsMessage(message, parts, name, userName, history, segments, imageUrls, run, options = {}, initialSpeaker = name) {
  const participants = groupContext(options)?.participants || [];
  let currentSpeaker = speakerObject(initialSpeaker, name);
  const messageCharacter = messageCharacterSpeaker(message, participants, currentSpeaker);
  let lastCharacter = messageCharacter && messageCharacter.user !== true
    ? messageCharacter
    : (currentSpeaker.user === true ? { id: '', name } : currentSpeaker);
  let role = 'assistant';
  let text = '';
  let reasoning = '';
  let reasoningSegments = [];
  let imagesPending = messageImageUrls(message, imageUrls).length > 0;

  const flush = (toolCalls = null) => {
    if (!text && !reasoning && !toolCalls) return;
    const messageRole = toolCalls ? 'assistant' : role;
    if (messageRole === 'user' && !text) return;
    const mapped = { role: messageRole, content: text || (toolCalls ? null : '') };
    if (options.includeNames === true) {
      mapped.name = messageRole === 'user' ? userName : (lastCharacter?.name || currentSpeaker.name);
    }
    if (reasoning && messageRole === 'assistant') mapped.reasoning_content = reasoning;
    if (toolCalls) {
      mapped.tool_calls = toolCalls;
      for (const segment of reasoningSegments) segment.sent = true;
    }
    history.push(mapped);
    text = '';
    if (messageRole === 'assistant') {
      reasoning = '';
      reasoningSegments = [];
    }
  };

  const switchSpeaker = resolved => {
    if (!resolved || !resolved.name) return false;
    const nextRole = resolved.user === true ? 'user' : 'assistant';
    if (nextRole !== role) {
      flush();
      role = nextRole;
    }
    currentSpeaker = resolved;
    if (resolved.user !== true) lastCharacter = resolved;
    return true;
  };

  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index];
    if (!part || typeof part !== 'object') continue;

    if (part.type === 'reasoning') {
      const value = String(part.text ?? '');
      if (!value.trim()) continue;
      const replaced = substituteAs(value, lastCharacter.name || name, userName, run);
      reasoning = reasoning ? `${reasoning}\n\n${replaced}` : replaced;
      const segment = { category: 'reasoning', text: replaced };
      reasoningSegments.push(segment);
      segments.push(segment);
      continue;
    }

    if (part.type === 'text') {
      const value = String(part.text ?? '');
      if (!value.trim()) continue;
      const partSegments = speakerSegments(
        splitTextOnSpeaker(value),
        currentSpeaker,
        participants,
        { userSpeaker: options.userSpeaker, userName, characterSpeaker: lastCharacter }
      );
      for (const segment of partSegments) {
        const segmentText = speakerSegmentText(segment).trim();
        if (!segmentText) continue;
        if (segment.speaker) switchSpeaker(segment.speaker);
        const chunk = substituteAs(segmentText, lastCharacter.name || name, userName, run);
        if (!chunk.trim()) continue;
        text = text ? `${text}\n\n${chunk}` : chunk;
        segments.push({ category: role === 'user' ? 'user' : 'character', text: chunk });
      }
      continue;
    }

    if (part.type === 'tool') {
      if (part.inline === true) {
        if (part.name === 'speaker') {
          let args = null;
          try {
            args = JSON.parse(part.arguments || '{}');
          } catch {}
          const resolved = resolveTaggedSpeaker(args?.name, {
            participants,
            userSpeaker: options.userSpeaker,
            userName,
            characterSpeaker: lastCharacter
          });
          if (resolved) switchSpeaker(resolved);
        }
        continue;
      }
      if (role === 'user') {
        flush();
        role = 'assistant';
        if (lastCharacter) currentSpeaker = lastCharacter;
      }
      const calls = [];
      const results = [];
      const groupRound = Number.isInteger(part.round) ? part.round : null;
      let cursor = index;
      while (cursor < parts.length && parts[cursor]?.type === 'tool') {
        const toolPart = parts[cursor];
        const toolRound = Number.isInteger(toolPart.round) ? toolPart.round : null;
        if (calls.length > 0 && toolRound !== groupRound) break;
        const callName = typeof toolPart.name === 'string' ? toolPart.name : '';
        if (callName) {
          const callId = typeof toolPart.callId === 'string' && toolPart.callId
            ? toolPart.callId
            : `call-${history.length}-${segments.length}-${calls.length}`;
          const args = typeof toolPart.arguments === 'string'
            ? toolPart.arguments
            : JSON.stringify(toolPart.arguments ?? {});
          calls.push({ id: callId, type: 'function', function: { name: callName, arguments: args } });
          results.push({
            callId,
            callSegment: { category: 'tool-call', text: `${callName}(${args})` },
            result: toolResultText(toolPart)
          });
        }
        cursor += 1;
      }
      index = cursor - 1;
      if (calls.length === 0) continue;
      flush(calls);
      for (const item of results) {
        history.push({ role: 'tool', tool_call_id: item.callId, content: item.result });
        segments.push(item.callSegment);
        segments.push({ category: 'tool', text: item.result });
      }
    }
  }

  flush();
  if (reasoning) {
    role = 'assistant';
    if (lastCharacter) currentSpeaker = lastCharacter;
    flush();
  }

  if (imagesPending) {
    const images = imageMessage(message, imageUrls);
    if (images) history.push(images);
  }
}
