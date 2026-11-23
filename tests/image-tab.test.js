import { test } from 'node:test';
import assert from 'node:assert/strict';
import { imageTabPromptRequestOptions } from '../public/components/image-tab.js';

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
