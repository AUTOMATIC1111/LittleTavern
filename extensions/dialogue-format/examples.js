import { convertText } from './format.js';

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitLines(text) {
  const lines = [];
  const pattern = /([^\r\n]*)(\r?\n|$)/g;
  let match;
  while ((match = pattern.exec(text))) {
    if (match[0] === '' && match.index >= text.length) break;
    lines.push({ text: match[1], ending: match[2] });
    if (match[2] === '') break;
  }
  return lines;
}

function speakerPattern(names) {
  const alternatives = ['\\{\\{char\\}\\}', '\\{\\{user\\}\\}'];
  for (const name of names) {
    const value = String(name ?? '').trim();
    if (value && !alternatives.includes(value)) alternatives.push(escapeRegExp(value));
  }
  return new RegExp(`^(\\s*(?:${alternatives.join('|')})\\s*:\\s*)([\\s\\S]*)$`);
}

export function splitExampleBlocks(text, names = []) {
  const pattern = speakerPattern(names);
  const blocks = [];
  for (const line of splitLines(text)) {
    const raw = line.text + line.ending;
    if (/^\s*<START>\s*$/i.test(line.text)) {
      blocks.push({ kind: 'start', text: raw });
      continue;
    }
    const match = pattern.exec(line.text);
    if (match) {
      blocks.push({ kind: 'speaker', prefix: match[1], content: match[2] + line.ending });
      continue;
    }
    const last = blocks[blocks.length - 1];
    if (last && last.kind === 'speaker') {
      last.content += raw;
    } else if (last && last.kind === 'plain') {
      last.text += raw;
    } else {
      blocks.push({ kind: 'plain', text: raw });
    }
  }
  return blocks;
}

export function convertExampleText(text, options = {}) {
  const names = Array.isArray(options.names) ? options.names : [];
  const blocks = splitExampleBlocks(text, names);
  let output = '';
  for (const block of blocks) {
    if (block.kind === 'speaker') {
      output += block.prefix + convertText(block.content, options).text;
    } else if (block.kind === 'plain' && options.convertUnprefixed) {
      output += convertText(block.text, options).text;
    } else {
      output += block.text;
    }
  }
  return output;
}
