import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const loader = pathToFileURL(path.join(root, 'tests', 'support', 'vue-loader.mjs')).href;
const skipDirectories = new Set(['.git', 'node_modules', 'storage', 'coverage', 'cache', 'dist']);
const testFile = /\.test\.(?:js|mjs|cjs)$/;

async function discover(directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (skipDirectories.has(entry.name) || entry.name.startsWith('tmp-')) continue;
      files.push(...await discover(full));
    } else if (testFile.test(entry.name)) {
      files.push(full);
    }
  }
  return files;
}

function display(file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function counts(output) {
  const tests = output.match(/^# tests (\d+)$/m);
  const pass = output.match(/^# pass (\d+)$/m);
  const fail = output.match(/^# fail (\d+)$/m);
  return {
    tests: tests ? Number(tests[1]) : 0,
    pass: pass ? Number(pass[1]) : 0,
    fail: fail ? Number(fail[1]) : 0
  };
}

const running = new Set();

function runFile(file) {
  return new Promise(resolve => {
    const child = spawn(process.execPath, ['--test-reporter=tap', `--experimental-loader=${loader}`, file], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    running.add(child);
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    const finish = code => {
      running.delete(child);
      resolve({ file, code, stdout, stderr });
    };
    child.on('error', error => {
      stderr += `${error.stack || error.message}\n`;
      finish(1);
    });
    child.on('close', code => finish(code === null ? 1 : code));
  });
}

function dedent(lines) {
  const indents = lines.filter(line => line.trim()).map(line => line.length - line.trimStart().length);
  const strip = indents.length ? Math.min(...indents) : 0;
  return lines.map(line => line.slice(strip)).join('\n').trim();
}

function field(body, fieldIndent, name) {
  const prefix = ' '.repeat(fieldIndent);
  const index = body.findIndex(line => line.startsWith(`${prefix}${name}: `));
  if (index < 0) return '';
  const value = body[index].slice(prefix.length + name.length + 2);
  if (!value.startsWith('|')) return value.trim();
  const content = [];
  for (let i = index + 1; i < body.length; i++) {
    const line = body[i];
    const indent = line.length - line.trimStart().length;
    if (line.trim() && indent <= fieldIndent) break;
    content.push(line);
  }
  return dedent(content);
}

function endsBlock(line, indent) {
  return line !== undefined && line.trim() === '...' && line.length - line.trimStart().length === indent + 2;
}

function failingTests(output) {
  const lines = output.split(/\r?\n/);
  const failures = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^(\s*)not ok \d+ - (.*)$/);
    if (!match) continue;
    const indent = match[1].length;
    const body = [];
    let end = i + 1;
    for (; end < lines.length; end++) {
      if (endsBlock(lines[end], indent)) break;
      body.push(lines[end]);
    }
    i = end;
    const error = field(body, indent + 2, 'error');
    const stack = field(body, indent + 2, 'stack').split('\n').find(line => line.trim()) || '';
    const failureType = field(body, indent + 2, 'failureType');
    failures.push({
      name: match[2].trim(),
      error: error || failureType || 'test failed',
      location: stack
    });
  }
  return failures;
}

function report(result) {
  if (result.code === 0) return;
  const name = display(result.file);
  const failures = failingTests(result.stdout);
  if (failures.length === 0) {
    console.log(`not ok ${name}`);
    const details = `${result.stdout}${result.stderr}`.trim();
    if (details) console.log(details.split('\n').map(line => `  ${line}`).join('\n'));
    return;
  }
  for (const failure of failures) {
    console.log(`not ok ${name} :: ${failure.name}`);
    console.log(failure.error.split('\n').map(line => `  ${line}`).join('\n'));
    if (failure.location) console.log(`  ${failure.location}`);
    console.log('');
  }
}

const discovered = await discover(root);
const filters = process.argv.slice(2).map(filter => filter.replace(/\\/g, '/'));
const files = (await Promise.all(discovered
  .filter(file => !filters.length || filters.some(filter => display(file).includes(filter)))
  .map(async file => ({ file, size: (await fs.stat(file)).size }))))
  .sort((left, right) => right.size - left.size)
  .map(entry => entry.file);
const limit = Math.max(1, Number(process.env.TEST_CONCURRENCY) || Math.min(os.cpus().length, 12));
const started = performance.now();
let next = 0;
const results = [];

process.on('SIGINT', () => {
  for (const child of running) child.kill();
  process.exit(130);
});

async function worker() {
  while (next < files.length) {
    const file = files[next];
    next += 1;
    const result = await runFile(file);
    results.push(result);
    report(result);
  }
}

await Promise.all(Array.from({ length: Math.min(limit, files.length) }, worker));

const totals = results.reduce((sum, result) => {
  const parsed = counts(result.stdout);
  sum.tests += parsed.tests;
  sum.pass += parsed.pass;
  sum.fail += parsed.fail;
  if (result.code !== 0) sum.filesFailed += 1;
  return sum;
}, { tests: 0, pass: 0, fail: 0, filesFailed: 0 });

console.log(`# files ${files.length}`);
console.log(`# tests ${totals.tests}`);
console.log(`# pass ${totals.pass}`);
console.log(`# fail ${totals.fail}`);
console.log(`# duration_ms ${Math.round(performance.now() - started)}`);
process.exitCode = totals.filesFailed > 0 || totals.fail > 0 ? 1 : 0;
