import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  InlineToolRunner,
  generateInlineToolDefinitions,
  inlineMacroPlaceholder,
  parseInlineToolCalls,
  splitTrailingInlineTool,
  syncInlineToolParts,
  visibleInlineToolText
} from '../public/inline-tools.js';
import { DEFAULT_MACRO_DEFINITIONS_MESSAGE, DEFAULT_MACRO_MESSAGE } from '../public/context.js';

test('parses named inline macro tags and skips fenced or unknown tags', () => {
  const text = `Before <background>{"scene":"forest"}</background> after.

\`\`\`
<background>{"scene":"code"}</background>
\`\`\`

<unknown>{"value":1}</unknown>
<end_chat></end_chat>`;
  const calls = parseInlineToolCalls(text, ['background', 'end_chat']);
  assert.deepEqual(calls.map(call => [call.name, call.arguments]), [
    ['background', { scene: 'forest' }],
    ['end_chat', {}]
  ]);
});

test('does not split on a closing tag inside a JSON string', () => {
  const text = '<log_event>{"summary":"closing </log_event> inside","tags":[],"importance":1}</log_event>';
  const calls = parseInlineToolCalls(text, ['log_event']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].arguments.summary, 'closing </log_event> inside');
});

test('parses bare one-value macros and canonicalizes them with the JSON form', () => {
  const tools = [{
    name: 'rename',
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  }];
  const bare = parseInlineToolCalls('A <rename>Aria</rename> B', tools);
  const json = parseInlineToolCalls('A <rename>{"name":"Aria"}</rename> B', tools);
  assert.deepEqual(bare[0].arguments, { name: 'Aria' });
  assert.deepEqual(json[0].arguments, { name: 'Aria' });
  assert.equal(visibleInlineToolText('A <rename>Aria</rename> B', tools), 'A  B');

  const optional = [{ name: 'end_chat', parameters: { properties: { reason: { type: 'string' } } } }];
  assert.deepEqual(parseInlineToolCalls('<end_chat>done</end_chat>', optional)[0].arguments, { reason: 'done' });
  assert.deepEqual(parseInlineToolCalls('<end_chat></end_chat>', optional)[0].arguments, {});

  const numeric = [{ name: 'set_count', parameters: { properties: { value: { type: 'integer' } } } }];
  assert.deepEqual(parseInlineToolCalls('<set_count>5</set_count>', numeric)[0].arguments, { value: 5 });

  const multi = [{ name: 'move', parameters: { properties: { x: { type: 'integer' }, y: { type: 'integer' } } } }];
  assert.equal(parseInlineToolCalls('<move>5</move>', multi).length, 0);
  assert.deepEqual(parseInlineToolCalls('<move>{"x":5,"y":6}</move>', multi)[0].arguments, { x: 5, y: 6 });
});

test('applies block breaks only for tools that request them', () => {
  const tools = [{
    name: 'break',
    blockBreak: true,
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  }];
  assert.equal(visibleInlineToolText('Hello <break>Bob</break> world', tools), 'Hello\nworld');
  assert.equal(visibleInlineToolText('<break>Bob</break> Hello', tools), 'Hello');
  assert.equal(visibleInlineToolText('Hello <break>Bob</break>world', tools), 'Hello\nworld');
  assert.equal(visibleInlineToolText('Hello <break>Bob</break>', tools), 'Hello');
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

test('shows an unfinished inline macro once the reply is final', () => {
  const tools = [{
    name: 'note',
    inline: true,
    parameters: { type: 'object', properties: { text: { type: 'string' } } }
  }];
  assert.equal(visibleInlineToolText('One <note>{"text"', tools), 'One ');
  assert.equal(visibleInlineToolText('One <note>{"text"', tools, { final: true }), 'One <note>{"text"');
  assert.equal(
    visibleInlineToolText('One <note>{"text":"hi"}</note> two <note>{"text"', tools, { final: true }),
    'One  two <note>{"text"'
  );
});

test('splits a trailing unfinished inline macro from the text before it', () => {
  const tools = [{
    name: 'artifact',
    inline: true,
    blockBreak: true,
    parameters: { type: 'object', properties: { content: { type: 'string' } } }
  }];
  assert.deepEqual(splitTrailingInlineTool('Lead <artifact>one</artifact>\n\n<artifact>\ntwo', tools), {
    text: 'Lead <artifact>one</artifact>\n\n',
    tail: '<artifact>\ntwo'
  });
  assert.deepEqual(splitTrailingInlineTool('Lead <', tools), { text: 'Lead ', tail: '<' });
  assert.deepEqual(splitTrailingInlineTool('Lead <artifact>one</artifact>', tools), {
    text: 'Lead <artifact>one</artifact>',
    tail: ''
  });
  assert.deepEqual(splitTrailingInlineTool('Lead plain', tools), { text: 'Lead plain', tail: '' });
});

test('builds placeholder macro examples for fallback descriptions', () => {
  assert.equal(inlineMacroPlaceholder({ name: 'speaker', parameters: { properties: { name: { type: 'string' } } } }), '<speaker>NAME</speaker>');
  assert.equal(inlineMacroPlaceholder({ name: 'move', parameters: { properties: { x: { type: 'integer' }, y: { type: 'integer' } } } }), '<move>{"x":"X","y":"Y"}</move>');
  assert.equal(inlineMacroPlaceholder({ name: 'end_chat', parameters: { properties: {} } }), '<end_chat></end_chat>');
});

test('generates macro definitions only for inline tools', () => {
  const text = generateInlineToolDefinitions([
    {
      name: 'background',
      inline: true,
      description: 'Change the background.',
      parameters: { type: 'object', properties: { scene: { type: 'string' } }, required: ['scene'] }
    },
    {
      name: 'lookup',
      description: 'Not inline.',
      parameters: { type: 'object', properties: {} }
    },
    {
      name: 'move',
      inline: true,
      description: 'Move somewhere.',
      parameters: { type: 'object', properties: { x: { type: 'integer' }, y: { type: 'integer' } }, required: ['x', 'y'] }
    },
    {
      name: 'end_chat',
      inline: true,
      description: 'End the chat.',
      parameters: { type: 'object', properties: {} }
    }
  ], { functionTools: true });
  assert.match(text, /A macro is a plain text tag/);
  assert.match(text, /Write exactly like this:\n<end_chat><\/end_chat>/);
  assert.match(text, /<background>example<\/background>/);
  assert.match(text, /<move>\{"x":0,"y":0\}<\/move>/);
  assert.match(text, /<end_chat><\/end_chat>/);
  assert.match(text, /Write each macro directly in your reply text in the form its example shows/);
  assert.match(text, /Prefer the inline macro form over the fallback function form/);
  assert.match(text, /All other tools cannot be used as macros because their results must be returned to you\. Call them as tools\./);
  assert.match(text, /background: Change the background\./);
  assert.match(text, /move: Move somewhere\.\nExample: <move>\{"x":0,"y":0\}<\/move>/);
  assert.doesNotMatch(text, /Arguments:/);
  assert.doesNotMatch(text, /lookup/);
});

test('uses a tool-provided inline example when present', () => {
  const example = '<artifact>\nreceipt: thermal\n# DINER\nCoffee\nfooter: Bye\n</artifact>';
  const text = generateInlineToolDefinitions([
    {
      name: 'artifact',
      inline: true,
      inlineExample: example,
      description: 'Place an artifact.',
      parameters: { type: 'object', properties: { content: { type: 'string' } } }
    }
  ], { functionTools: false });
  assert.equal(text.split(example).length - 1, 2);
  assert.ok(text.includes(`Example: ${example}`));
  assert.doesNotMatch(text, /<artifact>example<\/artifact>/);
});

test('wraps the macro definitions block and each single macro', () => {
  const text = generateInlineToolDefinitions([
    {
      name: 'note',
      inline: true,
      description: 'Write a note.',
      parameters: { type: 'object', properties: { text: { type: 'string' } } }
    }
  ], {
    functionTools: false,
    macroDefinitions: { before: '<Macros>\nCustom intro.\n\nWrite exactly like this:\n{{macro_example}}\n\n', after: '\n</Macros>' },
    macroMessage: { before: '<Macro>\n', after: '\n</Macro>\n' }
  });

  assert.match(text, /^<Macros>\nCustom intro\.\n\nWrite exactly like this:\n<note>example<\/note>\n\n<Macro>\nnote: Write a note\.\nExample: <note>example<\/note>\n<\/Macro>/);
  assert.doesNotMatch(text, /Arguments:/);
  assert.equal(text.match(/Write exactly like this:/g).length, 1);
  assert.doesNotMatch(text, /You can include scene macros/);
  assert.match(text, /\n<\/Macro>\n\n<\/Macros>$/);
});

test('keeps the leading tool example when the custom preamble omits macro_example', () => {
  const text = generateInlineToolDefinitions([
    {
      name: 'note',
      inline: true,
      description: 'Write a note.',
      parameters: { type: 'object', properties: { text: { type: 'string' } } }
    }
  ], {
    functionTools: false,
    macroDefinitions: { before: '<Macros>\nCustom intro without a placeholder.\n\n', after: '\n</Macros>' }
  });

  assert.match(text, /note: Write a note\.\nExample: <note>example<\/note>\n/);
  assert.doesNotMatch(text, /Arguments:/);
  assert.doesNotMatch(text, /\{\{macro_example\}\}/);
});

test('uses the full configurable preamble and adapts it when no function tools exist', () => {
  const tools = [{
    name: 'note',
    inline: true,
    description: 'Write a note.',
    parameters: { type: 'object', properties: { text: { type: 'string' } } }
  }];
  const withFunctions = generateInlineToolDefinitions(tools, {
    functionTools: true,
    macroDefinitions: DEFAULT_MACRO_DEFINITIONS_MESSAGE,
    macroMessage: DEFAULT_MACRO_MESSAGE
  });
  assert.match(withFunctions, /Write exactly like this:\n<note>example<\/note>/);
  assert.match(withFunctions, /Prefer the inline macro form over the fallback function form\./);
  assert.match(withFunctions, /All other tools cannot be used as macros because their results must be returned to you\. Call them as tools\./);
  assert.doesNotMatch(withFunctions, /\{\{macro_example\}\}/);
  assert.doesNotMatch(withFunctions, /\{"key":value\}/);
  assert.doesNotMatch(withFunctions, /Arguments:/);

  const withoutFunctions = generateInlineToolDefinitions(tools, {
    functionTools: false,
    macroDefinitions: DEFAULT_MACRO_DEFINITIONS_MESSAGE,
    macroMessage: DEFAULT_MACRO_MESSAGE
  });
  assert.match(withoutFunctions, /Do not call a function for these macros\./);
  assert.doesNotMatch(withoutFunctions, /fallback function form/);
  assert.doesNotMatch(withoutFunctions, /cannot be used as macros/);
});

test('does not mention fallback function calls when no function tools exist', () => {
  const text = generateInlineToolDefinitions([
    {
      name: 'background',
      inline: true,
      description: 'Change the background.',
      parameters: { type: 'object', properties: { scene: { type: 'string' } }, required: ['scene'] }
    }
  ], { functionTools: false });
  assert.match(text, /Do not call a function for these macros\./);
  assert.doesNotMatch(text, /fallback function form/);
  assert.doesNotMatch(text, /function API/);
  assert.doesNotMatch(text, /cannot be used as macros/);
  assert.doesNotMatch(text, /\{"key":value\}/);
  assert.doesNotMatch(text, /Arguments:/);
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

test('runs bare one-value inline macros', async () => {
  const executions = [];
  const runner = new InlineToolRunner({
    tools: [{
      id: 'speaker',
      name: 'speaker',
      inline: true,
      parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
      execute(args) {
        executions.push(args);
        return { content: 'ok', display: 'ok' };
      }
    }]
  });

  runner.push('Hello <speaker>Aria</speaker>');
  await runner.drain();

  assert.deepEqual(executions, [{ name: 'Aria' }]);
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

test('syncs bare macro text to canonical JSON arguments', () => {
  const tools = [{
    id: 'speaker',
    name: 'speaker',
    inline: true,
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
    preview(args) {
      return `said ${args.name}`;
    }
  }];
  const parts = [{ type: 'text', text: 'Hi <speaker>Aria</speaker>' }];

  const next = syncInlineToolParts(parts, tools);
  const inline = next.find(part => part.type === 'tool');
  assert.equal(inline.arguments, '{"name":"Aria"}');
  assert.equal(inline.result, 'said Aria');
});

test('keeps extra fields on inline tool parts matched back to text', () => {
  const tools = [{
    name: 'rename',
    inline: true,
    parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] }
  }];
  const parts = [
    { type: 'text', text: '<rename>{"name":"Aria"}</rename>' },
    {
      type: 'tool',
      inline: true,
      name: 'rename',
      callId: 'inline-0-1',
      arguments: '{"name":"Aria"}',
      artifactSkin: 'receipt-burnt',
      result: '',
      display: '',
      error: ''
    }
  ];

  const inline = syncInlineToolParts(parts, tools).find(part => part.type === 'tool');
  assert.equal(inline.artifactSkin, 'receipt-burnt');
  assert.equal(inline.callId, 'inline-0-1');
});

test('marks hidden inline tool parts from the tool definition', () => {
  const tools = [{
    name: 'emotion',
    inline: true,
    hidden: true,
    parameters: {
      type: 'object',
      properties: { emotion: { type: 'string' } },
      required: ['emotion']
    }
  }];

  const added = syncInlineToolParts([
    { type: 'text', text: '<emotion>joy</emotion>' }
  ], tools).find(part => part.type === 'tool');
  assert.equal(added.hidden, true);

  const matched = syncInlineToolParts([
    { type: 'text', text: '<emotion>joy</emotion>' },
    {
      type: 'tool',
      inline: true,
      name: 'emotion',
      callId: 'inline-0-1',
      arguments: '{"emotion":"joy"}',
      result: '',
      display: '',
      error: ''
    }
  ], tools).find(part => part.type === 'tool');
  assert.equal(matched.hidden, true);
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
