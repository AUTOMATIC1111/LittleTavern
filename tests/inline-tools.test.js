import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InlineToolRunner,
  generateInlineToolDefinitions,
  parseInlineToolCalls,
  syncInlineToolParts,
  visibleInlineToolText
} from '../public/inline-tools.js';

test('parses named inline macro tags and skips fenced or unknown tags', () => {
  const text = `Before <set_background>{"scene":"forest"}</set_background> after.

\`\`\`
<set_background>{"scene":"code"}</set_background>
\`\`\`

<unknown>{"value":1}</unknown>
<end_chat></end_chat>`;
  const calls = parseInlineToolCalls(text, ['set_background', 'end_chat']);
  assert.deepEqual(calls.map(call => [call.name, call.arguments]), [
    ['set_background', { scene: 'forest' }],
    ['end_chat', {}]
  ]);
});

test('does not split on a closing tag inside a JSON string', () => {
  const text = '<log_event>{"summary":"closing </log_event> inside","tags":[],"importance":1}</log_event>';
  const calls = parseInlineToolCalls(text, ['log_event']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].arguments.summary, 'closing </log_event> inside');
});

test('keeps incomplete or unknown inline tags out of visible text only when known', () => {
  const complete = 'One <note>{"text":"hi"}</note> two.';
  assert.equal(visibleInlineToolText(complete, ['note']), 'One  two.');

  const fenced = '```\n<note>{"text":"hi"}</note>\n```';
  assert.equal(visibleInlineToolText(fenced, ['note']), fenced);

  const unknown = 'One <other>{"text":"hi"}</other> two.';
  assert.equal(visibleInlineToolText(unknown, ['note']), unknown);

  const partial = 'One <note>{"text"';
  assert.equal(visibleInlineToolText(partial, ['note']), 'One ');
});

test('generates macro definitions only for inline tools', () => {
  const text = generateInlineToolDefinitions([
    {
      name: 'set_background',
      inline: true,
      description: 'Change the background.',
      parameters: { type: 'object', properties: { scene: { type: 'string' } }, required: ['scene'] }
    },
    {
      name: 'lookup',
      description: 'Not inline.',
      parameters: { type: 'object', properties: {} }
    }
  ]);
  assert.match(text, /A macro is a plain text tag/);
  assert.match(text, /<set_background>\{"scene":"example"\}<\/set_background>/);
  assert.match(text, /Prefer the inline macro form over the fallback function form/);
  assert.match(text, /set_background: Change the background\./);
  assert.doesNotMatch(text, /lookup/);
});

test('runs inline tools immediately and keeps the call out of execution order', async () => {
  const executions = [];
  const parts = [];
  const runner = new InlineToolRunner({
    tools: [{
      id: 'note',
      name: 'note',
      inline: true,
      execute(args) {
        executions.push(args);
        return { content: 'not sent', display: 'shown' };
      }
    }],
    onPart(part) {
      parts.push(part);
    }
  });

  runner.push('Hello <note>{"text":"wave"}</note>');
  await runner.drain();

  assert.deepEqual(executions, [{ text: 'wave' }]);
  assert.equal(parts[0].pending, true);
  assert.equal(parts[1].pending, undefined);
  assert.equal(parts[1].inline, true);
  assert.equal(parts[1].result, 'not sent');
  assert.equal(parts[1].display, 'shown');
});

test('serializes the same tool but runs different tools in parallel', async () => {
  const order = [];
  const same = [];
  let release;
  const gate = new Promise(resolve => {
    release = resolve;
  });
  let started = 0;
  const makeTool = name => ({
    id: name,
    name,
    inline: true,
    async execute() {
      started += 1;
      order.push(`${name}-start`);
      if (started === 2) release();
      await gate;
      order.push(`${name}-end`);
    }
  });
  const runner = new InlineToolRunner({
    tools: [makeTool('a'), makeTool('b')]
  });

  runner.push('<a>{}</a><b>{}</b>');
  await runner.drain();
  assert.deepEqual(order.slice(0, 2).sort(), ['a-start', 'b-start']);

  const serial = new InlineToolRunner({
    tools: [{
      id: 'slow',
      name: 'slow',
      inline: true,
      async execute(args) {
        same.push(`start-${args.n}`);
        await new Promise(resolve => setTimeout(resolve, 1));
        same.push(`end-${args.n}`);
      }
    }]
  });
  serial.push('<slow>{"n":1}</slow><slow>{"n":2}</slow>');
  await serial.drain();
  assert.deepEqual(same, ['start-1', 'end-1', 'start-2', 'end-2']);
});

test('rebuilds inline tool parts from edited macro text and previews changed arguments', () => {
  const tools = [{
    id: 'set_stat',
    name: 'set_stat',
    inline: true,
    preview(args) {
      return { content: `${args.emoji} ${args.value}`, display: '' };
    }
  }];
  const parts = [
    {
      type: 'text',
      text: 'Before <set_stat>{"emoji":"✨","value":"27/100"}</set_stat>\n\nasdasd\n\n<set_stat>{"emoji":"❤️","value":"4/5"}</set_stat> after'
    },
    {
      type: 'tool',
      inline: true,
      callId: 'inline-7-1',
      name: 'set_stat',
      arguments: '{"emoji":"✨","value":"25/100"}',
      result: '✨ 25/100',
      display: '',
      error: ''
    },
    {
      type: 'tool',
      inline: true,
      callId: 'inline-60-2',
      name: 'set_stat',
      arguments: '{"emoji":"❤️","value":"4/5"}',
      result: '❤️ 4/5',
      display: '',
      error: ''
    }
  ];

  const next = syncInlineToolParts(parts, tools);
  assert.equal(next[0].type, 'text');
  const inline = next.filter(part => part.type === 'tool');
  assert.equal(inline.length, 2);
  assert.equal(inline[0].arguments, '{"emoji":"✨","value":"27/100"}');
  assert.equal(inline[0].result, '✨ 27/100');
  assert.equal(inline[0].callId, 'inline-7-1');
  assert.equal(inline[1].arguments, '{"emoji":"❤️","value":"4/5"}');
  assert.equal(inline[1].result, '❤️ 4/5');
  assert.equal(inline[1].callId, 'inline-60-2');
});

test('drops removed inline macros and creates previews for added ones', () => {
  const tools = [{
    id: 'note',
    name: 'note',
    inline: true,
    preview(args) {
      return `note ${args.text}`;
    }
  }];
  const parts = [
    { type: 'text', text: 'One <note>{"text":"added"}</note>' },
    {
      type: 'tool',
      inline: true,
      callId: 'inline-old',
      name: 'note',
      arguments: '{"text":"removed"}',
      result: 'note removed',
      display: 'note removed',
      error: ''
    }
  ];

  const next = syncInlineToolParts(parts, tools);
  const inline = next.filter(part => part.type === 'tool');
  assert.equal(inline.length, 1);
  assert.equal(inline[0].callId.startsWith('inline-'), true);
  assert.equal(inline[0].arguments, '{"text":"added"}');
  assert.equal(inline[0].result, 'note added');
});

test('resets fence state at tool boundaries', async () => {
  const executions = [];
  const runner = new InlineToolRunner({
    tools: [{
      id: 'note',
      name: 'note',
      inline: true,
      execute(args) {
        executions.push(args);
        return 'ok';
      }
    }]
  });

  runner.push('```\n<note>{"text":"fenced"}</note>\nmore');
  runner.markBoundary();
  runner.push(' outside <note>{"text":"outside"}</note>');
  await runner.drain();

  assert.deepEqual(executions, [{ text: 'outside' }]);
});
