import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSandboxHtml, setup } from '../extensions/tool-js/client.js';

test('builds a sandboxed document with no network access', () => {
  const html = createSandboxHtml('return 1;', 'run-1');
  assert.ok(html.includes("default-src 'none'"));
  assert.ok(html.includes('worker-src blob:'));
  assert.ok(html.includes('run-1'));
  assert.ok(html.includes('return 1;'));
});

test('escapes source so it cannot close the sandbox script', () => {
  const html = createSandboxHtml('return "</script><script>alert(1)</script>";', 'run-2');
  assert.equal(html.match(/<\/script>/g).length, 1);
  assert.equal(html.includes('</script><script>alert'), false);
  assert.ok(html.includes('\u003c/script'));
});

test('registers the JavaScript sandbox tool', () => {
  let tool = null;
  setup({
    tools: {
      register(value) {
        tool = value;
        return () => {};
      }
    }
  });
  assert.equal(tool.id, 'js');
  assert.equal(tool.name, 'js');
  assert.equal(tool.hidden, true);
  assert.match(tool.description, /worker/);
  assert.match(tool.description, /5 seconds/);
});
