import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHAT_FORMAT, CHAT_FORMAT_VERSION, segmentTokenRerollable } from '../public/message-schema.js';
import {
  decodeChatText,
  encodeChatV2
} from '../public/chat-codec.js';
import { exportChatV2ToLegacy, legacyChatToV2 } from '../lib/chat-legacy.js';
import {
  continuationMessageFixture,
  imageFixture,
  messageFixture,
  reasoningSegment,
  textSegment,
  tokensFor,
  toolFixture
} from './support/message-fixtures.js';

function legacyMessageToV2(message, options = {}) {
  const converted = legacyChatToV2({ header: { chat_metadata: {} }, messages: [message] }, options);
  return {
    message: converted.messages[0],
    diagnostics: converted.diagnostics,
    warnings: converted.warnings
  };
}

function exportMessageToLegacy(message) {
  const exported = exportChatV2ToLegacy({ header: { chat_metadata: {} }, messages: [message] });
  return {
    message: exported.messages[0],
    warnings: exported.warnings,
    lossy: exported.warnings.some(warning => warning.includes('marked unaligned'))
  };
}

function legacyUserMessage() {
  return {
    name: 'Traveler',
    is_user: true,
    is_system: false,
    send_date: '2026-01-01T00:00:00.000Z',
    mes: 'Look around.',
    extra: {
      images: [{ id: 'img_upload', path: '/images/img_upload.png', mime: 'image/png', width: 512, height: 768 }]
    }
  };
}

function legacyAssistantMessage() {
  return {
    name: 'Mira',
    is_user: false,
    is_system: false,
    send_date: '2026-01-01T00:00:01.000Z',
    gen_started: '2026-01-01T00:00:02.000Z',
    gen_finished: '2026-01-01T00:00:03.000Z',
    mes: 'Hello there.',
    extra: {
      model: 'example-model',
      finish_reason: 'stop',
      usage: { prompt_tokens: 10, completion_tokens: 2 },
      timings: { predicted_ms: 50 },
      reasoning: 'Plan it.',
      emotions: [{ id: 'mira', name: 'Mira', label: 'calm' }],
      autosuggest: ['Ask about the lantern'],
      ghosted: true,
      note: true,
      noteId: 'note_1',
      messageGuidance: 'Keep it short.',
      contextCompaction: { summary: 'Earlier events.' },
      promptContext: { messages: [{ role: 'user', content: 'Hi' }], tools: [{ type: 'function' }] },
      lorebookKeywords: ['lantern'],
      customState: { color: 'amber' }
    },
    swipes: ['Hello there.'],
    swipe_id: 0,
    swipe_info: [{
      send_date: '2026-01-01T00:00:01.000Z',
      gen_started: '2026-01-01T00:00:02.000Z',
      gen_finished: '2026-01-01T00:00:03.000Z',
      extra: {
        model: 'example-model',
        finish_reason: 'stop',
        usage: { prompt_tokens: 10, completion_tokens: 2 },
        timings: { predicted_ms: 50 },
        reasoning: 'Plan it.',
        speaker: { id: 'mira', name: 'Mira' }
      }
    }]
  };
}

test('serializes v2 chat headers and canonical messages with omitted empty fields', () => {
  const message = continuationMessageFixture();
  const header = {
    user_name: 'unused',
    character_name: 'unused',
    chat_metadata: { integrity: 'rev-1', title: 'Test' }
  };
  const text = encodeChatV2({ header, messages: [message] }).text;
  const lines = text.split('\n');
  assert.equal(lines.length, 2);
  const parsedHeader = JSON.parse(lines[0]);
  assert.equal(parsedHeader.format, CHAT_FORMAT);
  assert.equal(parsedHeader.version, CHAT_FORMAT_VERSION);
  assert.equal('user_name' in parsedHeader, false);
  assert.equal('character_name' in parsedHeader, false);
  assert.equal(parsedHeader.chat_metadata.integrity, 'rev-1');

  const decoded = decodeChatText(text);
  assert.equal(decoded.format, 'v2');
  assert.equal(decoded.revision, 'rev-1');
  assert.deepEqual(decoded.messages, [message]);
  assert.equal(text.includes('"probability"'), false);
  assert.equal(text.includes('"reasoning":true'), false);
});

test('detects and preserves legacy chat records without modifying them', () => {
  const legacy = {
    header: { user_name: 'unused', character_name: 'unused', chat_metadata: { integrity: 'legacy-rev' } },
    messages: [legacyUserMessage(), legacyAssistantMessage()]
  };
  const text = JSON.stringify(legacy.header) + '\n' + legacy.messages.map(message => JSON.stringify(message)).join('\n');
  const decoded = decodeChatText(text);
  assert.equal(decoded.format, 'legacy');
  assert.equal(decoded.revision, 'legacy-rev');
  assert.deepEqual(decoded.messages, legacy.messages);
  assert.equal(decodeChatText(text).format, 'legacy');
});

test('parses v2 JSONL corrupt lines and rejects invalid canonical messages', () => {
  const message = messageFixture();
  const good = encodeChatV2({ header: { chat_metadata: {} }, messages: [message] }).text;
  const truncated = `${good}\n{"broken":`;
  const decoded = decodeChatText(truncated);
  assert.equal(decoded.format, 'v2');
  assert.deepEqual(decoded.messages, [message]);
  assert.ok(decoded.warnings.some(warning => warning.includes('truncated')));
  const corrupt = good.replace('\n{', '\nnot-json\n{');
  assert.throws(() => decodeChatText(corrupt), /Invalid JSON/);
  assert.throws(() => decodeChatText('{"format":"littletavern-chat","version":2,"chat_metadata":{}}\n{"id":"bad"}'), /role|createdAt|activeSwipeId|swipes/);
});

test('rejects legacy mirror fields before normalizing v2 records', () => {
  const message = messageFixture();
  const legacy = { ...message, mes: 'mirrored text', extra: { reasoning: 'old' } };
  const text = [
    JSON.stringify({ format: CHAT_FORMAT, version: CHAT_FORMAT_VERSION, chat_metadata: {} }),
    JSON.stringify(legacy)
  ].join('\n');
  assert.throws(() => decodeChatText(text), /must not be present/);
  assert.throws(
    () => encodeChatV2({ header: { chat_metadata: {} }, messages: [legacy] }),
    /must not be present/
  );
});

test('converts legacy user and assistant messages into canonical swipes, state, and diagnostics', () => {
  const user = legacyMessageToV2(legacyUserMessage(), { idFactory: () => 'unused' });
  assert.equal(user.message.role, 'user');
  assert.equal(user.message.name, 'Traveler');
  assert.deepEqual(user.message.swipes[0].rounds[0].segments[0].raw, 'Look around.');
  assert.equal(user.message.attachments.images[0].id, 'img_upload');
  assert.equal(user.message.swipes[0].images, undefined);

  const assistant = legacyMessageToV2(legacyAssistantMessage());
  const message = assistant.message;
  assert.equal(message.role, 'assistant');
  assert.equal(message.name, undefined);
  const swipe = message.swipes[0];
  assert.equal(swipe.id, message.activeSwipeId);
  assert.deepEqual(swipe.speaker, { id: 'mira', name: 'Mira' });
  assert.equal(swipe.createdAt, '2026-01-01T00:00:01.000Z');
  assert.equal(swipe.startedAt, '2026-01-01T00:00:02.000Z');
  assert.equal(swipe.finishedAt, '2026-01-01T00:00:03.000Z');
  assert.deepEqual(swipe.generation, {
    model: 'example-model',
    finishReason: 'stop',
    usage: { prompt_tokens: 10, completion_tokens: 2 },
    timings: { predicted_ms: 50 }
  });
  assert.deepEqual(swipe.rounds[0].segments.map(segment => ({ type: segment.type, raw: segment.raw })), [
    { type: 'reasoning', raw: 'Plan it.' },
    { type: 'text', raw: 'Hello there.' }
  ]);
  assert.deepEqual(swipe.extensions.emotions, [{ id: 'mira', name: 'Mira', label: 'calm' }]);
  assert.deepEqual(swipe.extensions.autosuggest, ['Ask about the lantern']);
  assert.deepEqual(swipe.extensions.legacyExtra, { customState: { color: 'amber' } });
  assert.equal('promptContext' in swipe.generation, false);
  assert.equal(typeof swipe.diagnosticsRef, 'string');
  assert.equal(assistant.diagnostics.length, 1);
  assert.equal(assistant.diagnostics[0].ref, swipe.diagnosticsRef);
  assert.deepEqual(assistant.diagnostics[0].payload.lorebookKeywords, ['lantern']);
  assert.equal(assistant.diagnostics[0].payload.messages[0].content, 'Hi');
  assert.deepEqual(message.extensions['message-ghost'], { ghosted: true });
  assert.deepEqual(message.extensions.notes, { note: true, noteId: 'note_1' });
  assert.deepEqual(message.extensions['message-guidance'], { guidance: 'Keep it short.' });
  assert.deepEqual(message.extensions['context-compaction'], { summary: 'Earlier events.' });
});

test('converts legacy swipes with per-swipe metadata and active message images', () => {
  const legacy = {
    name: 'Mira',
    is_user: false,
    is_system: false,
    send_date: '2026-01-02T00:00:00.000Z',
    mes: 'Second',
    swipes: ['First', 'Second'],
    swipe_id: 1,
    extra: {
      model: 'model-b',
      images: [{ id: 'img_active', path: '/images/img_active.png' }]
    },
    swipe_info: [
      {
        send_date: '2026-01-01T00:00:00.000Z',
        gen_started: '2026-01-01T00:00:01.000Z',
        gen_finished: '2026-01-01T00:00:02.000Z',
        extra: {
          model: 'model-a',
          speaker: { id: 'a', name: 'Alice' },
          emotions: [{ id: 'a', label: 'happy', source: 'generated' }]
        }
      },
      {
        send_date: '2026-01-02T00:00:00.000Z',
        gen_started: '2026-01-02T00:00:01.000Z',
        gen_finished: '2026-01-02T00:00:02.000Z',
        extra: {
          speaker: { id: 'b', name: 'Bob' }
        }
      }
    ]
  };
  const { message } = legacyMessageToV2(legacy);
  assert.equal(message.swipes.length, 2);
  assert.equal(message.activeSwipeId, message.swipes[1].id);
  assert.deepEqual(message.swipes[0].rounds[0].segments[0].raw, 'First');
  assert.equal(message.swipes[0].speaker.name, 'Alice');
  assert.deepEqual(message.swipes[0].generation, { model: 'model-a' });
  assert.deepEqual(message.swipes[0].extensions.emotions, [{ id: 'a', label: 'happy', source: 'generated' }]);
  assert.equal(message.swipes[0].images, undefined);
  assert.equal(message.swipes[1].speaker.name, 'Bob');
  assert.equal(message.swipes[1].generation.model, 'model-b');
  assert.equal(message.swipes[1].images[0].id, 'img_active');
  assert.notEqual(message.swipes[0].rounds[0], message.swipes[1].rounds[0]);
});

test('recovers legacy parts into rounds, inline executions, native tools, and linked images', () => {
  const legacy = {
    name: 'Mira',
    is_user: false,
    send_date: '2026-01-03T00:00:00.000Z',
    mes: 'Hello  world After.',
    extra: {
      parts: [
        { type: 'reasoning', text: 'Plan.', signature: 'sig-1' },
        { type: 'text', text: 'Hello <artifact>Body</artifact> world' },
        {
          type: 'tool',
          inline: true,
          callId: 'inline-1-1',
          name: 'artifact',
          arguments: '{"content":"Body"}',
          result: '',
          display: 'Card',
          data: { title: 'Herald' }
        },
        { type: 'text', text: ' After.' },
        { type: 'tool', callId: 'call_1', name: 'lookup', arguments: '{"q":"key"}', result: 'Found.', display: 'Found it', round: 1 },
        { type: 'text', text: 'Later <emotion>joy</emotion>.' },
        {
          type: 'tool',
          inline: true,
          callId: 'inline-2-1',
          name: 'emotion',
          arguments: '{"emotion":"joy"}',
          result: '',
          display: ''
        }
      ],
      images: [
        { id: 'img_inline', path: '/images/img_inline.png', callId: 'inline-1-1' },
        { id: 'img_tool', path: '/images/img_tool.png', callId: 'call_1' }
      ]
    },
    swipes: ['Hello  world After.'],
    swipe_id: 0,
    swipe_info: [{ extra: {} }]
  };
  let sequence = 0;
  const { message, warnings } = legacyMessageToV2(legacy, {
    idFactory: kind => `${kind}_${++sequence}`
  });
  assert.deepEqual(warnings, []);
  const swipe = message.swipes[0];
  assert.equal(swipe.unaligned, undefined);
  assert.equal(swipe.rounds.length, 2);
  const first = swipe.rounds[0];
  assert.deepEqual(first.segments.map(segment => segment.type), ['reasoning', 'text', 'text']);
  assert.equal(first.segments[0].signature, 'sig-1');
  assert.equal(first.inlineExecutions.length, 1);
  const artifact = first.inlineExecutions[0];
  assert.equal(artifact.name, 'artifact');
  assert.deepEqual(artifact.arguments, { content: 'Body' });
  assert.deepEqual(artifact.anchor, {
    start: { segmentId: first.segments[1].id, offset: 6 },
    end: { segmentId: first.segments[1].id, offset: 31 }
  });
  assert.equal(artifact.stripFromDisplay, true);
  assert.equal(artifact.stripFromHistory, false);
  assert.equal(artifact.display, 'Card');
  assert.deepEqual(artifact.data, { title: 'Herald' });
  assert.equal(artifact.status, 'ok');
  assert.deepEqual(artifact.imageIds, ['img_inline']);
  assert.equal(first.tools.length, 1);
  assert.deepEqual(first.tools[0].imageIds, ['img_tool']);
  assert.equal(first.tools[0].result, 'Found.');
  assert.equal(first.tools[0].display, 'Found it');
  assert.deepEqual(swipe.images.map(image => image.id), ['img_inline', 'img_tool']);
  assert.equal('callId' in swipe.images[0], false);
  const second = swipe.rounds[1];
  assert.equal(second.segments[0].raw, 'Later <emotion>joy</emotion>.');
  const emotion = second.inlineExecutions[0];
  assert.equal(emotion.name, 'emotion');
  assert.equal(emotion.stripFromDisplay, true);
  assert.equal(emotion.stripFromHistory, true);
  assert.ok(emotion.anchor.start.offset > 0);
});

test('marks legacy swipes unaligned when inline tool spans or token alignment cannot be recovered', () => {
  const missingSpan = legacyMessageToV2({
    name: 'Mira',
    mes: 'No tags here',
    extra: {
      parts: [
        { type: 'text', text: 'No tags here' },
        { type: 'tool', inline: true, callId: 'inline-x', name: 'artifact', arguments: '{"content":"Body"}', result: '' }
      ]
    }
  });
  assert.equal(missingSpan.message.swipes[0].inlineExecutions, undefined);
  assert.equal(missingSpan.message.swipes[0].unaligned, true);
  assert.ok(missingSpan.warnings.some(warning => warning.includes('no recoverable tag span')));

  const unaligned = legacyMessageToV2({
    name: 'Mira',
    mes: 'Hello world',
    extra: {
      logprobs: [
        { token: 'Hello', logprob: -0.1, probability: 0.9, reasoning: false },
        { token: ' there', logprob: -0.2, probability: 0.8, reasoning: false }
      ]
    }
  });
  assert.equal(unaligned.message.swipes[0].unaligned, true);
  assert.equal(unaligned.message.swipes[0].rounds[0].segments[0].tokens, undefined);
  assert.deepEqual(unaligned.warnings, []);

  const aligned = legacyMessageToV2({
    name: 'Mira',
    mes: 'Hello',
    extra: {
      reasoning: 'Plan it.',
      logprobs: [
        { token: 'Plan', logprob: -0.1, reasoning: true },
        { token: ' it.', logprob: -0.2, reasoning: true },
        { token: 'Hello', logprob: -0.3, reasoning: false }
      ]
    }
  });
  const swipe = aligned.message.swipes[0];
  assert.equal(swipe.unaligned, undefined);
  assert.deepEqual(swipe.rounds[0].segments[0].tokens.map(entry => entry.token), ['Plan', ' it.']);
  assert.deepEqual(swipe.rounds[0].segments[1].tokens.map(entry => entry.token), ['Hello']);
  assert.equal(segmentTokenRerollable(swipe.rounds[0].segments[1]), true);
  assert.equal('probability' in swipe.rounds[0].segments[1].tokens[0], false);
  assert.equal('reasoning' in swipe.rounds[0].segments[1].tokens[0], false);
});

test('converts full legacy chats with shared ids, v2 headers, and collected diagnostics', () => {
  const converted = legacyChatToV2({
    header: { user_name: 'unused', character_name: 'unused', chat_metadata: { title: 'Old chat' } },
    messages: [legacyUserMessage(), legacyAssistantMessage()]
  });
  assert.equal(converted.header.format, CHAT_FORMAT);
  assert.equal(converted.header.version, CHAT_FORMAT_VERSION);
  assert.equal(converted.header.chat_metadata.title, 'Old chat');
  assert.equal(converted.messages.length, 2);
  assert.notEqual(converted.messages[0].id, converted.messages[1].id);
  assert.equal(converted.diagnostics.length, 1);
  assert.equal(converted.diagnostics[0].messageId, converted.messages[1].id);
  const text = encodeChatV2(converted).text;
  const parsed = decodeChatText(text);
  assert.equal(parsed.format, 'v2');
  assert.equal(parsed.messages.length, 2);
});

test('exports canonical messages to legacy shape with explicit unaligned lossy markers', () => {
  const simple = messageFixture({
    id: 'msg_simple',
    swipes: [{
      id: 'sw_s',
      speaker: { id: 'mira', name: 'Mira' },
      createdAt: '2026-01-04T00:00:00.000Z',
      finishedAt: '2026-01-04T00:00:02.000Z',
      rounds: [{ segments: [textSegment('Simple reply.', { id: 'seg_s' })] }],
      generation: { model: 'm', finishReason: 'stop' },
      extensions: { emotions: [{ id: 'mira', label: 'calm' }] }
    }]
  });
  const simpleExport = exportMessageToLegacy(simple);
  assert.equal(simpleExport.lossy, false);
  assert.equal(simpleExport.message.mes, 'Simple reply.');
  assert.equal(simpleExport.message.name, 'Mira');
  assert.equal(simpleExport.message.is_user, false);
  assert.equal(simpleExport.message.is_system, false);
  assert.equal(simpleExport.message.swipes[0], 'Simple reply.');
  assert.equal(simpleExport.message.swipe_id, 0);
  assert.equal(simpleExport.message.extra.model, 'm');
  assert.equal(simpleExport.message.extra.finish_reason, 'stop');
  assert.deepEqual(simpleExport.message.extra.emotions, [{ id: 'mira', label: 'calm' }]);
  assert.equal(simpleExport.message.extra.unaligned, undefined);
  assert.equal(simpleExport.message.extra.parts, undefined);

  const complex = continuationMessageFixture();
  complex.swipes[0].rounds[0].inlineExecutions[0].stripFromDisplay = true;
  complex.swipes[0].rounds[0].segments[1].raw = '<emotion>curious</emotion>Let me look. <generate_image>rainy alley</generate_image>Then I saw it.';
  complex.swipes[0].rounds[0].segments[1].tokens = tokensFor(complex.swipes[0].rounds[0].segments[1].raw);
  const complexExport = exportMessageToLegacy(complex);
  assert.equal(complexExport.lossy, true);
  assert.equal(complexExport.message.extra.unaligned, true);
  assert.ok(complexExport.message.extra.images.length > 0);
  assert.ok(Array.isArray(complexExport.message.extra.parts));
  assert.ok(complexExport.message.swipe_info[0].extra.parts);
  assert.ok(complexExport.warnings.some(warning => warning.includes('unaligned')));
  assert.ok(!complexExport.message.mes.includes('<emotion>'));
  assert.ok(!complexExport.message.mes.includes('<generate_image>'));

  const chatExport = exportChatV2ToLegacy({ header: { format: CHAT_FORMAT, version: 2, chat_metadata: { title: 'T' } }, messages: [simple] });
  assert.equal('format' in chatExport.header, false);
  assert.equal('version' in chatExport.header, false);
  assert.equal(chatExport.header.chat_metadata.title, 'T');
  const reloaded = legacyChatToV2(chatExport);
  assert.equal(reloaded.messages[0].role, 'assistant');
  assert.equal(reloaded.messages[0].swipes[0].rounds[0].segments[0].raw, 'Simple reply.');
});

test('preserves empty input reply metadata across legacy export and import', () => {
  const message = messageFixture({
    id: 'msg_empty_input',
    swipes: [{
      id: 'sw_empty_input',
      speaker: { id: 'mira', name: 'Mira' },
      createdAt: '2026-01-04T00:00:00.000Z',
      rounds: [{ segments: [textSegment('Additional reply.', { id: 'seg_empty_input' })] }],
      generation: { model: 'm', continuation: false, emptyInput: true }
    }]
  });
  const exported = exportMessageToLegacy(message);
  assert.equal(exported.message.extra.emptyInput, true);
  assert.equal(exported.message.extra.continuation, false);
  assert.equal(exported.message.extra.legacyExtra, undefined);

  const converted = legacyMessageToV2(exported.message);
  assert.deepEqual(converted.message.swipes[0].generation, {
    model: 'm',
    continuation: false,
    emptyInput: true
  });
  assert.equal(converted.message.swipes[0].extensions?.legacyExtra, undefined);
});

test('exports message extensions and attachment images back to legacy fields', () => {
  const message = messageFixture({
    role: 'user',
    name: 'Traveler',
    swipes: [{
      id: 'sw_ext',
      speaker: { name: 'Traveler' },
      rounds: [{ segments: [textSegment('Hello.', { id: 'seg_ext' })] }]
    }],
    extensions: {
      'message-ghost': { ghosted: true },
      notes: { note: true, noteId: 'note_ext', noteStyle: 'receipt' },
      'message-guidance': { guidance: 'Keep it short.' },
      'context-compaction': { summary: true }
    },
    attachments: { images: [imageFixture({ id: 'img_upload_ext', path: '/images/img_upload_ext.png' })] }
  });
  const exported = exportMessageToLegacy(message);
  assert.equal(exported.message.extra.ghosted, true);
  assert.equal(exported.message.extra.note, true);
  assert.equal(exported.message.extra.noteId, 'note_ext');
  assert.equal(exported.message.extra.noteStyle, 'receipt');
  assert.equal(exported.message.extra.messageGuidance, 'Keep it short.');
  assert.deepEqual(exported.message.extra.contextCompaction, { summary: true });
  assert.deepEqual(exported.message.extra.images.map(image => image.id), ['img_upload_ext']);
  const reloaded = legacyMessageToV2(exported.message);
  assert.equal(reloaded.message.extensions['message-ghost'].ghosted, true);
  assert.equal(reloaded.message.extensions.notes.noteId, 'note_ext');
  assert.equal(reloaded.message.extensions['message-guidance'].guidance, 'Keep it short.');
  assert.equal(reloaded.message.extensions['context-compaction'].summary, true);
  assert.equal(reloaded.message.attachments.images[0].id, 'img_upload_ext');
});

test('round-trips a structured message through the lossy legacy projection without using it as a save bridge', () => {
  const structured = messageFixture({
    swipes: [{
      id: 'sw_struct',
      speaker: { name: 'Mira' },
      createdAt: '2026-01-05T00:00:00.000Z',
      rounds: [{
        segments: [
          reasoningSegment('Think.', { id: 'seg_r' }),
          textSegment('Before.', { id: 'seg_a' }),
          textSegment('After.', { id: 'seg_b' })
        ],
        tools: [toolFixture({ callId: 'call_9', name: 'lookup', arguments: '{"q":1}', result: 'Result.' })]
      }]
    }],
    images: []
  });
  const exported = exportMessageToLegacy(structured);
  assert.equal(exported.lossy, false);
  assert.equal(exported.message.mes, 'Before.After.');
  const reloaded = legacyMessageToV2(exported.message);
  const swipe = reloaded.message.swipes[0];
  assert.equal(swipe.rounds[0].segments[0].type, 'reasoning');
  assert.equal(swipe.rounds[0].segments[1].raw, 'Before.');
  assert.equal(swipe.rounds[0].segments[2].raw, 'After.');
  assert.equal(swipe.rounds[0].tools[0].callId, 'call_9');
  assert.equal(swipe.rounds[0].tools[0].result, 'Result.');
});

test('legacy image records preserve fields and serialize through canonical images', () => {
  const legacy = legacyMessageToV2({
    name: 'Mira',
    mes: 'Image attached.',
    extra: {
      images: [imageFixture({ id: 'img_keep', path: '/images/img_keep.png', prompt: 'lantern', profile: 'square' })]
    }
  });
  const image = legacy.message.swipes[0].images[0];
  assert.equal(image.id, 'img_keep');
  assert.equal(image.prompt, 'lantern');
  assert.equal(image.profile, 'square');
  assert.equal(legacy.message.attachments, undefined);
});
