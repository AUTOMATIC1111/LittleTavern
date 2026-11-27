import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { answerQuestion, normalizeAsk, resolveStyle, setup } from '../extensions/tool-ask/client.js';
import handleAskServer from '../extensions/tool-ask/server.js';

function registerTool() {
  let tool = null;
  const dispose = setup({
    tools: {
      register(value) {
        tool = value;
        return () => {};
      }
    }
  });
  return { tool, dispose };
}

test('registers a waiting ask tool', () => {
  const { tool, dispose } = registerTool();
  try {
    assert.equal(tool.name, 'ask');
    assert.notEqual(tool.inline, true);
    assert.ok(tool.pendingLabel);
    assert.ok(tool.component);
    assert.deepEqual(tool.parameters.required, ['question', 'options']);
    assert.equal(Object.keys(tool.parameters.properties)[0], 'style');
    assert.match(tool.parameters.properties.style.description, /testpaper/);
    assert.match(tool.parameters.properties.style.description, /digitalform/);
    assert.equal(typeof tool.execute, 'function');
  } finally {
    dispose();
  }
});

test('normalizes the question, options, and timeout', () => {
  assert.deepEqual(normalizeAsk({
    question: '  Open the door?  ',
    options: [' Yes ', 'Yes', 'No', '', 'Maybe'],
    timeout: '5'
  }), {
    question: 'Open the door?',
    options: ['Yes', 'No', 'Maybe'],
    timeoutSeconds: 5
  });

  assert.deepEqual(normalizeAsk({ question: 'Stay?', options: ['Stay'], timeout: -3 }), {
    question: 'Stay?',
    options: ['Stay'],
    timeoutSeconds: 0
  });

  assert.throws(() => normalizeAsk({ question: '', options: ['Yes'] }), /question/);
  assert.throws(() => normalizeAsk({ question: 'Well?', options: [] }), /option/);
});

test('resolves with the clicked option', async () => {
  const { tool, dispose } = registerTool();
  try {
    const promise = tool.execute(
      { question: 'Open the door?', options: ['Yes', 'No'], timeout: 10 },
      { callId: 'call-answer' }
    );

    assert.equal(answerQuestion('call-answer', 'Maybe'), false);
    assert.equal(answerQuestion('call-answer', 'Yes'), true);

    const result = await promise;
    assert.equal(result.content, 'User answered: Yes');
    assert.equal(result.display, 'You chose: Yes');
    assert.deepEqual(result.data.options, ['Yes', 'No']);
    assert.equal(result.data.answer, 'Yes');
    assert.equal(result.data.timedOut, false);
    assert.equal(result.data.canceled, false);
    assert.equal(result.data.timeout, 10);
    assert.equal(result.data.style, 'default');
    assert.ok(result.data.remainingSeconds > 0);
    assert.ok(result.data.progress > 0 && result.data.progress <= 1);
    assert.equal(answerQuestion('call-answer', 'No'), false);
  } finally {
    dispose();
  }
});

test('reports a timeout to the model', async () => {
  const { tool, dispose } = registerTool();
  try {
    const result = await tool.execute(
      { question: 'Are you there?', options: ['Yes'], timeout: 0.05 },
      { callId: 'call-timeout' }
    );

    assert.match(result.content, /did not answer within/);
    assert.equal(result.data.timedOut, true);
    assert.equal(result.data.answer, '');
    assert.equal(result.data.remainingSeconds, 0);
    assert.equal(result.data.progress, 0);
  } finally {
    dispose();
  }
});

test('resolves as canceled when generation is aborted', async () => {
  const { tool, dispose } = registerTool();
  try {
    const controller = new AbortController();
    const promise = tool.execute(
      { question: 'Do it?', options: ['Yes', 'No'], timeout: 10 },
      { callId: 'call-abort', signal: controller.signal }
    );
    controller.abort();

    const result = await promise;
    assert.equal(result.content, 'Question canceled by the user.');
    assert.equal(result.data.canceled, true);
    assert.ok(result.data.remainingSeconds > 0);
    assert.ok(result.data.progress > 0 && result.data.progress <= 1);
    assert.equal(answerQuestion('call-abort', 'Yes'), false);
  } finally {
    dispose();
  }
});

test('resolves style names and tolerates typos', () => {
  assert.equal(resolveStyle('testpaper'), 'testpaper');
  assert.equal(resolveStyle('Testpapre'), 'testpaper');
  assert.equal(resolveStyle('flight deck'), 'flightdeck');
  assert.equal(resolveStyle('neon-80s'), 'neon80s');
  assert.equal(resolveStyle('win-95'), 'win95');
  assert.equal(resolveStyle('winemen'), 'winemenu');
  assert.equal(resolveStyle('from'), 'form');
  assert.equal(resolveStyle('mass effect'), 'masseffect');
  assert.equal(resolveStyle('folk horror'), 'folkhorror');
  assert.equal(resolveStyle('atomic 50s'), 'atomic50s');
  assert.equal(resolveStyle('VN'), 'vn');
  assert.equal(resolveStyle('nonsense'), null);
  assert.equal(resolveStyle(''), null);
});

test('records the requested style on the tool result', async () => {
  const { tool, dispose } = registerTool();
  try {
    const promise = tool.execute(
      { style: 'testpapre', question: 'Open the door?', options: ['Yes', 'No'], timeout: 10 },
      { callId: 'call-style' }
    );
    assert.equal(answerQuestion('call-style', 'No'), true);
    const result = await promise;
    assert.equal(result.data.style, 'testpaper');
    assert.equal(result.data.answer, 'No');
  } finally {
    dispose();
  }
});

test('serves font assets through the extension route', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ask-font-'));
  const file = path.join(directory, 'font-test.woff2');
  await fs.writeFile(file, Buffer.from('font'));
  try {
    const result = await handleAskServer({
      method: 'GET',
      path: '/font/font-test.woff2',
      asset: async name => {
        assert.equal(name, 'font-test.woff2');
        return file;
      }
    });
    assert.equal(result.status, 200);
    assert.equal(result.headers['Content-Type'], 'font/woff2');
    assert.equal(result.body.toString(), 'font');

    const missing = await handleAskServer({
      method: 'GET',
      path: '/font/',
      asset: async () => file
    });
    assert.equal(missing.status, 404);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('falls back to the default style for unknown names', async () => {
  const { tool, dispose } = registerTool();
  try {
    const promise = tool.execute(
      { style: 'nonsense', question: 'Open the door?', options: ['Yes', 'No'], timeout: 10 },
      { callId: 'call-default-style' }
    );
    assert.equal(answerQuestion('call-default-style', 'Yes'), true);
    const result = await promise;
    assert.equal(result.data.style, 'default');
  } finally {
    dispose();
  }
});
