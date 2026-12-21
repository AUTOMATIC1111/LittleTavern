import { normalizeToolOutput } from './chat-messages.js';
import { parameterEntries, scanInlineTags } from './inline-parser.js';

function exampleValue(schema) {
  const type = schema?.type;
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'array') return [];
  if (type === 'object') return {};
  return 'example';
}

function exampleArguments(tool) {
  const entries = parameterEntries(tool);
  if (entries.length === 0) return '{}';
  const value = {};
  for (const [key, schema] of entries) value[key] = exampleValue(schema);
  return JSON.stringify(value);
}

function exampleBareValue(schema) {
  const value = exampleValue(schema);
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function macroExample(tool) {
  if (typeof tool.inlineExample === 'string' && tool.inlineExample.trim()) return tool.inlineExample.trim();
  const entries = parameterEntries(tool);
  if (entries.length === 0) return `<${tool.name}></${tool.name}>`;
  if (entries.length === 1) return `<${tool.name}>${exampleBareValue(entries[0][1])}</${tool.name}>`;
  return `<${tool.name}>${exampleArguments(tool)}</${tool.name}>`;
}

export function inlineMacroPlaceholder(tool) {
  const entries = parameterEntries(tool);
  if (entries.length === 0) return `<${tool.name}></${tool.name}>`;
  if (entries.length === 1) return `<${tool.name}>${entries[0][0].toUpperCase()}</${tool.name}>`;
  const value = {};
  for (const [key] of entries) value[key] = key.toUpperCase();
  return `<${tool.name}>${JSON.stringify(value)}</${tool.name}>`;
}

export function generateInlineToolDefinitions(tools, options = {}) {
  const inlineTools = (Array.isArray(tools) ? tools : [])
    .filter(tool => tool?.inline === true && typeof tool.name === 'string' && tool.name)
    .sort((left, right) => left.name.localeCompare(right.name));
  if (inlineTools.length === 0) return '';
  const functionTools = options.functionTools === true;
  const macroDefinitions = options.macroDefinitions && typeof options.macroDefinitions === 'object'
    ? options.macroDefinitions
    : null;
  const macroMessage = options.macroMessage && typeof options.macroMessage === 'object'
    ? options.macroMessage
    : null;
  const examples = new Map(inlineTools.map(tool => [tool, macroExample(tool)]));
  const example = [...inlineTools].sort((left, right) => (
    examples.get(left).length - examples.get(right).length || left.name.localeCompare(right.name)
  ))[0];
  const usage = 'Only the macros listed below are available. Write each macro directly in your reply text in the form its example shows. Do not use XML attributes.';
  const functionFallback = 'Prefer the inline macro form over the fallback function form. Use the fallback function form only if you cannot write the inline macro. Only the macros listed below can be written inline. Other function tools are not macros and must be used through the function API when needed.';
  const noFunctionFallback = 'Do not call a function for these macros.';
  const otherToolsLine = 'All other tools cannot be used as macros because their results must be returned to you. Call them as tools.';
  const fallback = functionTools ? functionFallback : noFunctionFallback;
  const leadingExample = examples.get(example);
  const lines = [];
  if (!macroDefinitions) {
    lines.push(
      'You can include scene macros in your reply. A macro is a plain text tag that changes the scene state.',
      'Write exactly like this:',
      leadingExample,
      `${usage} ${fallback} Do not write inline tags for tools that are not listed below. You can write multiple macros one after another. Do not wrap them in backticks or code blocks. Do not explain them.`
    );
    if (functionTools) lines.push(otherToolsLine);
    lines.push('');
  }
  for (const tool of inlineTools) {
    const toolLines = [`${tool.name}: ${tool.description || tool.summary || ''}`];
    const toolExample = examples.get(tool);
    toolLines.push(`Example: ${toolExample}`);
    const block = toolLines.join('\n');
    lines.push(macroMessage ? `${macroMessage.before ?? ''}${block}${macroMessage.after ?? ''}` : block);
  }
  const body = lines.join('\n');
  if (!macroDefinitions) return body.trim();
  let before = String(macroDefinitions.before ?? '').replaceAll('{{macro_example}}', leadingExample);
  if (!functionTools) {
    before = before.replaceAll(functionFallback, noFunctionFallback);
    before = before.replace(`${otherToolsLine}\n`, '');
    before = before.replace(otherToolsLine, '');
  }
  return `${before}${body}${macroDefinitions.after ?? ''}`.trim();
}

function scanInlineToolText(text, tools, options = {}) {
  return scanInlineTags(text, tools, {
    final: options.final === true,
    trailingPending: true
  });
}

export function parseInlineToolCalls(text, tools) {
  return scanInlineToolText(text, tools).calls;
}

export function partialInlineToolPreview(text, tools) {
  const source = String(text ?? '');
  if (!source) return null;
  const { pendingPreview } = scanInlineToolText(source, tools);
  if (!pendingPreview) return null;
  return {
    name: pendingPreview.name,
    arguments: pendingPreview.arguments,
    start: pendingPreview.start,
    raw: pendingPreview.raw,
    part: {
      type: 'tool',
      inline: true,
      partial: true,
      pending: true,
      callId: `partial-${pendingPreview.name}-${pendingPreview.start}`,
      name: pendingPreview.name,
      arguments: JSON.stringify(pendingPreview.arguments),
      result: '',
      display: '',
      error: ''
    }
  };
}

export function visibleInlineToolText(text, tools, options = {}) {
  return scanInlineToolText(text, tools, options).visible;
}

export function splitTrailingInlineTool(text, tools) {
  const source = String(text ?? '');
  const { pendingStart } = scanInlineToolText(source, tools);
  if (pendingStart < 0 || pendingStart >= source.length) return { text: source, tail: '' };
  return { text: source.slice(0, pendingStart), tail: source.slice(pendingStart) };
}

function emit(callback, ...args) {
  if (typeof callback !== 'function') return;
  try {
    callback(...args);
  } catch (error) {
    console.error('Inline tool callback failed', error);
  }
}

export class InlineToolRunner {
  constructor(options = {}) {
    this.tools = new Map();
    for (const tool of Array.isArray(options.tools) ? options.tools : []) {
      if (tool?.inline === true && typeof tool.name === 'string' && tool.name) this.tools.set(tool.name, tool);
    }
    this.chat = options.chat ?? null;
    this.signal = options.signal ?? null;
    this.onPart = options.onPart;
    this.onImages = options.onImages;
    this.onError = options.onError;
    this.text = '';
    this.seen = new Set();
    this.queues = new Map();
    this.pending = new Set();
    this.counter = 0;
    this.resetPending = false;
  }

  markBoundary() {
    this.resetPending = true;
  }

  push(text) {
    if (typeof text !== 'string' || !text) return;
    if (this.resetPending) {
      this.resetPending = false;
      this.text = '';
      this.seen.clear();
    }
    this.text += text;
    for (const call of parseInlineToolCalls(this.text, this.tools)) {
      const key = `${call.start}:${call.end}:${call.name}`;
      if (this.seen.has(key)) continue;
      this.seen.add(key);
      this.schedule(call);
    }
  }

  schedule(call) {
    const tool = this.tools.get(call.name);
    if (!tool) return;
    const callId = `inline-${call.start}-${++this.counter}`;
    const argumentsText = JSON.stringify(call.arguments);
    emit(this.onPart, {
      type: 'tool',
      inline: true,
      callId,
      name: call.name,
      arguments: argumentsText,
      pending: true,
      pendingLabel: typeof tool.pendingLabel === 'string' ? tool.pendingLabel : '',
      hidden: tool.hidden === true
    });
    const queueKey = tool.id || tool.name;
    const previous = this.queues.get(queueKey) || Promise.resolve();
    const task = previous.catch(() => {}).then(() => this.runCall(tool, call, callId, argumentsText));
    this.queues.set(queueKey, task);
    this.pending.add(task);
    task.then(() => this.pending.delete(task), () => this.pending.delete(task));
  }

  async runCall(tool, call, callId, argumentsText) {
    let result = '';
    let display = '';
    let error = '';
    let data = null;
    let images = [];
    if (this.signal?.aborted) {
      error = 'Cancelled';
      result = 'Error: Cancelled';
      display = result;
    } else {
      try {
        const output = await tool.execute(call.arguments, {
          chat: this.chat,
          callId,
          name: call.name,
          signal: this.signal
        });
        const normalized = normalizeToolOutput(output);
        result = normalized.content;
        display = normalized.display;
        error = normalized.error;
        data = normalized.data;
        images = normalized.images;
        if (images.length > 0) {
          emit(this.onImages, images.map(image => ({ ...image, callId })));
        }
      } catch (toolError) {
        if (toolError?.name === 'AbortError' || this.signal?.aborted) {
          error = 'Cancelled';
        } else {
          error = toolError?.message || 'Tool failed';
          emit(this.onError, toolError, call);
        }
        result = `Error: ${error}`;
        display = result;
      }
    }
    const part = {
      type: 'tool',
      inline: true,
      callId,
      name: call.name,
      arguments: argumentsText,
      result,
      display,
      error,
      data,
      hidden: tool.hidden === true
    };
    if (images.length > 0) part.images = images;
    emit(this.onPart, part);
  }

  async drain() {
    while (this.pending.size > 0) {
      await Promise.all([...this.pending]);
    }
  }
}
