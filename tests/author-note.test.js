import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTHOR_NOTE_MAX_DEPTH,
  authorNoteFromCard,
  authorNoteText,
  depthPromptFromAuthorNote,
  normalizeAuthorNote,
  normalizeDepthPrompt
} from '../public/author-note.js';

test('normalizes author note text, depth, role, and enablement', () => {
  assert.deepEqual(normalizeAuthorNote(null), {
    enabled: true,
    text: '',
    depth: 4,
    role: 'system'
  });
  assert.deepEqual(normalizeAuthorNote({ prompt: 'Stay tense.', depth: '7', role: 'assistant', enabled: false }), {
    enabled: false,
    text: 'Stay tense.',
    depth: 7,
    role: 'assistant'
  });
  assert.equal(normalizeAuthorNote({ depth: -5 }).depth, 0);
  assert.equal(normalizeAuthorNote({ depth: 99999 }).depth, AUTHOR_NOTE_MAX_DEPTH);
  assert.equal(normalizeAuthorNote({ role: 'tool' }).role, 'system');
});

test('reads and writes the SillyTavern depth prompt extension', () => {
  assert.deepEqual(normalizeDepthPrompt({ prompt: 'Tone.', depth: 2, role: 'user' }), {
    prompt: 'Tone.',
    depth: 2,
    role: 'user'
  });
  assert.equal(normalizeDepthPrompt(null), null);
  assert.deepEqual(depthPromptFromAuthorNote({ text: 'Tone.', depth: 2, role: 'user' }), {
    prompt: 'Tone.',
    depth: 2,
    role: 'user'
  });
  assert.deepEqual(authorNoteFromCard({
    extensions: { depth_prompt: { prompt: 'Tone.', depth: '3', role: 'assistant' } }
  }), {
    enabled: true,
    text: 'Tone.',
    depth: 3,
    role: 'assistant'
  });
  assert.deepEqual(authorNoteFromCard({
    authorNote: { text: 'Client note.', depth: 5, role: 'user' }
  }), {
    enabled: true,
    text: 'Client note.',
    depth: 5,
    role: 'user'
  });
  assert.equal(authorNoteFromCard({ extensions: {} }), null);
});

test('reports whether a note will be sent', () => {
  assert.equal(authorNoteText({ enabled: true, text: '  Hi  ' }), '  Hi  ');
  assert.equal(authorNoteText({ enabled: false, text: 'Hi' }), '');
  assert.equal(authorNoteText({ enabled: true, text: '   ' }), '');
});
