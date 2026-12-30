import {
  DEFAULT_GROUP_CHARACTER_ITEM,
  DEFAULT_GROUP_CHARACTERS_AFTER,
  DEFAULT_GROUP_CHARACTERS_BEFORE,
  DEFAULT_GROUP_CURRENT_SPEAKER_TEXT,
  DEFAULT_MACRO_DEFINITIONS_MESSAGE,
  DEFAULT_MACRO_MESSAGE,
  GROUP_CHARACTERS_BLOCK_ID,
  GROUP_SPEAKER_BLOCK_ID,
  INLINE_DEFINITIONS_FIELD_ID,
  MACRO_BLOCK_ID,
  contextDepthStates,
  fieldCategory,
  fieldValue,
  normalizeContextDocument,
  personaFieldForCharacterField,
  substitute
} from './context.js';
import { MacroRun } from './macros.js';
import { normalizeMergeSettings } from './merge-settings.js';
import { activateLorebooks } from './lorebook.js';
import { authorNoteFromCard, authorNoteText, normalizeAuthorNote } from './author-note.js';
import { coreSettingByPath } from './settings.js';
import { generateInlineToolDefinitions } from './inline-tools.js';
import { messageImageRecords } from './chat-messages.js';
import { projectSpeakerSegment, resolveSpeaker, resolveSpeakerPart, sameSpeaker, speakerSegmentText, speakerValue, splitTextOnSpeaker, textSpeakerSegments } from './group-chat.js';
import { resolveSwipe, projectSwipePromptParts } from './message-projections.js';

export { EMPTY_CONTINUATION_PROMPT } from './context.js';

const MERGE_ROLES = new Set(['system', 'user', 'assistant']);
const CHARACTER_FIELD_IDS = new Set(['character.description', 'character.personality', 'character.scenario']);
const EXAMPLE_FIELD_ID = 'character.mes_example';
const AUTHOR_NOTE_FIELD_ID = 'character.post_history_instructions';
const LOREBOOK_FIELD_POSITIONS = {
  'lorebook.before_char': 'before_char',
  'lorebook.after_char': 'after_char'
};

function canonicalPromptMessage(message) {
  const swipe = resolveSwipe(message);
  if (!swipe) return null;
  const projected = projectSwipePromptParts(swipe);
  const images = messageImageRecords(message);
  const speaker = swipe.speaker && (swipe.speaker.id || swipe.speaker.name) ? swipe.speaker : null;
  const name = message.role === 'assistant'
    ? (speaker?.name || message.name || '')
    : (message.name || '');
  return {
    role: message.role,
    name,
    speaker,
    text: projected.text,
    parts: projected.parts,
    images
  };
}

function messageImageUrls(message, imageUrls) {
  if (!(imageUrls instanceof Map)) return [];
  const images = Array.isArray(message?.images) ? message.images : [];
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
  const field = coreSettingByPath('maxContextDepth');
  const number = Number(value);
  if (!Number.isFinite(number)) return field.default;
  return Math.min(field.max, Math.max(field.min, Math.round(number)));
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

function groupBeforeText(group, userName, run, text = DEFAULT_GROUP_CHARACTERS_BEFORE) {
  const names = group.participants.map(participant => participant.name || participant.id);
  const primary = group.participants.find(participant => participant.id === group.primaryId) || group.participants[0];
  const primaryName = primary?.name || primary?.id || 'Character';
  const filled = String(text ?? '').replaceAll('{{group}}', names.join(', '));
  return substituteAs(filled, primaryName, userName, run);
}

function groupSpeakerText(text, speaker, userName, run) {
  const template = typeof text === 'string' ? text : DEFAULT_GROUP_CURRENT_SPEAKER_TEXT;
  return substituteAs(template.replaceAll('{{speaker}}', speaker), speaker, userName, run);
}

function joinGroupParts(parts) {
  return parts
    .map(part => String(part ?? '').replace(/\r\n/g, '\n').replace(/^\n+/, '').replace(/\n+$/, ''))
    .filter(part => part.trim())
    .join('\n');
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
  if (fields.length === 0) return 'No further details are available.';
  return fields.join('\n');
}

function groupCharacterEntries(options, userName, run, enabled = null, block = null) {
  const group = groupContext(options);
  if (!group) return [];
  const itemBefore = typeof block?.itemBefore === 'string' ? block.itemBefore : DEFAULT_GROUP_CHARACTER_ITEM.before;
  const itemAfter = typeof block?.itemAfter === 'string' ? block.itemAfter : DEFAULT_GROUP_CHARACTER_ITEM.after;
  return group.participants.map(participant => {
    const card = group.cards?.[participant.id] || null;
    const name = card?.name || participant.name || participant.id;
    const before = substituteAs(itemBefore, name, userName, run);
    const after = substituteAs(itemAfter, name, userName, run);
    return `${before}${characterDefinitionText(card, participant, userName, run, enabled)}${after}`;
  });
}

function pushGroupCharacters(rendered, segments, options, userName, run, block = null, enabled = null) {
  const group = groupContext(options);
  if (!group) return;
  const blockRole = MERGE_ROLES.has(block?.role) ? block.role : 'system';
  const beforeTemplate = block
    ? (typeof block.before === 'string' ? block.before : DEFAULT_GROUP_CHARACTERS_BEFORE)
    : DEFAULT_GROUP_CHARACTERS_BEFORE;
  const afterTemplate = block
    ? (typeof block.after === 'string' ? block.after : DEFAULT_GROUP_CHARACTERS_AFTER)
    : DEFAULT_GROUP_CHARACTERS_AFTER;
  const before = groupBeforeText(group, userName, run, beforeTemplate);
  const after = substituteAs(afterTemplate, group.participants[0]?.name || 'Character', userName, run);
  const content = joinGroupParts([before, ...groupCharacterEntries(options, userName, run, enabled, block), after]);
  if (!content.trim()) return;
  rendered.push({ message: { role: blockRole, content }, mergeable: blockRole === 'system', roleFixed: true });
  segments.push({ category: 'group', text: content });
}

function messageSpeakerEntry(options, index, message, original = null) {
  const group = groupContext(options);
  if (!message) return group?.chain?.[index] || null;
  return group?.entryFor?.(message)
    || (original ? group?.entryFor?.(original) : null)
    || group?.chain?.[index]
    || null;
}

function messageSpeakerName(options, index, fallback, message, original = null) {
  const entry = messageSpeakerEntry(options, index, message, original);
  return entry?.first?.name || entry?.start?.name || fallback;
}

function promptMessageSpeaker(message, participants, fallback) {
  const name = String(message?.speaker?.name || message?.name || '').trim();
  if (!name) return fallback;
  return resolveSpeaker(name, participants) || fallback;
}

function substituteMessageChunk(text, currentName, options, userName, run) {
  const group = groupContext(options);
  const source = String(text ?? '');
  if (!group) return { text: substituteAs(source, currentName, userName, run), currentName };
  let result = '';
  let name = currentName;
  for (const part of splitTextOnSpeaker(source)) {
    if (part.type === 'text') {
      result += substituteAs(part.text, name, userName, run);
      continue;
    }
    result += source.slice(part.start, part.end);
    const resolved = resolveSpeakerPart(part, {
      participants: group.participants,
      userSpeaker: options.userSpeaker,
      userName,
      characterSpeaker: { id: '', name }
    });
    if (resolved?.name) name = resolved.name;
  }
  return { text: result, currentName: name };
}

function userTurnEntry(message, name, userName, imageUrls, run, options = {}) {
  const content = substituteMessageChunk(message.text, name, options, userName, run).text;
  const mapped = { role: 'user', content: promptContent(message, content, imageUrls) };
  if (options.includeNames === true) mapped.name = userName;
  return { content, message: mapped };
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

// Called lazily when layout reaches the chat or input block: MacroRun is stateful, so precomputing history would change macro order and roll/pick results.
function createHistoryResolver(character, userName, messages, options, run) {
  const name = character?.name || 'Character';
  return {
    renderHistory(rendered, segments, inputIndex, imageUrls) {
      resolveHistoryMessages(messages, inputIndex, name, userName, rendered, segments, imageUrls, run, options);
    },
    renderInput(rendered, segments, inputIndex, imageUrls) {
      resolveInputMessage(messages, inputIndex, name, userName, rendered, segments, imageUrls, run, options);
    }
  };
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
  const history = createHistoryResolver(character, userName, messages, options, run);
  const placement = placeLayoutPrompt(character, userName, messages, persona, options, run, history);
  const built = {
    messages: normalizeProviderMessages(placement.rendered, placement.layout, placement.merge),
    segments: placement.segments,
    lorebook: placement.lorebook
  };
  Object.defineProperty(built, 'appendPrompt', {
    value(items) {
      appendMessagesToRendered(placement.rendered, placement.segments, items);
      built.messages = normalizeProviderMessages(placement.rendered, placement.layout, placement.merge);
    }
  });
  return built;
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

function createLorebookPlanner(groups, run, allowDisruptive) {
  const placed = new Set();
  const deferred = [];

  function insertPosition(rendered, segments, position, shouldDefer) {
    for (const stable of [true, false]) {
      const group = lorebookGroup(groups, position, stable);
      if (!group || placed.has(group.key)) continue;
      placed.add(group.key);
      if (!stable && shouldDefer) {
        deferred.push(group);
        continue;
      }
      pushLorebookGroup(rendered, segments, group, run);
    }
  }

  function insertField(rendered, segments, block, position, preHistory) {
    for (const stable of [true, false]) {
      const group = lorebookGroup(groups, position, stable);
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
  }

  function flushDeferred(rendered, segments) {
    for (const group of deferred) pushLorebookGroup(rendered, segments, group, run);
    deferred.length = 0;
  }

  function insertDepth(rendered, segments) {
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

  function pushRemaining(rendered, segments, explicitLorebook) {
    for (const group of groups) {
      if (placed.has(group.key)) continue;
      if (group.depth === null && explicitLorebook.has(group.position)) continue;
      placed.add(group.key);
      pushLorebookGroup(rendered, segments, group, run);
    }
  }

  return { insertPosition, insertField, flushDeferred, insertDepth, pushRemaining };
}

function pushInlineDefinitions(context) {
  const { state, rendered, segments, run, inlineDefinitions, inlineTools, hasMacrosBlock, functionTools } = context;
  if (state.definitionsPlaced) return;
  state.definitionsPlaced = true;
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
}

function placeMacroBlock(block, context) {
  const { rendered, segments, name, userName, run, inlineTools, functionTools } = context;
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
  if (!content.trim()) return;
  const role = MERGE_ROLES.has(block.role) ? block.role : 'system';
  pushRendered(rendered, { role, content }, true);
  segments.push({ category: 'extension', text: content });
}

function placeGroupSpeakerBlock(block, context) {
  const { groupSpeaker, rendered, segments, userName, run } = context;
  if (!groupSpeaker) return;
  const content = groupSpeakerText(block.text, groupSpeaker, userName, run);
  if (!content.trim()) return;
  pushRendered(rendered, { role: MERGE_ROLES.has(block.role) ? block.role : 'system', content }, true);
  segments.push({ category: 'group', text: content });
}

function placeGroupCharactersBlock(block, context) {
  const { groupInfo, rendered, segments, options, userName, run, enabledCharacterFieldSet, state } = context;
  if (!groupInfo) return;
  pushGroupCharacters(rendered, segments, options, userName, run, block, enabledCharacterFieldSet);
  state.groupDefsPlaced = true;
}

function placeChatBlock(context) {
  const {
    rendered,
    segments,
    options,
    userName,
    run,
    groupInfo,
    hasGroupCharactersBlock,
    enabledCharacterFieldSet,
    state,
    anchors,
    explicitLorebook,
    lorebooks,
    allowDisruptive,
    history,
    inputIndex
  } = context;
  if (groupInfo && !hasGroupCharactersBlock && !state.groupDefsPlaced) {
    pushGroupCharacters(rendered, segments, options, userName, run, null, enabledCharacterFieldSet);
    state.groupDefsPlaced = true;
  }
  if (anchors.characterStart === -1 && !explicitLorebook.has('before_char')) {
    lorebooks.insertPosition(rendered, segments, 'before_char', !allowDisruptive);
  }
  if (anchors.characterEnd === -1 && !explicitLorebook.has('after_char')) {
    lorebooks.insertPosition(rendered, segments, 'after_char', !allowDisruptive);
  }
  if (anchors.authorNote === -1) {
    lorebooks.insertPosition(rendered, segments, '2', !allowDisruptive);
    lorebooks.insertPosition(rendered, segments, '3', !allowDisruptive);
  }
  if (anchors.example === -1) {
    lorebooks.insertPosition(rendered, segments, '5', !allowDisruptive);
    lorebooks.insertPosition(rendered, segments, '6', !allowDisruptive);
  }
  history.renderHistory(rendered, segments, inputIndex, options.imageUrls);
  lorebooks.flushDeferred(rendered, segments);
  lorebooks.insertPosition(rendered, segments, '7', false);
}

function placeFieldBlock(block, context) {
  const { lorebooks, rendered, segments, preHistory, layout, character, userName, persona, run, name, groupInfo } = context;
  const lorebookPosition = LOREBOOK_FIELD_POSITIONS[block.field];
  if (lorebookPosition) {
    lorebooks.insertField(rendered, segments, block, lorebookPosition, preHistory);
    return true;
  }
  if (groupInfo && String(block.field).startsWith('character.') && block.field !== 'character.post_history_instructions') {
    return false;
  }
  const raw = block.field === 'persona'
    ? renderPersonaContent(layout, character, userName, persona, run)
    : fieldValue(block.field, character, userName, persona, run);
  if (!raw || !raw.trim()) return true;
  const content = substitute(block.before + raw + block.after, name, userName, run);
  if (!content.trim()) return true;
  pushRendered(rendered, { role: block.role, content }, true);
  segments.push({ category: fieldCategory(block.field), text: content });
  return false;
}

function placeTextBlock(block, context) {
  const { rendered, segments, name, userName, run } = context;
  const content = substitute(block.text, name, userName, run);
  const reasoning = block.kind === 'text' && block.role === 'assistant'
    ? substitute(String(block.reasoning ?? ''), name, userName, run)
    : '';
  if (!content.trim() && !reasoning.trim()) return true;
  const message = { role: block.role, content };
  if (reasoning.trim()) message.reasoning_content = reasoning;
  pushRendered(rendered, message, true);
  if (reasoning.trim()) segments.push({ category: 'reasoning', text: reasoning });
  if (content.trim()) segments.push({ category: roleCategory(block.role), text: content });
  return false;
}

function insertLorebookBeforeBlock(index, context) {
  const { explicitLorebook, anchors, lorebooks, rendered, segments, allowDisruptive, preHistory } = context;
  if (!explicitLorebook.has('before_char') && index === anchors.characterStart) {
    lorebooks.insertPosition(rendered, segments, 'before_char', !allowDisruptive && preHistory);
  }
  if (index === anchors.authorNote) {
    lorebooks.insertPosition(rendered, segments, '2', !allowDisruptive && preHistory);
  }
  if (index === anchors.example) {
    lorebooks.insertPosition(rendered, segments, '5', !allowDisruptive && preHistory);
  }
}

function insertLorebookAfterBlock(index, context) {
  const { explicitLorebook, anchors, lorebooks, rendered, segments, allowDisruptive, preHistory } = context;
  if (!explicitLorebook.has('after_char') && index === anchors.characterEnd - 1) {
    lorebooks.insertPosition(rendered, segments, 'after_char', !allowDisruptive && preHistory);
  }
  if (index === anchors.authorNote) {
    lorebooks.insertPosition(rendered, segments, '3', !allowDisruptive && preHistory);
  }
  if (index === anchors.example) {
    lorebooks.insertPosition(rendered, segments, '6', !allowDisruptive && preHistory);
  }
}

function placeLayoutPrompt(character, userName, messages, persona, options, run, history) {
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
  const extraLorebooks = Array.isArray(options.extensionLorebooks) ? options.extensionLorebooks : [];
  let characterLorebook = options.characterBookEnabled === false ? null : character?.lorebook;
  if (options.characterBookEnabled === true && characterLorebook && characterLorebook.enabled === false) {
    characterLorebook = { ...characterLorebook, enabled: true };
  }
  const activeLorebooks = options.lorebookEnabled === false
    ? []
    : [characterLorebook, ...extraLorebooks].filter(book => book && typeof book === 'object');
  const lorebook = activateLorebooks(activeLorebooks, list, { model: options.model });
  const lorebooks = createLorebookPlanner(lorebookGroups(lorebook, layout.lorebookMessage, maxDepth), run, allowDisruptive);
  const anchors = lorebookAnchors(layout.blocks);
  const explicitLorebook = explicitLorebookPositions(layout.blocks);
  const chatIndex = layout.blocks.findIndex(block => block.kind === 'chat');
  const groupInfo = groupContext(options);
  const enabledCharacterFieldSet = enabledCharacterFields(layout);
  const hasGroupCharactersBlock = layout.blocks.some(block => block.kind === GROUP_CHARACTERS_BLOCK_ID);
  const hasGroupSpeakerBlock = layout.blocks.some(block => block.kind === GROUP_SPEAKER_BLOCK_ID);
  const groupSpeaker = groupInfo && typeof options.group?.currentSpeaker === 'string'
    ? options.group.currentSpeaker.trim()
    : '';
  const inlineDefinitions = Array.isArray(options.inlineDefinitions) ? options.inlineDefinitions : [];
  const inlineTools = Array.isArray(options.inlineTools) ? options.inlineTools : [];
  const functionTools = options.functionTools === true;
  const hasDefinitionsField = layout.blocks.some(block => block.kind === 'field' && block.field === INLINE_DEFINITIONS_FIELD_ID);
  const hasMacrosBlock = layout.blocks.some(block => block.kind === MACRO_BLOCK_ID);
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
  const context = {
    layout,
    rendered,
    segments,
    name,
    userName,
    character,
    persona,
    options,
    run,
    history,
    inputIndex,
    allowDisruptive,
    lorebooks,
    anchors,
    explicitLorebook,
    groupInfo,
    enabledCharacterFieldSet,
    hasGroupCharactersBlock,
    groupSpeaker,
    inlineDefinitions,
    inlineTools,
    functionTools,
    hasMacrosBlock,
    state: { definitionsPlaced: false, groupDefsPlaced: false },
    preHistory: false
  };

  if (!hasDefinitionsField) pushInlineDefinitions(context);

  for (let index = 0; index < layout.blocks.length; index += 1) {
    const block = layout.blocks[index];
    stageDepthItems();
    if (block.enabled === false || block.kind === 'comment') continue;
    context.preHistory = index < chatIndex;
    const depthState = depthStates.get(block);
    pendingDepth = depthState?.enabled ? { start: rendered.length, depth: depthState.depth } : null;

    if (block.kind === 'field' && block.field === INLINE_DEFINITIONS_FIELD_ID) {
      pushInlineDefinitions(context);
      continue;
    }
    if (block.kind === MACRO_BLOCK_ID) {
      placeMacroBlock(block, context);
      continue;
    }
    if (block.kind === GROUP_SPEAKER_BLOCK_ID) {
      placeGroupSpeakerBlock(block, context);
      continue;
    }
    if (block.kind === GROUP_CHARACTERS_BLOCK_ID) {
      placeGroupCharactersBlock(block, context);
      continue;
    }

    insertLorebookBeforeBlock(index, context);

    if (block.kind === 'chat') {
      placeChatBlock(context);
    } else if (block.kind === 'input') {
      history.renderInput(rendered, segments, inputIndex, options.imageUrls);
    } else if (block.kind === 'field') {
      if (placeFieldBlock(block, context)) continue;
    } else if (placeTextBlock(block, context)) {
      continue;
    }

    insertLorebookAfterBlock(index, context);
  }

  stageDepthItems();
  insertDepthBlockItems(rendered, depthItems);
  lorebooks.flushDeferred(rendered, segments);
  lorebooks.insertDepth(rendered, segments);
  lorebooks.pushRemaining(rendered, segments, explicitLorebook);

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

  if (groupSpeaker && !hasGroupSpeakerBlock) {
    const content = groupSpeakerText(DEFAULT_GROUP_CURRENT_SPEAKER_TEXT, groupSpeaker, userName, run);
    if (content.trim()) {
      pushRendered(rendered, { role: 'system', content }, true);
      segments.push({ category: 'group', text: content });
    }
  }

  return { rendered, segments, lorebook, layout, merge };
}
function normalizeProviderMessages(rendered, layout, merge) {
  const wrapped = merge.system === 'user' ? wrapLooseSystemItems(rendered, layout.systemMessage) : rendered;
  const merged = merge.adjacent === 'merge' ? mergeAdjacent(wrapped) : wrapped;
  return merged.map(item => item.message);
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

function resolveHistoryMessages(messages, inputIndex, name, userName, rendered, segments, imageUrls, run, options = {}) {
  for (let index = 0; index < messages.length; index += 1) {
    if (index === inputIndex) continue;
    const original = messages[index];
    const message = canonicalPromptMessage(original);
    if (!message || message.role === 'system') continue;
    if (typeof message.text !== 'string') continue;

    const speakerName = messageSpeakerName(options, index, name, message, original);
    const parts = message.parts;
    const openPrefix = ((options.continuation === true && index === messages.length - 1) || options.openPrefix === true)
      && index === messages.length - 1;
    if (message.role === 'assistant' && parts.length > 0) {
      const expanded = [];
      expandPartsMessage(message, parts, name, userName, expanded, segments, imageUrls, run, options, speakerName, openPrefix);
      for (const entry of expanded) pushRendered(rendered, entry, false, index);
      continue;
    }

    if (message.role === 'assistant') {
      const images = imageMessage(message, imageUrls);
      if (images) pushRendered(rendered, images, false, index);
    } else if (message.role === 'user') {
      const entry = userTurnEntry(message, name, userName, imageUrls, run, options);
      segments.push({ category: 'user', text: entry.content });
      pushRendered(rendered, entry.message, true, index);
    }
  }
}

function resolveInputMessage(messages, inputIndex, name, userName, rendered, segments, imageUrls, run, options = {}) {
  if (inputIndex < 0) return;
  const original = messages[inputIndex];
  const message = canonicalPromptMessage(original);
  if (!message || message.role !== 'user') return;
  if (typeof message.text !== 'string') return;
  const entry = userTurnEntry(message, name, userName, imageUrls, run, options);
  if (!entry.content.trim() && messageImageUrls(message, imageUrls).length === 0) return;
  pushRendered(rendered, entry.message, true, inputIndex);
  segments.push({ category: 'user', text: entry.content });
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

function collectToolRound(parts, startIndex, history, segments) {
  const calls = [];
  const results = [];
  const groupRound = Number.isInteger(parts[startIndex]?.round) ? parts[startIndex].round : null;
  let cursor = startIndex;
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
  return { calls, results, cursor };
}

function appendToolRoundResults(results, history, segments) {
  for (const item of results) {
    history.push({ role: 'tool', tool_call_id: item.callId, content: item.result });
    segments.push(item.callSegment);
    segments.push({ category: 'tool', text: item.result });
  }
}

function expandPartsMessage(message, parts, name, userName, history, segments, imageUrls, run, options = {}, initialSpeaker = name, preserveWhitespace = false) {
  const group = groupContext(options);
  const participants = group?.participants || [];
  const preserveSpeakerTags = Boolean(group && options.includeNames !== true);
  let currentSpeaker = speakerValue(initialSpeaker) || { id: '', name: String(initialSpeaker || name) };
  const messageCharacter = promptMessageSpeaker(message, participants, currentSpeaker);
  let lastCharacter = messageCharacter && messageCharacter.user !== true
    ? messageCharacter
    : (currentSpeaker.user === true ? { id: '', name } : currentSpeaker);
  let role = 'assistant';
  let text = '';
  let reasoning = '';
  let reasoningBlocks = [];
  let reasoningSegments = [];
  let imagesPending = messageImageUrls(message, imageUrls).length > 0;

  const flush = (toolCalls = null) => {
    if (!text && !reasoning && !toolCalls) return;
    const messageRole = toolCalls ? 'assistant' : role;
    const content = preserveWhitespace ? text : text.trim();
    if (!content && !reasoning && !toolCalls) return;
    if (messageRole === 'user' && !content) return;
    const mapped = { role: messageRole, content: content || (toolCalls ? null : '') };
    if (options.includeNames === true) {
      mapped.name = messageRole === 'user' ? userName : (lastCharacter?.name || currentSpeaker.name);
    }
    if (reasoning && messageRole === 'assistant') mapped.reasoning_content = reasoning;
    if (reasoningBlocks.length > 0 && messageRole === 'assistant') {
      mapped.reasoning_blocks = reasoningBlocks.map(block => ({ text: block.text, signature: block.signature }));
    }
    if (toolCalls) {
      mapped.tool_calls = toolCalls;
      for (const segment of reasoningSegments) segment.sent = true;
    }
    history.push(mapped);
    text = '';
    if (messageRole === 'assistant') {
      reasoning = '';
      reasoningBlocks = [];
      reasoningSegments = [];
    }
  };

  const switchSpeaker = resolved => {
    if (!resolved || !resolved.name) return false;
    const nextRole = resolved.user === true ? 'user' : 'assistant';
    if (nextRole !== role || !sameSpeaker(currentSpeaker, resolved)) {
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
      const signature = typeof part.signature === 'string' && part.signature ? part.signature : '';
      if (!value.trim()) {
        if (signature) reasoningBlocks.push({ text: value, signature });
        continue;
      }
      const replaced = substituteAs(value, lastCharacter.name || name, userName, run);
      reasoning = reasoning ? `${reasoning}\n\n${replaced}` : replaced;
      if (signature) reasoningBlocks.push({ text: value, signature });
      const segment = { category: 'reasoning', text: replaced };
      reasoningSegments.push(segment);
      segments.push(segment);
      continue;
    }

    if (part.type === 'text') {
      const value = String(part.text ?? '');
      if (!value) continue;
      const partSegments = /<\s*speaker\b/i.test(value)
        ? textSpeakerSegments(value, currentSpeaker, participants, {
          userSpeaker: options.userSpeaker,
          userName,
          characterSpeaker: lastCharacter,
          preserveWhitespace
        })
        : [{ speaker: currentSpeaker, parts: [{ type: 'text', text: value }], tagged: false }];
      for (const segment of partSegments) {
        const segmentText = speakerSegmentText(segment);
        if (!segmentText) continue;
        if (segment.speaker) switchSpeaker(segment.speaker);
        const substituted = substituteAs(segmentText, lastCharacter.name || name, userName, run);
        const chunk = role === 'assistant'
          ? projectSpeakerSegment(segment, substituted, {
            preserveTags: preserveSpeakerTags,
            includeNames: options.includeNames
          })
          : substituted;
        text = text ? `${text}${chunk}` : chunk;
        segments.push({ category: role === 'user' ? 'user' : 'character', text: chunk });
      }
      continue;
    }

    if (part.type === 'tool') {
      if (part.inline === true) {
        if (part.name === 'speaker') {
          const resolved = resolveSpeakerPart(part, {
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
      const round = collectToolRound(parts, index, history, segments);
      index = round.cursor - 1;
      if (round.calls.length === 0) continue;
      flush(round.calls);
      appendToolRoundResults(round.results, history, segments);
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
