const RAW_TEXT_TAGS = new Set(['script', 'style']);
const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr'
]);

const AUTO_CLOSE = new Map([
  ['p', new Set(['p'])],
  ['li', new Set(['li'])],
  ['tr', new Set(['td', 'th', 'tr'])],
  ['td', new Set(['td', 'th'])],
  ['th', new Set(['td', 'th'])],
  ['option', new Set(['option'])]
]);

const REMOVE_TAGS = new Set([
  'script', 'style', 'noscript', 'header', 'footer', 'nav', 'aside',
  'meta', 'link', 'iframe', 'form', 'button', 'svg', 'template'
]);

const BLOCK_TAGS = new Set([
  'p', 'div', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'tr', 'br', 'section', 'article', 'blockquote', 'pre'
]);

const NAMED_ENTITIES = new Map(Object.entries({
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  ndash: '\u2013',
  mdash: '\u2014',
  hellip: '\u2026',
  laquo: '\u00ab',
  raquo: '\u00bb',
  lsquo: '\u2018',
  rsquo: '\u2019',
  ldquo: '\u201c',
  rdquo: '\u201d',
  copy: '\u00a9',
  reg: '\u00ae',
  trade: '\u2122',
  deg: '\u00b0',
  plusmn: '\u00b1',
  times: '\u00d7',
  divide: '\u00f7',
  frac12: '\u00bd',
  frac14: '\u00bc',
  frac34: '\u00be',
  euro: '\u20ac',
  pound: '\u00a3',
  yen: '\u00a5',
  cent: '\u00a2',
  sect: '\u00a7',
  para: '\u00b6',
  middot: '\u00b7',
  bull: '\u2022',
  dagger: '\u2020',
  Dagger: '\u2021',
  permil: '\u2030',
  prime: '\u2032',
  Prime: '\u2033',
  minus: '\u2212',
  le: '\u2264',
  ge: '\u2265',
  ne: '\u2260',
  asymp: '\u2248',
  infin: '\u221e',
  sum: '\u2211',
  prod: '\u220f',
  radic: '\u221a',
  rarr: '\u2192',
  larr: '\u2190',
  uarr: '\u2191',
  darr: '\u2193',
  harr: '\u2194',
  ensp: '\u2002',
  emsp: '\u2003',
  thinsp: '\u2009',
  zwnj: '\u200c',
  zwj: '\u200d'
}));

const TAG_PATTERN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\/?([a-zA-Z][\w:-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;

export function decodeEntities(text) {
  return String(text).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (full, token) => {
    if (token.charAt(0) === '#') {
      const hex = token.charAt(1).toLowerCase() === 'x';
      const code = Number.parseInt(hex ? token.slice(2) : token.slice(1), hex ? 16 : 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return full;
      try {
        return String.fromCodePoint(code);
      } catch {
        return full;
      }
    }
    return NAMED_ENTITIES.get(token) ?? NAMED_ENTITIES.get(token.toLowerCase()) ?? full;
  });
}

function parseAttributes(source) {
  const attrs = {};
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match;
  while ((match = pattern.exec(source))) {
    const value = match[3] ?? match[4] ?? match[5] ?? '';
    attrs[match[1].toLowerCase()] = decodeEntities(value);
  }
  return attrs;
}

function appendChild(parent, child) {
  child.parent = parent;
  parent.children.push(child);
}

function appendText(parent, text) {
  if (!text) return;
  const last = parent.children[parent.children.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
    return;
  }
  appendChild(parent, { type: 'text', text, parent: null });
}

function closeTag(stack, name) {
  for (let index = stack.length - 1; index > 0; index -= 1) {
    if (stack[index].tag === name) {
      stack.length = index;
      return;
    }
  }
}

export function parseHtml(source) {
  const root = { type: 'root', tag: '#root', attrs: {}, children: [], parent: null };
  const stack = [root];
  let textStart = 0;
  let match;

  TAG_PATTERN.lastIndex = 0;
  while ((match = TAG_PATTERN.exec(source))) {
    if (match.index > textStart) {
      appendText(stack[stack.length - 1], decodeEntities(source.slice(textStart, match.index)));
    }
    textStart = TAG_PATTERN.lastIndex;

    if (match[0].startsWith('<!')) continue;

    const name = match[1].toLowerCase();
    const closing = match[0].charAt(1) === '/';
    if (closing) {
      closeTag(stack, name);
      continue;
    }

    const autoClose = AUTO_CLOSE.get(name);
    if (autoClose) {
      while (stack.length > 1 && autoClose.has(stack[stack.length - 1].tag)) stack.pop();
    }

    const element = {
      type: 'element',
      tag: name,
      attrs: parseAttributes(match[2] || ''),
      children: [],
      parent: null
    };
    appendChild(stack[stack.length - 1], element);

    if (VOID_TAGS.has(name) || match[3] === '/') continue;
    stack.push(element);

    if (RAW_TEXT_TAGS.has(name)) {
      const closeIndex = source.toLowerCase().indexOf(`</${name}`, TAG_PATTERN.lastIndex);
      if (closeIndex === -1) {
        textStart = source.length;
        break;
      }
      textStart = closeIndex;
      TAG_PATTERN.lastIndex = closeIndex;
    }
  }

  if (textStart < source.length) {
    appendText(stack[stack.length - 1], decodeEntities(source.slice(textStart)));
  }

  return root;
}

export function hasClass(node, name) {
  const value = node?.type === 'element' ? node.attrs.class || '' : '';
  return value.split(/\s+/).includes(name);
}

export function findAll(node, predicate, results = []) {
  for (const child of node.children || []) {
    if (child.type === 'element' && predicate(child)) results.push(child);
    findAll(child, predicate, results);
  }
  return results;
}

export function findOne(node, predicate) {
  for (const child of node.children || []) {
    if (child.type === 'element' && predicate(child)) return child;
    const found = findOne(child, predicate);
    if (found) return found;
  }
  return null;
}

function textFragments(node, fragments = []) {
  if (node.type === 'text') {
    fragments.push(node.text);
    return fragments;
  }
  for (const child of node.children) textFragments(child, fragments);
  return fragments;
}

export function nodeText(node) {
  return textFragments(node).join(' ');
}

export function cleanLabel(node) {
  return nodeText(node).replace(/\s+/g, ' ').trim();
}

function textWithout(node, exclude) {
  if (node.type === 'text') return node.text;
  if (node.type === 'element' && exclude(node)) return '';
  return node.children.map(child => textWithout(child, exclude)).join(' ');
}

function replaceNode(node, replacement) {
  const parent = node.parent;
  if (!parent) return;
  const index = parent.children.indexOf(node);
  if (index === -1) return;
  if (replacement.type === 'text' && index > 0) {
    const previous = parent.children[index - 1];
    if (previous.type === 'text') {
      previous.text += replacement.text;
      parent.children.splice(index, 1);
      node.parent = null;
      return;
    }
  }
  replacement.parent = parent;
  parent.children[index] = replacement;
  node.parent = null;
}

function absoluteUrl(base, href) {
  try {
    return new URL(href, base).href;
  } catch {
    return '';
  }
}

function replaceLinks(root, base) {
  const anchors = findAll(root, node => node.tag === 'a' && typeof node.attrs.href === 'string');
  for (const anchor of anchors) {
    if (!anchor.parent) continue;
    const href = anchor.attrs.href.trim();
    const label = cleanLabel(anchor).replace(/\[/g, '(').replace(/\]/g, ')');
    let text = label;
    if (href && !href.startsWith('#') && !href.toLowerCase().startsWith('javascript:')) {
      const target = absoluteUrl(base, href).replace(/ /g, '%20');
      if (/^https?:\/\//i.test(target)) text = `[${label || target}](${target})`;
    }
    replaceNode(anchor, { type: 'text', text, parent: null });
  }
}

function tableRows(table) {
  const rows = [];
  for (const row of findAll(table, node => node.tag === 'tr')) {
    let cells = row.children.filter(child => child.type === 'element' && (child.tag === 'th' || child.tag === 'td'));
    if (cells.length === 0) cells = findAll(row, child => child.tag === 'th' || child.tag === 'td');
    const values = cells.map(cell => cleanLabel(cell).replace(/\|/g, '\\|'));
    if (values.length > 0) rows.push(values);
  }
  return rows;
}

function markdownTable(table) {
  const rows = tableRows(table);
  if (rows.length === 0) return '';
  const header = rows[0];
  const body = rows.slice(1);
  const width = Math.max(header.length, ...body.map(values => values.length));
  const pad = values => values.concat(Array(width - values.length).fill(''));
  const lines = [
    `| ${pad(header).join(' | ')} |`,
    `| ${Array(width).fill('---').join(' | ')} |`
  ];
  for (const values of body) lines.push(`| ${pad(values).join(' | ')} |`);
  return lines.join('\n');
}

function replaceTables(root) {
  const tables = findAll(root, node => {
    if (node.tag !== 'table') return false;
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (parent.tag === 'table') return false;
    }
    return true;
  });
  for (const table of tables) {
    if (!table.parent) continue;
    const markdown = markdownTable(table);
    replaceNode(table, { type: 'text', text: markdown ? `\n\n${markdown}\n\n` : '', parent: null });
  }
}

function addBlockBreaks(root) {
  const blocks = findAll(root, node => BLOCK_TAGS.has(node.tag));
  for (const block of blocks) appendChild(block, { type: 'text', text: '\n', parent: null });
}

function removeElements(root) {
  const targets = findAll(root, node => REMOVE_TAGS.has(node.tag));
  for (const target of targets) {
    const parent = target.parent;
    if (!parent) continue;
    const index = parent.children.indexOf(target);
    if (index !== -1) parent.children.splice(index, 1);
    target.parent = null;
  }
}

export function extractText(html, base) {
  const root = parseHtml(html);
  removeElements(root);
  replaceLinks(root, base);
  replaceTables(root);
  addBlockBreaks(root);

  let text = nodeText(root);
  text = text.replace(/[ \t]+/g, ' ');
  text = text.replace(/ *\n */g, '\n');
  text = text.replace(/\n{3,}/g, '\n\n');
  return text.trim();
}

export function labelWithout(node, excludeClass) {
  return textWithout(node, item => hasClass(item, excludeClass)).replace(/\s+/g, ' ').trim();
}
