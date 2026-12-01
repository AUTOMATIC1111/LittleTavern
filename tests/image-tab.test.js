import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aspectRatioPair, cleanImagePrompt, imageTabPromptRequestOptions } from '../public/components/image-tab.js';

const inlineTools = [
  {
    name: 'generate_image',
    parameters: {
      type: 'object',
      properties: { prompt: { type: 'string' } },
      required: ['prompt']
    }
  },
  {
    name: 'set_background',
    parameters: {
      type: 'object',
      properties: { scene: { type: 'string' } },
      required: ['scene']
    }
  }
];

test('reuses generation tools for the image prompt request', () => {
  const tools = [{
    type: 'function',
    function: {
      name: 'lookup',
      description: 'Look up a record.',
      parameters: { type: 'object', properties: {}, additionalProperties: false }
    }
  }];
  const options = imageTabPromptRequestOptions({ tools }, { name: 'tavern' });
  assert.deepEqual(options.tools, tools);
  assert.equal(options.tool_choice, 'none');
});

test('omits tools when none are enabled', () => {
  const options = imageTabPromptRequestOptions({ tools: [] }, { name: 'tavern' });
  assert.equal('tools' in options, false);
  assert.equal('tool_choice' in options, false);
});

test('extracts the prompt from an inline image tool response', () => {
  assert.equal(
    cleanImagePrompt('<generate_image>{"prompt":"A moonlit forest, soft fog"}</generate_image>', inlineTools),
    'A moonlit forest, soft fog'
  );
  assert.equal(
    cleanImagePrompt('<generate_image>A moonlit forest</generate_image>', inlineTools),
    'A moonlit forest'
  );
  assert.equal(
    cleanImagePrompt('Here it is: <generate_image>{"prompt":"A moonlit forest"}</generate_image>', inlineTools),
    'A moonlit forest'
  );
  assert.equal(
    cleanImagePrompt('<set_background>{"scene":"An old library"}</set_background>', inlineTools),
    'An old library'
  );
  assert.equal(
    cleanImagePrompt('```\n<generate_image>{"prompt":"A moonlit forest"}</generate_image>\n```', inlineTools),
    'A moonlit forest'
  );
});

test('parses aspect ratio labels for the preview canvas', () => {
  assert.deepEqual(aspectRatioPair('16:9'), { width: 16, height: 9 });
  assert.deepEqual(aspectRatioPair(' 2.5 : 1 '), { width: 2.5, height: 1 });
  assert.equal(aspectRatioPair('wide'), null);
  assert.equal(aspectRatioPair('0:9'), null);
  assert.equal(aspectRatioPair(''), null);
});

test('keeps plain image prompts cleaned as before', () => {
  assert.equal(
    cleanImagePrompt('  Prompt: "A cozy tavern."  ', inlineTools),
    'A cozy tavern.'
  );
  assert.equal(
    cleanImagePrompt('A scene with <unknown>tags</unknown> stays.', inlineTools),
    'A scene with <unknown>tags</unknown> stays.'
  );
});

