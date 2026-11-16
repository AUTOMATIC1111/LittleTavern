export function escapeHtml(text) {
  return text ? text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;') : "";
}

const LATEX_SYMBOLS = {
  'rightarrow': '→',
  'leftarrow': '←',
  'leftrightarrow': '↔',
  'Rightarrow': '⇒',
  'Leftarrow': '⇐',
  'Leftrightarrow': '⇔',
  'pm': '±',
  'infty': '∞',
  'times': '×',
  'div': '÷',
  'approx': '≈',
  'neq': '≠',
  'leq': '≤',
  'geq': '≥',
  'alpha': 'α',
  'beta': 'β',
  'gamma': 'γ',
  'Delta': 'Δ',
  'pi': 'π',
  'theta': 'θ'
};

function completeDraftMarkers(text) {
  const stack = [];
  let index = 0;

  while (index < text.length) {
    if (text.startsWith('&quot;', index)) {
      if (stack[stack.length - 1] === '&quot;') stack.pop();
      else stack.push('&quot;');
      index += 6;
      continue;
    }
    if (text.startsWith('**', index)) {
      if (stack[stack.length - 1] === '**') stack.pop();
      else stack.push('**');
      index += 2;
      continue;
    }
    if (text[index] === '*') {
      if (stack[stack.length - 1] === '*') stack.pop();
      else stack.push('*');
      index += 1;
      continue;
    }
    if (text[index] === '“') {
      stack.push('”');
      index += 1;
      continue;
    }
    if (text[index] === '”') {
      if (stack[stack.length - 1] === '”') stack.pop();
      index += 1;
      continue;
    }
    index += 1;
  }

  return text + stack.reverse().join('');
}

function formatText(text, draft = false) {
  const source = draft ? completeDraftMarkers(text) : text;
  return source
    .replace(/\$\\([a-zA-Z]+)\$/g, (match, cmd) => LATEX_SYMBOLS[cmd] || match)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\b__([^_]+)__\b/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/\b_([^_]+)_\b/g, '<em>$1</em>')
    .replace(/&quot;([\s\S]*?)&quot;/g, '<span class="quoted">&quot;$1&quot;</span>')
    .replace(/“([\s\S]*?)”/g, '<span class="quoted">“$1”</span>');
}

function normalizeImageUrl(value) {
  const url = String(value ?? '').trim();
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (/^\/\//.test(url)) return url;
  if (/^\/(?!\/)/.test(url)) return url;
  return '';
}

function parseImageToken(text, open) {
  const marker = text.indexOf('](', open + 2);
  if (marker === -1) return null;
  const urlStart = marker + 2;
  let depth = 0;
  let end = -1;

  for (let index = urlStart; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') depth += 1;
    else if (char === ')') {
      if (depth === 0) {
        end = index;
        break;
      }
      depth -= 1;
    }
  }

  if (end === -1) return null;
  const alt = text.slice(open + 2, marker);
  const target = text.slice(urlStart, end).trim().split(/\s+/)[0];
  const url = normalizeImageUrl(target);
  if (!url) return null;
  return { alt, url, end };
}

function inlineFormatting(text, images, draft = false) {
  let html = '';
  let index = 0;

  while (index < text.length) {
    const codeOpen = text.indexOf('`', index);
    const imageOpen = images ? text.indexOf('![', index) : -1;
    let open = -1;
    let kind = '';

    if (codeOpen !== -1 && (imageOpen === -1 || codeOpen < imageOpen)) {
      open = codeOpen;
      kind = 'code';
    } else if (imageOpen !== -1) {
      open = imageOpen;
      kind = 'image';
    }

    if (open === -1) {
      html += formatText(text.slice(index), draft);
      break;
    }

    if (kind === 'code') {
      const close = text.indexOf('`', open + 1);
      if (close === -1) {
        html += formatText(text.slice(index), draft);
        break;
      }
      html += formatText(text.slice(index, open));
      html += `<code>${text.slice(open + 1, close)}</code>`;
      index = close + 1;
      continue;
    }

    const image = parseImageToken(text, open);
    if (!image) {
      html += formatText(text.slice(index, open + 2));
      index = open + 2;
      continue;
    }

    html += formatText(text.slice(index, open));
    html += `<img class="markdown-image" src="${image.url}" alt="${image.alt}" loading="lazy" referrerpolicy="no-referrer">`;
    index = image.end + 1;
  }

  return html;
}

function indentationWidth(whitespace) {
  return whitespace.replace(/\t/g, '    ').length;
}

function listTag(item) {
  return /^\d/.test(item.marker) ? 'ol' : 'ul';
}

function renderListLevel(items, start, indent, images, draft) {
  const tag = listTag(items[start]);
  const startNumber = tag === 'ol' ? parseInt(items[start].marker, 10) : 1;
  const startAttr = tag === 'ol' && Number.isFinite(startNumber) && startNumber > 1 ? ` start="${startNumber}"` : '';
  let html = `<${tag}${startAttr}>`;
  let index = start;

  while (index < items.length) {
    const item = items[index];
    if (item.indent < indent) break;
    if (item.indent > indent) break;
    if (listTag(item) !== tag) break;

    const itemIndex = index;
    index += 1;
    html += `<li>${inlineFormatting(escapeHtml(item.text), images, draft && itemIndex === items.length - 1)}`;

    while (index < items.length && items[index].indent > indent) {
      const nestedIndent = items[index].indent;
      const [nestedHtml, nextIndex] = renderListLevel(items, index, nestedIndent, images, draft);
      html += nestedHtml;
      index = nextIndex;
    }

    html += '</li>';
  }

  html += `</${tag}>`;
  return [html, index];
}

function renderList(items, images, draft) {
  let html = '';
  let index = 0;

  while (index < items.length) {
    const [levelHtml, nextIndex] = renderListLevel(items, index, items[index].indent, images, draft);
    html += levelHtml;
    index = nextIndex;
  }

  return html;
}

export class MarkdownStreamParser {
  constructor(options = {}) {
    this.buffer = "";
    this.block = null;
    this.images = options.images !== false;
  }

  processLine(line, block) {
    const trimmed = line.trim();

    if (block?.type === 'code') {
      if (trimmed.startsWith('```')) {
        return { html: this.renderBlock(block), nextBlock: null };
      }
      return { html: "", nextBlock: { ...block, content: [...block.content, line] } };
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      return { html: this.renderBlock(block), nextBlock: { type: 'code', content: [], lang } };
    }

    const listMatch = line.match(/^(\s*)([-*+]|\d+\.)\s+(.*)$/);
    if (listMatch) {
      const item = {
        indent: indentationWidth(listMatch[1]),
        marker: listMatch[2],
        text: listMatch[3]
      };

      if (block?.type === 'list') {
        return { html: "", nextBlock: { ...block, items: [...block.items, item] } };
      }
      return { html: this.renderBlock(block), nextBlock: { type: 'list', items: [item] } };
    }

    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      const cells = trimmed.slice(1, -1).split('|').map(c => c.trim());
      const isSep = cells.every(c => /^:?-+:?$/.test(c));

      if (block?.type === 'table') {
        if (isSep) return { html: "", nextBlock: { ...block, hasHeader: true } };
        return { html: "", nextBlock: { ...block, content: [...block.content, cells] } };
      }
      return {
        html: this.renderBlock(block),
        nextBlock: { type: 'table', content: isSep ? [] : [cells], hasHeader: isSep }
      };
    }

    const html = this.renderBlock(block);

    if (trimmed === '') {
      return { html: html + '<div class="markdown-spacer"></div>', nextBlock: null };
    }
    if (/^(?:-{3,}|_{3,}|\*{3,})$/.test(trimmed)) {
      return { html: html + '<hr class="markdown-hr">', nextBlock: null };
    }
    const headerMatch = trimmed.match(/^(#{1,6})\s+(.*)$/);
    if (headerMatch) {
      const lvl = headerMatch[1].length;
      const hHtml = `<h${lvl}>${inlineFormatting(escapeHtml(headerMatch[2]), this.images)}</h${lvl}>`;
      return { html: html + hHtml, nextBlock: null };
    }

    if (block?.type === 'paragraph') {
      return { html: "", nextBlock: { ...block, content: [...block.content, line] } };
    }
    return { html, nextBlock: { type: 'paragraph', content: [line] } };
  }

  renderBlock(block, draft = false) {
    if (!block) return "";
    const { type, content, lang, hasHeader } = block;

    if (type === 'code') {
      const codeEscaped = content.map(escapeHtml).join('\n');
      const langEscaped = escapeHtml(lang);
      return `<pre class="markdown-code-block"><code class="language-${langEscaped}">${codeEscaped}</code></pre>`;
    }
    if (type === 'list') {
      return renderList(block.items, this.images, draft);
    }
    if (type === 'table') {
      if (content.length === 0) return "";
      let html = '<div class="table-container"><table class="ai-rendered-table">';
      const startIndex = (hasHeader && content.length > 0) ? 1 : 0;

      if (hasHeader && content.length > 0) {
        const ths = content[0].map(cell => `<th>${inlineFormatting(escapeHtml(cell), this.images)}</th>`).join('');
        html += `<thead><tr>${ths}</tr></thead>`;
      }
      html += '<tbody>';
      for (let i = startIndex; i < content.length; i++) {
        const tds = content[i].map(cell => `<td>${inlineFormatting(escapeHtml(cell), this.images)}</td>`).join('');
        html += `<tr>${tds}</tr>`;
      }
      html += '</tbody></table></div>';
      return html;
    }
    if (type === 'paragraph') {
      const body = content.map(escapeHtml).join('<br>');
      return `<p class="markdown-paragraph">${inlineFormatting(body, this.images, draft)}</p>`;
    }
    return "";
  }

  feed(chunk) {
    this.buffer += chunk.replace(/\r\n?/g, '\n');
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop();

    const finalizedHtml = [];
    for (const line of lines) {
      const result = this.processLine(line, this.block);
      if (result.html) finalizedHtml.push(result.html);
      this.block = result.nextBlock;
    }

    return {
      newHtmlLines: finalizedHtml.filter(Boolean),
      currentLineHtml: this.getDraftHtml()
    };
  }

  getDraftHtml() {
    if (!this.buffer) return this.renderBlock(this.block);
    const result = this.processLine(this.buffer, this.block);
    const draft = result.nextBlock?.type === 'paragraph' || result.nextBlock?.type === 'list';
    return (result.html || "") + this.renderBlock(result.nextBlock, draft);
  }

  flush() {
    const finalizedHtml = [];
    if (this.buffer) {
      finalizedHtml.push(...this.feed('\n').newHtmlLines);
    }
    if (this.block) {
      finalizedHtml.push(this.renderBlock(this.block));
      this.block = null;
    }
    return finalizedHtml.filter(Boolean);
  }
}

export function parseMarkdown(text, options = {}) {
  const source = String(text ?? '');
  if (!source.trim()) return "";
  const parser = new MarkdownStreamParser(options);
  const html = parser.feed(`${source}\n`).newHtmlLines;
  return [...html, ...parser.flush()].join('');
}
