import { normalizeToolOutput } from './chat-messages.js';

const FENCE_MARKERS = ['```', '~~~'];
const TOOL_NAME_PATTERN = /[A-Za-z0-9_-]/;

function exampleValue(schema) {
  const type = schema?.type;
  if (type === 'integer' || type === 'number') return 0;
  if (type === 'boolean') return false;
  if (type === 'array') return [];
  if (type === 'object') return {};
  return 'example';
}

function exampleArguments(tool) {
  const properties = tool?.parameters && typeof tool.parameters === 'object' ? tool.parameters.properties : null;
  if (!properties || typeof properties !== 'object') return '{}';
  const value = {};
  for (const [key, schema] of Object.entries(properties)) value[key] = exampleValue(schema);
  return JSON.stringify(value);
}

export function generateInlineToolDefinitions(tools) {
  const inlineTools = (Array.isArray(tools) ? tools : [])
    .filter(tool => tool?.inline === true && typeof tool.name === 'string' && tool.name)
    .sort((left, right) => left.name.localeCompare(right.name));
  if (inlineTools.length === 0) return '';
  const example = inlineTools.find(tool => Object.keys(tool.parameters?.properties || {}).length > 0) || inlineTools[0];
  const lines = [
    'You can include scene macros in your reply. A macro is a plain text tag that changes the scene state.',
    'Write exactly like this:',
    `<${example.name}>${exampleArguments(example)}</${example.name}>`,
    'Only the macros listed below are available. Write each macro directly in your reply text as <MACRO_NAME>{JSON arguments}</MACRO_NAME>. Always put the arguments as a JSON object inside the tag. Do not use XML attributes. Prefer the inline macro form over the fallback function form. Use the fallback function form only if you cannot write the inline macro. Only the macros listed below can be written inline. Other function tools are not macros and must be used through the function API when needed. Do not write inline tags for tools that are not listed below. You can write multiple macros one after another. Do not wrap them in backticks or code blocks. Do not explain them.',
    ''
  ];
  for (const tool of inlineTools) {
    lines.push(`${tool.name}: ${tool.description || tool.summary || ''}`);
    lines.push(`Example: <${tool.name}>${exampleArguments(tool)}</${tool.name}>`);
    lines.push(`Arguments: ${tool.parameters ? JSON.stringify(tool.parameters) : 'none'}`);
  }
  return lines.join('\n').trim();
}

function readOpeningTag(text, index) {
  let cursor = index + 1;
  if (cursor >= text.length) return { incomplete: true };
  const start = cursor;
  while (cursor < text.length && TOOL_NAME_PATTERN.test(text[cursor])) cursor += 1;
  if (cursor === start) return null;
  const name = text.slice(start, cursor);
  while (cursor < text.length && /\s/.test(text[cursor])) cursor += 1;
  if (cursor >= text.length) return { incomplete: true };
  if (text[cursor] === '/' && text[cursor + 1] === '>') {
    return { name, selfClosing: true, end: cursor + 2 };
  }
  if (text[cursor] !== '>') return null;
  return { name, selfClosing: false, bodyStart: cursor + 1 };
}

function closingIndex(text, start, closeTag) {
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (text.startsWith(closeTag, index)) return index;
  }
  return -1;
}

function parseArguments(body) {
  const text = body.trim();
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function fenceAt(text, index) {
  for (const marker of FENCE_MARKERS) {
    if (text.startsWith(marker, index)) return marker;
  }
  return '';
}

function nameSet(names) {
  return names instanceof Set ? names : new Set(Array.isArray(names) ? names : []);
}

export function parseInlineToolCalls(text, names) {
  const source = String(text ?? '');
  const known = nameSet(names);
  if (known.size === 0) return [];
  const calls = [];
  let fence = '';
  let index = 0;
  while (index < source.length) {
    if (!fence) {
      const marker = fenceAt(source, index);
      if (marker) {
        fence = marker;
        index += marker.length;
        continue;
      }
    } else if (source.startsWith(fence, index)) {
      const marker = fence;
      fence = '';
      index += marker.length;
      continue;
    }
    if (!fence && source[index] === '<') {
      const opening = readOpeningTag(source, index);
      if (opening && opening.incomplete) break;
      if (opening && known.has(opening.name)) {
        if (opening.selfClosing) {
          calls.push({ name: opening.name, arguments: {}, raw: source.slice(index, opening.end), start: index, end: opening.end });
          index = opening.end;
          continue;
        }
        const closeTag = `</${opening.name}>`;
        const close = closingIndex(source, opening.bodyStart, closeTag);
        if (close === -1) break;
        const argumentsValue = parseArguments(source.slice(opening.bodyStart, close));
        if (argumentsValue) {
          const end = close + closeTag.length;
          calls.push({ name: opening.name, arguments: argumentsValue, raw: source.slice(index, end), start: index, end });
          index = end;
          continue;
        }
        index = close + closeTag.length;
        continue;
      }
    }
    index += 1;
  }
  return calls;
}

export function visibleInlineToolText(text, names) {
  const source = String(text ?? '');
  const known = nameSet(names);
  if (known.size === 0) return source;
  let output = '';
  let fence = '';
  let index = 0;
  while (index < source.length) {
    if (!fence) {
      const marker = fenceAt(source, index);
      if (marker) {
        fence = marker;
        output += marker;
        index += marker.length;
        continue;
      }
    } else if (source.startsWith(fence, index)) {
      const marker = fence;
      fence = '';
      output += marker;
      index += marker.length;
      continue;
    }
    if (!fence && source[index] === '<') {
      const opening = readOpeningTag(source, index);
      if (opening && opening.incomplete) break;
      if (opening && known.has(opening.name)) {
        if (opening.selfClosing) {
          index = opening.end;
          continue;
        }
        const closeTag = `</${opening.name}>`;
        const close = closingIndex(source, opening.bodyStart, closeTag);
        if (close === -1) break;
        index = close + closeTag.length;
        continue;
      }
    }
    output += source[index];
    index += 1;
  }
  return output;
}

function previewPart(tool, args, part) {
  if (typeof tool?.preview !== 'function') return part;
  try {
    const output = normalizeToolOutput(tool.preview(args, part));
    const next = {
      ...part,
      result: output.content,
      display: output.display,
      error: output.error
    };
    if (output.data) next.data = output.data;
    else delete next.data;
    return next;
  } catch {
    return part;
  }
}

export function syncInlineToolParts(parts, tools) {
  const source = Array.isArray(parts) ? parts : [];
  const byName = new Map();
  for (const tool of Array.isArray(tools) ? tools : []) {
    if (tool?.inline === true && typeof tool.name === 'string' && tool.name) byName.set(tool.name, tool);
  }
  const textParts = source.filter(part => part?.type === 'text');
  if (textParts.length === 0) return source;
  const candidates = [];
  for (const part of source) {
    if (part?.type === 'tool' && part.inline === true) candidates.push({ part, used: false });
  }
  const names = new Set(byName.keys());
  for (const item of candidates) names.add(item.part.name);
  const text = textParts.map(part => String(part.text ?? '')).join('');
  const calls = parseInlineToolCalls(text, names);
  let created = 0;
  const inlineParts = calls.map(call => {
    const argumentsText = JSON.stringify(call.arguments);
    const tool = byName.get(call.name);
    let match = candidates.find(item => (
      !item.used && item.part.name === call.name && item.part.arguments === argumentsText
    ));
    if (!match) {
      match = candidates.find(item => !item.used && item.part.name === call.name);
    }
    if (match) {
      match.used = true;
      const part = match.part;
      if (part.name === call.name && part.arguments === argumentsText) return part;
      return previewPart(tool, call.arguments, { ...part, name: call.name, arguments: argumentsText });
    }
    created += 1;
    const fresh = {
      type: 'tool',
      inline: true,
      callId: `inline-${call.start}-${created}`,
      name: call.name,
      arguments: argumentsText,
      result: '',
      display: '',
      error: ''
    };
    return previewPart(tool, call.arguments, fresh);
  });
  const next = source.filter(part => !(part?.type === 'tool' && part.inline === true));
  next.push(...inlineParts);
  return next;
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
    this.names = new Set(this.tools.keys());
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
  }

  push(text) {
    if (typeof text !== 'string' || !text) return;
    this.text += text;
    for (const call of parseInlineToolCalls(this.text, this.names)) {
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
