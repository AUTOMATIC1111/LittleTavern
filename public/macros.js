import { getOptionValue } from './prompt-options.js';

const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const MAX_COUNT = 10000;
const MAX_DICE = 100;
const MAX_SIDES = 1000;
const MAX_DEPTH = 20;

const VARIABLE_ALIASES = new Map([
  ['varexists', 'hasvar'],
  ['flushvar', 'deletevar'],
  ['setvarindex', 'setvarkey'],
  ['getvarindex', 'getvarkey'],
  ['globalvarexists', 'hasglobalvar'],
  ['flushglobalvar', 'deleteglobalvar'],
  ['setglobalvarindex', 'setglobalvarkey'],
  ['getglobalvarindex', 'getglobalvarkey']
]);

export const MACRO_NAMES = new Set([
  'space',
  'newline',
  'noop',
  'original',
  'trim',
  '//',
  'comment',
  'roll',
  'random',
  'pick',
  'getopt',
  'user',
  'char',
  'group',
  'setvar',
  'setglobalvar',
  'addvar',
  'addglobalvar',
  'incvar',
  'incglobalvar',
  'decvar',
  'decglobalvar',
  'getvar',
  'getglobalvar',
  'hasvar',
  'hasglobalvar',
  'deletevar',
  'deleteglobalvar',
  'setvarkey',
  'setglobalvarkey',
  'getvarkey',
  'getglobalvarkey',
  ...VARIABLE_ALIASES.keys()
]);

function fnv1a(hash, code) {
  return Math.imul(hash ^ code, FNV_PRIME) >>> 0;
}

export function hashText(value) {
  const text = String(value ?? '');
  let hash = FNV_OFFSET;
  for (let index = 0; index < text.length; index += 1) {
    hash = fnv1a(hash, text.charCodeAt(index));
  }
  return hash >>> 0;
}

function mix32(left, right) {
  let hash = (left ^ Math.imul(right + 0x9e3779b9, 0x85ebca6b)) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 0xc2b2ae35) >>> 0;
  hash ^= hash >>> 16;
  return hash >>> 0;
}

function mulberry32(seed) {
  let state = seed >>> 0;
  return function random() {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function seedValue(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value >>> 0;
  if (typeof value === 'string' && value) return hashText(value);
  return FNV_OFFSET;
}

function macroEnd(source, start) {
  let depth = 1;
  let index = start + 2;
  while (index < source.length) {
    if (source[index] === '{' && source[index + 1] === '{') {
      depth += 1;
      index += 2;
      continue;
    }
    if (source[index] === '}' && source[index + 1] === '}') {
      depth -= 1;
      if (depth === 0) return index;
      index += 2;
      continue;
    }
    index += 1;
  }
  return -1;
}

function splitArgs(raw) {
  const args = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < raw.length; index += 1) {
    if (raw[index] === '{' && raw[index + 1] === '{') {
      depth += 1;
      index += 1;
      continue;
    }
    if (raw[index] === '}' && raw[index + 1] === '}') {
      if (depth > 0) depth -= 1;
      index += 1;
      continue;
    }
    if (depth === 0 && raw[index] === ':' && raw[index + 1] === ':') {
      args.push(raw.slice(start, index));
      index += 1;
      start = index + 1;
    }
  }
  args.push(raw.slice(start));
  return args;
}

function parseMacro(raw) {
  const inner = raw.slice(2, -2);
  let index = 0;
  while (index < inner.length && /\s/.test(inner[index])) index += 1;
  if (inner[index] === '/' && inner[index + 1] === '/') return { name: '//', args: [] };
  const start = index;
  while (index < inner.length && !/[\s:]/.test(inner[index])) index += 1;
  const name = inner.slice(start, index).toLowerCase();
  while (index < inner.length && /\s/.test(inner[index])) index += 1;
  if (inner[index] === ':') {
    while (inner[index] === ':') index += 1;
    return { name, args: splitArgs(inner.slice(index)) };
  }
  const rest = inner.slice(index);
  return { name, args: rest ? [rest] : [] };
}

function countValue(value, fallback = 1) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const number = Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(MAX_COUNT, Math.max(0, number));
}

function splitCommas(text) {
  const items = [];
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\\' && text[index + 1] === ',') {
      current += ',';
      index += 1;
      continue;
    }
    if (text[index] === ',') {
      items.push(current);
      current = '';
      continue;
    }
    current += text[index];
  }
  items.push(current);
  return items;
}

function listFromArgs(args) {
  const list = args.length === 1 && args[0].includes(',')
    ? splitCommas(args[0])
    : args;
  const items = list.map(item => String(item).trim());
  if (items.length > 0 && items.every(item => item === '')) return [];
  return items;
}

function parseDice(expression) {
  const formula = String(expression ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!formula) return null;
  if (/^\d+$/.test(formula)) {
    const sides = Number(formula);
    if (sides < 2 || sides > MAX_SIDES) return null;
    return [{ sign: 1, count: 1, sides }];
  }

  const terms = [];
  const pattern = /([+-]?)(?:(\d*)d(\d+)|(\d+))/g;
  let index = 0;
  let match;
  let hasDice = false;
  while ((match = pattern.exec(formula)) !== null) {
    if (match.index !== index) return null;
    index = pattern.lastIndex;
    const sign = match[1] === '-' ? -1 : 1;

    if (match[3]) {
      const count = match[2] ? Number(match[2]) : 1;
      const sides = Number(match[3]);
      if (!Number.isInteger(count) || count < 1 || count > MAX_DICE) return null;
      if (!Number.isInteger(sides) || sides < 2 || sides > MAX_SIDES) return null;
      terms.push({ sign, count, sides });
      hasDice = true;
      continue;
    }

    const value = Number(match[4]);
    if (!Number.isSafeInteger(value)) return null;
    terms.push({ sign, value });
  }

  if (index !== formula.length || !hasDice) return null;
  return terms;
}

function stringify(value) {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function parseStored(value) {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

export class MacroRun {
  constructor(options = {}) {
    this.characterName = typeof options.characterName === 'string' ? options.characterName : 'Character';
    this.userName = typeof options.userName === 'string' ? options.userName : '';
    this.groupNames = Array.isArray(options.groupNames)
      ? options.groupNames.map(name => String(name ?? '').trim()).filter(Boolean)
      : [];
    this.vars = options.vars instanceof Map ? options.vars : new Map();
    this.baseSeed = seedValue(options.chatSeed);
    this.hash = this.baseSeed;
    this.pending = [];
    this.seedIndex = 0;
    this.depth = Number.isInteger(options.depth) ? options.depth : 0;
  }

  handles(name) {
    return MACRO_NAMES.has(name);
  }

  queue(text, start, end) {
    if (end > start) this.pending.push({ text, start, end });
  }

  flush() {
    for (const run of this.pending) {
      for (let index = run.start; index < run.end; index += 1) {
        this.hash = fnv1a(this.hash, run.text.charCodeAt(index));
      }
    }
    this.pending.length = 0;
  }

  seedFor(name) {
    this.flush();
    const seed = mix32(mix32(this.hash, hashText(name)), this.seedIndex);
    this.seedIndex += 1;
    return seed;
  }

  resolveNested(text) {
    if (!String(text).includes('{{') || this.depth >= MAX_DEPTH) return text;
    const child = new MacroRun({
      characterName: this.characterName,
      userName: this.userName,
      groupNames: this.groupNames,
      vars: this.vars,
      chatSeed: mix32(this.hash, hashText(text)),
      depth: this.depth + 1
    });
    child.hash = mix32(this.hash, hashText(text));
    return child.resolve(text);
  }

  resolve(text) {
    const source = String(text ?? '');
    if (!source) return '';
    let output = '';
    let position = 0;
    let skipNewlines = false;

    while (position < source.length) {
      const start = source.indexOf('{{', position);
      if (start === -1) {
        let literal = source.slice(position);
        if (skipNewlines) literal = literal.replace(/^[\r\n]+/, '');
        output += literal;
        this.queue(source, position, source.length);
        break;
      }

      let literal = source.slice(position, start);
      if (skipNewlines) {
        literal = literal.replace(/^[\r\n]+/, '');
        skipNewlines = false;
      }
      output += literal;
      this.queue(source, position, start);

      const end = macroEnd(source, start);
      if (end === -1) {
        output += source.slice(start);
        this.queue(source, start, source.length);
        break;
      }

      const raw = source.slice(start, end + 2);
      const parsed = parseMacro(raw);
      if (parsed.name && this.handles(parsed.name)) {
        output += this.execute(parsed.name, parsed.args);
        if (parsed.name === 'trim') {
          output = output.replace(/[\r\n]+$/, '');
          skipNewlines = true;
        }
      } else {
        output += raw;
      }
      position = end + 2;
    }

    return output;
  }

  execute(name, rawArgs) {
    if (name === 'noop' || name === 'original' || name === 'trim' || name === '//' || name === 'comment') return '';
    if (name === 'user') return this.userName;
    if (name === 'char') return this.characterName;
    if (name === 'group') return this.groupNames.length > 0 ? this.groupNames.join(', ') : this.characterName;

    const args = rawArgs.map(argument => this.resolveNested(argument));
    const key = VARIABLE_ALIASES.get(name) || name;

    switch (key) {
      case 'space':
        return ' '.repeat(countValue(args[0]));
      case 'newline':
        return '\n'.repeat(countValue(args[0]));
      case 'roll':
        return this.roll(args[0]);
      case 'random':
      case 'pick':
        return this.pick(key, args);
      case 'getopt':
        return stringify(getOptionValue(args[0]));
      case 'setvar':
      case 'setglobalvar':
        return this.setVariable(this.variableName(args[0]), args[1] ?? '');
      case 'addvar':
      case 'addglobalvar':
        this.addVariable(this.variableName(args[0]), args[1] ?? '');
        return '';
      case 'incvar':
      case 'incglobalvar':
        return this.addVariable(this.variableName(args[0]), 1);
      case 'decvar':
      case 'decglobalvar':
        return this.addVariable(this.variableName(args[0]), -1);
      case 'getvar':
      case 'getglobalvar':
        return this.getVariable(this.variableName(args[0]));
      case 'hasvar':
      case 'hasglobalvar':
        return this.hasVariable(this.variableName(args[0]));
      case 'deletevar':
      case 'deleteglobalvar':
        return this.deleteVariable(this.variableName(args[0]));
      case 'setvarkey':
      case 'setglobalvarkey':
        return this.setVariableKey(this.variableName(args[0]), args[1], args[2] ?? '');
      case 'getvarkey':
      case 'getglobalvarkey':
        return this.getVariableKey(this.variableName(args[0]), args[1]);
      default:
        return `{{${name}}}`;
    }
  }

  variableName(value) {
    return String(value ?? '').trim();
  }

  getVariable(name) {
    if (!name) return '';
    return stringify(this.vars.get(name));
  }

  setVariable(name, value) {
    if (!name) return '';
    this.vars.set(name, value);
    return '';
  }

  hasVariable(name) {
    if (!name) return 'false';
    return this.vars.has(name) ? 'true' : 'false';
  }

  deleteVariable(name) {
    if (name) this.vars.delete(name);
    return '';
  }

  addVariable(name, value) {
    if (!name) return '';
    const hasCurrent = this.vars.has(name);
    const current = hasCurrent ? this.vars.get(name) : 0;

    if (Array.isArray(current)) {
      current.push(value);
      return stringify(current);
    }

    const currentText = String(current ?? '').trim();
    const valueText = String(value ?? '').trim();
    const currentNumber = Number(current);
    const valueNumber = Number(value);
    const numeric = currentText !== ''
      && valueText !== ''
      && Number.isFinite(currentNumber)
      && Number.isFinite(valueNumber);

    const next = numeric
      ? currentNumber + valueNumber
      : `${hasCurrent ? stringify(current) : ''}${stringify(value)}`;
    this.vars.set(name, next);
    return stringify(next);
  }

  setVariableKey(name, key, value) {
    if (!name) return '';
    const rawKey = String(key ?? '').trim();
    const numeric = /^[+-]?\d+$/.test(rawKey);
    let target = parseStored(this.vars.get(name));

    if (numeric) {
      if (!Array.isArray(target)) target = [];
      target[Number(rawKey)] = value;
    } else if (rawKey) {
      if (!target || typeof target !== 'object' || Array.isArray(target)) target = {};
      target[rawKey] = value;
    } else {
      return '';
    }

    this.vars.set(name, target);
    return '';
  }

  getVariableKey(name, key) {
    if (!name) return '';
    const rawKey = String(key ?? '').trim();
    const target = parseStored(this.vars.get(name));
    if (target === null || target === undefined) return '';

    let value;
    if (Array.isArray(target) && /^[+-]?\d+$/.test(rawKey)) {
      value = target[Number(rawKey)];
    } else if (target && typeof target === 'object') {
      value = target[rawKey];
    }
    return stringify(value);
  }

  pick(name, args) {
    const list = listFromArgs(args);
    if (list.length === 0) return '';
    const random = mulberry32(this.seedFor(name));
    const index = Math.min(list.length - 1, Math.floor(random() * list.length));
    return list[index];
  }

  roll(expression) {
    const terms = parseDice(expression);
    if (!terms) return '';
    const random = mulberry32(this.seedFor('roll'));
    let total = 0;
    for (const term of terms) {
      if (term.sides) {
        for (let index = 0; index < term.count; index += 1) {
          total += term.sign * (Math.floor(random() * term.sides) + 1);
        }
      } else {
        total += term.sign * term.value;
      }
    }
    return String(total);
  }
}
