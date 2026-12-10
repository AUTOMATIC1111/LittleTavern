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

function parameterEntries(tool) {
  const properties = tool?.parameters && typeof tool.parameters === 'object' ? tool.parameters.properties : null;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];
  return Object.entries(properties);
}

function singleParameter(tool) {
  const entries = parameterEntries(tool);
  return entries.length === 1 ? { key: entries[0][0], schema: entries[0][1] } : null;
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
  const multiValue = inlineTools.some(tool => parameterEntries(tool).length > 1);
  const jsonUsage = 'Write each macro directly in your reply text as <MACRO_NAME>value</MACRO_NAME> when it takes one value, or as <MACRO_NAME>{"key":value}</MACRO_NAME> when it takes several values. Never use a JSON object for a one-value macro. Do not use XML attributes.';
  const plainUsage = 'Write each macro directly in your reply text as <MACRO_NAME>value</MACRO_NAME>. Do not use XML attributes.';
  const usage = `Only the macros listed below are available. ${multiValue ? jsonUsage : plainUsage}`;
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
    if (parameterEntries(tool).length > 1) toolLines.push(`Arguments: ${JSON.stringify(tool.parameters)}`);
    const block = toolLines.join('\n');
    lines.push(macroMessage ? `${macroMessage.before ?? ''}${block}${macroMessage.after ?? ''}` : block);
  }
  const body = lines.join('\n');
  if (!macroDefinitions) return body.trim();
  let before = String(macroDefinitions.before ?? '').replaceAll('{{macro_example}}', leadingExample);
  if (!multiValue) before = before.replaceAll(jsonUsage, plainUsage);
  if (!functionTools) {
    before = before.replaceAll(functionFallback, noFunctionFallback);
    before = before.replace(`${otherToolsLine}\n`, '');
    before = before.replace(otherToolsLine, '');
  }
  return `${before}${body}${macroDefinitions.after ?? ''}`.trim();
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

function bareValue(schema, text) {
  const type = schema?.type;
  if (type === 'integer' && /^-?\d+$/.test(text)) return Number(text);
  if (type === 'number' && text !== '' && Number.isFinite(Number(text))) return Number(text);
  if (type === 'boolean' && text === 'true') return true;
  if (type === 'boolean' && text === 'false') return false;
  return text;
}

function parseBareArguments(tool, body) {
  const text = body.trim();
  if (!text) return null;
  const property = singleParameter(tool);
  if (!property) return null;
  return { [property.key]: bareValue(property.schema, text) };
}

function fenceAt(text, index) {
  for (const marker of FENCE_MARKERS) {
    if (text.startsWith(marker, index)) return marker;
  }
  return '';
}

function toolRegistry(tools) {
  const registry = new Map();
  if (tools instanceof Map) {
    for (const [name, tool] of tools) {
      if (typeof name === 'string' && name) registry.set(name, tool && typeof tool === 'object' ? tool : null);
    }
    return registry;
  }
  const list = tools instanceof Set ? [...tools] : Array.isArray(tools) ? tools : [];
  for (const entry of list) {
    if (typeof entry === 'string' && entry) {
      if (!registry.has(entry)) registry.set(entry, null);
      continue;
    }
    if (entry && typeof entry === 'object' && typeof entry.name === 'string' && entry.name) {
      registry.set(entry.name, entry);
    }
  }
  return registry;
}

function scanInlineToolText(text, tools, options = {}) {
  const final = options.final === true;
  const source = String(text ?? '');
  const known = toolRegistry(tools);
  const calls = [];
  if (known.size === 0) return { calls, visible: source };
  let visible = '';
  let fence = '';
  let index = 0;
  let pendingBlockBreak = false;
  const markBlockBreak = () => {
    visible = visible.replace(/\s+$/, '');
    pendingBlockBreak = true;
  };
  const appendVisible = text => {
    if (!text) return;
    if (pendingBlockBreak) {
      pendingBlockBreak = false;
      if (visible && !visible.endsWith('\n')) visible += '\n';
    }
    visible += text;
  };
  const skipWhitespace = () => {
    while (index < source.length && /\s/.test(source[index])) index += 1;
  };
  while (index < source.length) {
    if (!fence) {
      const marker = fenceAt(source, index);
      if (marker) {
        fence = marker;
        appendVisible(marker);
        index += marker.length;
        continue;
      }
    } else if (source.startsWith(fence, index)) {
      const marker = fence;
      fence = '';
      appendVisible(marker);
      index += marker.length;
      continue;
    }
    if (!fence && source[index] === '<') {
      const opening = readOpeningTag(source, index);
      if (opening && opening.incomplete) {
        if (final) appendVisible(source.slice(index));
        break;
      }
      if (opening && known.has(opening.name)) {
        const tool = known.get(opening.name);
        const blockBreak = tool?.blockBreak === true;
        if (opening.selfClosing) {
          calls.push({ name: opening.name, arguments: {}, raw: source.slice(index, opening.end), start: index, end: opening.end });
          index = opening.end;
          if (blockBreak) {
            markBlockBreak();
            skipWhitespace();
          }
          continue;
        }
        const closeTag = `</${opening.name}>`;
        const bodyStart = opening.bodyStart;
        let first = bodyStart;
        while (first < source.length && /\s/.test(source[first])) first += 1;
        const close = source[first] === '{'
          ? closingIndex(source, bodyStart, closeTag)
          : source.indexOf(closeTag, bodyStart);
        if (close === -1) {
          if (final) appendVisible(source.slice(index));
          break;
        }
        const body = source.slice(bodyStart, close);
        const end = close + closeTag.length;
        const argumentsValue = parseArguments(body);
        const bareArguments = argumentsValue ? null : parseBareArguments(tool, body);
        if (argumentsValue || bareArguments) {
          calls.push({
            name: opening.name,
            arguments: argumentsValue || bareArguments,
            raw: source.slice(index, end),
            start: index,
            end
          });
          index = end;
          if (blockBreak) {
            markBlockBreak();
            skipWhitespace();
          }
          continue;
        }
        index = end;
        if (blockBreak) {
          markBlockBreak();
          skipWhitespace();
        }
        continue;
      }
    }
    appendVisible(source[index]);
    index += 1;
  }
  return { calls, visible };
}

export function parseInlineToolCalls(text, tools) {
  return scanInlineToolText(text, tools).calls;
}

export function visibleInlineToolText(text, tools, options = {}) {
  return scanInlineToolText(text, tools, options).visible;
}

function withToolHidden(tool, part) {
  if (!tool || typeof tool !== 'object') return part;
  if (tool.hidden === true) {
    return part.hidden === true ? part : { ...part, hidden: true };
  }
  if (part.hidden !== true) return part;
  const next = { ...part };
  delete next.hidden;
  return next;
}

function previewPart(tool, args, part) {
  if (typeof tool?.preview !== 'function') return withToolHidden(tool, part);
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
    return withToolHidden(tool, next);
  } catch {
    return withToolHidden(tool, part);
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
  const registry = new Map(byName);
  for (const item of candidates) {
    if (!registry.has(item.part.name)) registry.set(item.part.name, null);
  }
  const text = textParts.map(part => String(part.text ?? '')).join('');
  const calls = parseInlineToolCalls(text, registry);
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
      if (part.name === call.name && part.arguments === argumentsText) return withToolHidden(tool, part);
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
