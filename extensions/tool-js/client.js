import { runInSandbox } from '@tavern/sandbox';

const MAX_OUTPUT = 16000;
const RUN_TIMEOUT_MS = 5000;

export function jsHandler(input) {
  const MAX_OUTPUT = 16000;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const source = typeof input?.code === 'string' ? input.code : String(input?.code ?? '');
  const lines = [];

  function formatValue(value) {
    if (typeof value === 'string') return value;
    if (typeof value === 'undefined') return 'undefined';
    if (typeof value === 'bigint') return `${value}n`;
    if (typeof value === 'symbol') return value.toString();
    if (typeof value === 'function') return value.toString();
    if (value === null) return 'null';
    if (typeof value !== 'object') return String(value);
    try {
      const seen = new WeakSet();
      return JSON.stringify(value, (key, item) => {
        if (typeof item === 'bigint') return `${item}n`;
        if (typeof item === 'symbol') return item.toString();
        if (typeof item === 'function') return `[Function ${item.name || 'anonymous'}]`;
        if (item && typeof item === 'object') {
          if (seen.has(item)) return '[Circular]';
          seen.add(item);
        }
        return item;
      }, 2);
    } catch {
      return String(value);
    }
  }

  function truncate(text) {
    if (text.length <= MAX_OUTPUT) return text;
    return `${text.slice(0, MAX_OUTPUT)}\n... (truncated)`;
  }

  function createConsole() {
    const capture = level => (...values) => {
      const text = values.map(value => formatValue(value)).join(' ');
      lines.push(level === 'log' ? text : `[${level}] ${text}`);
    };
    return {
      log: capture('log'),
      info: capture('info'),
      warn: capture('warn'),
      error: capture('error'),
      debug: capture('debug')
    };
  }

  return (async () => {
    try {
      const fn = new AsyncFunction('console', `"use strict";\n${source}\n//# sourceURL=tool-js-code.js`);
      const result = await fn(createConsole());
      const sections = [];
      if (lines.length > 0) sections.push(`Console:\n${lines.join('\n')}`);
      if (result !== undefined) sections.push(`Result:\n${formatValue(result)}`);
      return truncate(sections.length > 0 ? sections.join('\n\n') : 'Code ran without output.');
    } catch (error) {
      const message = error && (error.stack || error.message) ? String(error.stack || error.message) : String(error);
      const consoleText = lines.length > 0 ? `Console:\n${lines.join('\n')}\n\n` : '';
      throw new Error(truncate(`${consoleText}Error:\n${message}`));
    }
  })();
}

function truncate(text) {
  if (text.length <= MAX_OUTPUT) return text;
  return `${text.slice(0, MAX_OUTPUT)}\n... (truncated)`;
}

async function runJavaScript(args) {
  const source = typeof args?.code === 'string' ? args.code : '';
  if (!source.trim()) throw new Error('code is required');
  const content = await runInSandbox(
    { handler: jsHandler, timeoutMs: RUN_TIMEOUT_MS, label: 'Code' },
    { code: source }
  );
  return { content: truncate(content), data: {} };
}

export function setup(api) {
  return api.tools.register({
    id: 'js',
    name: 'js',
    hidden: true,
    description: 'Execute JavaScript code and get its output. The code runs as the body of an async function inside an isolated worker without network access, and stops after 5 seconds. Top-level await is allowed. Use return to send a value back; console.log output is captured too. The code and its output are not shown to the user, only returned to you.',
    summary: 'Run JavaScript in a sandbox and return its output to the model.',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'JavaScript source code to execute. Use return to produce a result.'
        }
      },
      required: ['code'],
      additionalProperties: false
    },
    execute(args) {
      return runJavaScript(args);
    }
  });
}
