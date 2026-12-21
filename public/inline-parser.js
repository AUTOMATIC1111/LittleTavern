const FENCE_MARKERS = ['```', '~~~'];
const TOOL_NAME_PATTERN = /[A-Za-z0-9_-]/;
const DEFAULT_STRIP_FLAGS = { stripFromDisplay: true, stripFromHistory: false };

export function parameterEntries(tool) {
  const properties = tool?.parameters && typeof tool.parameters === 'object' ? tool.parameters.properties : null;
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return [];
  return Object.entries(properties);
}

function singleParameter(tool) {
  const entries = parameterEntries(tool);
  return entries.length === 1 ? { key: entries[0][0], schema: entries[0][1] } : null;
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

export function parseArguments(body) {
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

export function toolRegistry(tools) {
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

function duplicatePolicyFor(tool) {
  return tool?.duplicateOpenPolicy === 'restart' ? 'restart' : 'literal';
}

export function inlineStripFlags(name, tool, options = {}) {
  const policy = options.stripPolicies?.[name] && typeof options.stripPolicies[name] === 'object'
    ? options.stripPolicies[name]
    : {};
  const pick = key => {
    if (typeof policy[key] === 'boolean') return policy[key];
    if (typeof tool?.[key] === 'boolean') return tool[key];
    return DEFAULT_STRIP_FLAGS[key];
  };
  return {
    stripFromDisplay: pick('stripFromDisplay'),
    stripFromHistory: pick('stripFromHistory')
  };
}

function firstNonWhitespace(source, start) {
  let index = start;
  while (index < source.length && /\s/.test(source[index])) index += 1;
  return index;
}

function findCloseLiteral(source, opening) {
  const closeTag = `</${opening.name}>`;
  const first = firstNonWhitespace(source, opening.bodyStart);
  const close = source[first] === '{'
    ? closingIndex(source, opening.bodyStart, closeTag)
    : source.indexOf(closeTag, opening.bodyStart);
  return close === -1 ? null : { closeIndex: close };
}

function findCloseRestart(source, opening) {
  const closeTag = `</${opening.name}>`;
  const first = firstNonWhitespace(source, opening.bodyStart);
  const jsonMode = source[first] === '{';
  let inString = false;
  let escaped = false;
  for (let index = opening.bodyStart; index < source.length; index += 1) {
    const character = source[index];
    if (jsonMode && inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (jsonMode && character === '"') {
      inString = true;
      continue;
    }
    if (source.startsWith(closeTag, index)) return { closeIndex: index };
    if (character === '<') {
      const duplicate = readOpeningTag(source, index);
      if (duplicate && !duplicate.incomplete && duplicate.name === opening.name) {
        return { duplicateStart: index, opening: duplicate };
      }
    }
  }
  return null;
}

function resolveInlineTag(source, tagStart, opening, tool) {
  if (opening.selfClosing) {
    return { start: tagStart, end: opening.end, body: '', firstOpenStart: tagStart, selfClosing: true };
  }
  const policy = duplicatePolicyFor(tool);
  const firstOpenStart = tagStart;
  let activeStart = tagStart;
  let activeOpening = opening;
  while (true) {
    const boundary = policy === 'restart'
      ? findCloseRestart(source, activeOpening)
      : findCloseLiteral(source, activeOpening);
    if (!boundary) return { unclosed: true, firstOpenStart, activeOpening };
    if (boundary.duplicateStart !== undefined) {
      activeStart = boundary.duplicateStart;
      activeOpening = boundary.opening;
      if (activeOpening.selfClosing) {
        return {
          start: activeStart,
          end: activeOpening.end,
          body: '',
          firstOpenStart,
          selfClosing: true
        };
      }
      continue;
    }
    const closeTag = `</${activeOpening.name}>`;
    return {
      start: activeStart,
      end: boundary.closeIndex + closeTag.length,
      body: source.slice(activeOpening.bodyStart, boundary.closeIndex),
      firstOpenStart,
      selfClosing: false
    };
  }
}

export function scanInlineTags(text, tools, options = {}) {
  const final = options.final === true;
  const trackVisible = options.trackVisible !== false;
  const excludedNames = options.excludedNames instanceof Set ? options.excludedNames : null;
  const source = String(text ?? '');
  const known = toolRegistry(tools);
  const calls = [];
  let pendingStart = -1;
  let pendingPreview = null;
  if (known.size === 0) return { calls, visible: source, pendingStart, pendingPreview };
  let visible = '';
  let fence = '';
  let index = Math.max(0, Number.isInteger(options.fromOffset) ? options.fromOffset : 0);
  let pendingBlockBreak = false;
  const markBlockBreak = () => {
    if (trackVisible) visible = visible.replace(/\s+$/, '');
    pendingBlockBreak = true;
  };
  const appendVisible = value => {
    if (!trackVisible || !value) return;
    if (pendingBlockBreak) {
      pendingBlockBreak = false;
      if (visible && !visible.endsWith('\n')) visible += '\n';
    }
    visible += value;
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
        else pendingStart = index;
        break;
      }
      if (!opening && !final && options.trailingPending === true && index === source.length - 1) {
        pendingStart = index;
        break;
      }
      if (opening && known.has(opening.name)) {
        const name = opening.name;
        const tool = known.get(name);
        const blockBreak = tool?.blockBreak === true;
        const resolved = resolveInlineTag(source, index, opening, tool);
        if (excludedNames && excludedNames.has(name)) {
          if (resolved.unclosed) {
            pendingStart = resolved.firstOpenStart;
            break;
          }
          index = resolved.end;
          continue;
        }
        if (resolved.unclosed) {
          if (final) {
            appendVisible(source.slice(index));
          } else {
            pendingStart = resolved.firstOpenStart;
            if (tool?.partialPreview === true) {
              const body = source.slice(resolved.activeOpening?.bodyStart ?? opening.bodyStart);
              const parsed = parseArguments(body);
              const bare = parsed || parseBareArguments(tool, body);
              if (bare) {
                pendingPreview = {
                  name,
                  arguments: bare,
                  start: index,
                  raw: source.slice(index)
                };
              }
            }
          }
          break;
        }
        if (resolved.selfClosing) {
          calls.push({
            name,
            arguments: {},
            raw: source.slice(index, resolved.end),
            start: resolved.start,
            end: resolved.end,
            firstOpenStart: resolved.firstOpenStart,
            duplicatePolicy: duplicatePolicyFor(tool)
          });
          index = resolved.end;
          if (blockBreak) {
            markBlockBreak();
            skipWhitespace();
          }
          continue;
        }
        const body = resolved.body;
        const end = resolved.end;
        const argumentsValue = parseArguments(body);
        const bareArguments = argumentsValue ? null : parseBareArguments(tool, body);
        if (argumentsValue || bareArguments) {
          calls.push({
            name,
            arguments: argumentsValue || bareArguments,
            raw: source.slice(index, end),
            start: resolved.start,
            end,
            firstOpenStart: resolved.firstOpenStart,
            duplicatePolicy: duplicatePolicyFor(tool)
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
  return { calls, visible, pendingStart, pendingPreview };
}
