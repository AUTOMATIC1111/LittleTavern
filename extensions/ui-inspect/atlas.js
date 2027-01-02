const STATE_CLASSES = new Set([
  'active',
  'disabled',
  'open',
  'hidden',
  'selected',
  'changed-field',
  'is-dragging',
  'is-collapsed',
  'is-changed',
  'is-deleted',
  'match'
]);

let cachedSource = '';
let cachedDocument = null;

function cssEscape(value) {
  const text = String(value);
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(text);
  return text.replace(/[^a-zA-Z0-9_-]/g, character => `\\${character}`);
}

function isUnique(selector, root, element) {
  try {
    const matches = root.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === element;
  } catch {
    return false;
  }
}

function preferredClasses(element) {
  const classes = Array.from(element.classList);
  const stable = classes.filter(name => !STATE_CLASSES.has(name));
  return stable.length ? stable : classes;
}

function simpleCandidates(element) {
  const candidates = [];
  const tag = element.tagName.toLowerCase();
  if (element.id) candidates.push(`#${cssEscape(element.id)}`);
  const classes = preferredClasses(element);
  for (const name of classes) candidates.push(`.${cssEscape(name)}`);
  for (const name of classes) candidates.push(`${tag}.${cssEscape(name)}`);
  if (classes.length > 1) {
    candidates.push(classes.map(name => `.${cssEscape(name)}`).join(''));
    candidates.push(tag + classes.map(name => `.${cssEscape(name)}`).join(''));
  }
  for (const attribute of Array.from(element.attributes || [])) {
    if (!attribute.name.startsWith('data-') || !attribute.value) continue;
    const value = attribute.value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    candidates.push(`[${attribute.name}="${value}"]`);
  }
  return [...new Set(candidates)];
}

function simpleUniqueSelector(element, root) {
  for (const selector of simpleCandidates(element)) {
    if (isUnique(selector, root, element)) return selector;
  }
  return '';
}

function nthOfType(element) {
  const parent = element.parentElement;
  if (!parent) return 1;
  const siblings = Array.from(parent.children).filter(child => child.tagName === element.tagName);
  return siblings.indexOf(element) + 1;
}

function readableSegment(element) {
  if (element.id) return `#${cssEscape(element.id)}`;
  const classes = preferredClasses(element);
  if (classes.length) return classes.map(name => `.${cssEscape(name)}`).join('');
  return element.tagName.toLowerCase();
}

function scopedSelector(ancestorSelector, ancestor, element, root) {
  const tag = element.tagName.toLowerCase();
  const classes = preferredClasses(element);
  const leafOptions = [
    ...classes.map(name => `.${cssEscape(name)}`),
    ...classes.map(name => `${tag}.${cssEscape(name)}`),
    tag
  ];
  const trySelector = selector => (isUnique(selector, root, element) ? selector : '');
  for (const leaf of leafOptions) {
    const found = trySelector(`${ancestorSelector} ${leaf}`);
    if (found) return found;
  }
  const nth = nthOfType(element);
  for (const leaf of leafOptions) {
    const found = trySelector(`${ancestorSelector} ${leaf}:nth-of-type(${nth})`);
    if (found) return found;
  }
  const chain = [];
  let current = element;
  while (current && current !== ancestor) {
    chain.unshift(current);
    current = current.parentElement;
  }
  const path = chain.map(readableSegment).join(' ');
  const found = trySelector(`${ancestorSelector} ${path}`);
  if (found) return found;
  const indexed = chain.map(item => `${readableSegment(item)}:nth-of-type(${nthOfType(item)})`).join(' ');
  return trySelector(`${ancestorSelector} ${indexed}`);
}

function baseUniqueSelector(element, root) {
  const direct = simpleUniqueSelector(element, root);
  if (direct) return direct;
  let ancestor = element.parentElement;
  while (ancestor && ancestor !== root.documentElement) {
    const ancestorSelector = simpleUniqueSelector(ancestor, root);
    if (ancestorSelector) {
      const scoped = scopedSelector(ancestorSelector, ancestor, element, root);
      if (scoped) return scoped;
    }
    ancestor = ancestor.parentElement;
  }
  const chain = [];
  let current = element;
  while (current && current !== root.documentElement) {
    chain.unshift(current);
    current = current.parentElement;
  }
  const fallback = chain
    .map(item => `${readableSegment(item)}:nth-of-type(${nthOfType(item)})`)
    .join(' > ');
  if (isUnique(fallback, root, element)) return fallback;
  const tags = chain.map(item => item.tagName.toLowerCase()).join(' > ');
  return isUnique(tags, root, element) ? tags : fallback;
}

function tabScopeFor(element, root) {
  if (!element || typeof element.closest !== 'function') return null;
  const container = element.closest('.tab-panel, .chat-sidebar, .character-sidebar');
  if (!container) return null;
  const tabClass = Array.from(container.classList).find(name => /^tab-(?!panel$)/.test(name));
  if (!tabClass) return null;
  const base = container.classList.contains('tab-panel')
    ? 'tab-panel'
    : (container.classList.contains('chat-sidebar') ? 'chat-sidebar' : 'character-sidebar');
  const tabSelector = `.${cssEscape(tabClass)}`;
  const containerSelector = `.${base}.${cssEscape(tabClass)}`;
  return isUnique(containerSelector, root, container)
    ? { container, tabSelector, containerSelector }
    : null;
}

function panelScopeFor(element) {
  if (!element || typeof element.closest !== 'function') return null;
  const settingsPanel = element.closest('.settings-options');
  if (settingsPanel) {
    const categoryClass = Array.from(settingsPanel.classList).find(name => /^settings-category-/.test(name));
    if (categoryClass) return { container: settingsPanel, selector: `.${cssEscape(categoryClass)}` };
  }
  const contextPanel = element.closest('.context-builder-panel');
  if (contextPanel) {
    const tabClass = Array.from(contextPanel.classList).find(name => /^edit-tab-/.test(name));
    if (tabClass) return { container: contextPanel, selector: `.${cssEscape(tabClass)}` };
  }
  const characterPanel = element.closest('.character-edit-panel');
  if (characterPanel) {
    const tabClass = Array.from(characterPanel.classList).find(name => /^tab-(?!char$)/.test(name));
    if (tabClass) return { container: characterPanel, selector: `.${cssEscape(tabClass)}` };
  }
  return null;
}

function uniqueSelector(element, root) {
  const scope = tabScopeFor(element, root);
  if (scope && scope.container === element) return scope.containerSelector;
  const panelScope = panelScopeFor(element);
  const base = baseUniqueSelector(element, root);
  if (!base) return base;
  let result = base;
  if (panelScope && !base.includes(panelScope.selector)) {
    const panelPrefixed = `${panelScope.selector} ${base}`;
    if (isUnique(panelPrefixed, root, element)) result = panelPrefixed;
  }
  if (scope) {
    const hasTab = result.includes(scope.tabSelector) || result.includes(scope.containerSelector);
    if (!hasTab) {
      for (const tabSelector of [scope.tabSelector, scope.containerSelector]) {
        const candidate = `${tabSelector} ${result}`;
        if (isUnique(candidate, root, element)) return candidate;
      }
    }
  }
  return result;
}

function ancestorTrail(element) {
  const trail = [];
  let current = element;
  while (current && current.nodeType === 1 && trail.length < 14) {
    trail.unshift(readableSegment(current));
    current = current.parentElement;
  }
  return trail.join(' > ');
}

export function parseAtlasDocument(html) {
  const source = typeof html === 'string' ? html : '';
  if (!source) throw new Error('No UI atlas HTML provided.');
  if (source === cachedSource && cachedDocument) return cachedDocument;
  const Parser = globalThis.DOMParser || globalThis.window?.DOMParser;
  if (typeof Parser !== 'function') throw new Error('DOMParser is not available.');
  cachedSource = source;
  cachedDocument = new Parser().parseFromString(source, 'text/html');
  return cachedDocument;
}

function atlasRegex(query, options = {}) {
  if (query instanceof RegExp) {
    const flags = query.flags.includes('g') ? query.flags : `${query.flags}g`;
    return new RegExp(query.source, flags);
  }
  const raw = String(query ?? '');
  if (options.regex === true) {
    const flags = typeof options.flags === 'string' ? options.flags : 'i';
    return new RegExp(raw, flags.includes('g') ? flags : `${flags}g`);
  }
  const needle = raw.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!needle) return null;
  const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(escaped, 'gi');
}

const SEARCH_ATTRIBUTES = ['aria-label', 'aria-placeholder', 'title', 'placeholder', 'alt'];

export function searchAtlasPage(query, options = {}) {
  const root = options.document || parseAtlasDocument(options.html);
  const regex = atlasRegex(query, options);
  if (!regex) return { results: [], total: 0, offset: 0, limit: 0 };
  const rawOffset = Number(options.offset);
  const offset = Number.isFinite(rawOffset) ? Math.max(0, Math.floor(rawOffset)) : 0;
  const rawLimit = Number(options.limit);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.floor(rawLimit))) : 10;
  const elementRoot = options.elementRoot ?? (typeof document !== 'undefined' ? document.body : null);
  const results = [];
  const seen = new Set();
  const selectorCache = new Map();
  let total = 0;
  const selectorFor = element => {
    let selector = selectorCache.get(element);
    if (selector === undefined) {
      selector = uniqueSelector(element, root);
      selectorCache.set(element, selector);
    }
    return selector;
  };
  const consider = (element, rawText) => {
    const text = String(rawText ?? '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    regex.lastIndex = 0;
    let match;
    while ((match = regex.exec(text)) !== null) {
      const index = match.index;
      const length = match[0].length;
      const selector = selectorFor(element);
      const key = `${selector}|${text}`;
      if (selector && !seen.has(key)) {
        seen.add(key);
        if (total >= offset && results.length < limit) {
          const start = Math.max(0, index - 40);
          const end = Math.min(text.length, index + Math.max(length, 0) + 40);
          results.push({
            selector,
            elem: elementRoot ? elementRoot.querySelector(selector) : null,
            text: (start > 0 ? '...' : '') + text.slice(start, end) + (end < text.length ? '...' : ''),
            context: ancestorTrail(element)
          });
        }
        total += 1;
      }
      if (length === 0) regex.lastIndex += 1;
    }
  };
  for (const element of Array.from(root.querySelectorAll('*'))) {
    if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(element.tagName)) continue;
    for (const child of Array.from(element.childNodes || [])) {
      if (child.nodeType === 3) consider(element, child.nodeValue);
    }
    for (const attribute of SEARCH_ATTRIBUTES) {
      const value = element.getAttribute?.(attribute);
      if (value) consider(element, value);
    }
  }
  return { results, total, offset, limit };
}

function clampInteger(value, fallback, minimum, maximum) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(number)));
}

function normalizedText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function surroundingText(element, chars) {
  if (chars <= 0) return '';
  const own = normalizedText(element.textContent);
  const anchor = own || normalizedText(
    element.getAttribute('aria-label')
    || element.getAttribute('title')
    || element.getAttribute('placeholder')
    || element.getAttribute('name')
  );
  const parent = element.parentElement;
  if (!parent) return '';
  const source = normalizedText(parent.textContent);
  if (!source) return '';
  const found = anchor ? source.indexOf(anchor) : -1;
  const index = found >= 0 ? found : 0;
  const anchorLength = found >= 0 ? anchor.length : 0;
  const anchorLimit = Math.max(chars, 80);
  const displayAnchor = anchor.length > anchorLimit ? `${anchor.slice(0, anchorLimit)}...` : anchor;
  const start = Math.max(0, index - chars);
  const end = Math.min(source.length, index + anchorLength + chars);
  const before = source.slice(start, index);
  const middle = anchorLength > 0 ? `[${displayAnchor}]` : '';
  const after = source.slice(index + anchorLength, end);
  return `${start > 0 ? '...' : ''}${before}${middle}${after}${end < source.length ? '...' : ''}`;
}

export function inspectAtlas(selector, options = {}) {
  const target = String(selector ?? '').trim();
  if (!target) return 'Selector is required.';
  const root = options.document || parseAtlasDocument(options.html);
  let matches;
  try {
    matches = root.querySelectorAll(target);
  } catch {
    return `Invalid selector: ${target}`;
  }
  if (matches.length === 0) return `No elements match selector: ${target}`;
  if (matches.length > 1) return `${matches.length} elements match selector ${target}; use a more specific selector.`;
  const element = matches[0];
  const maxChars = clampInteger(options.maxChars, 4000, 200, 16000);
  const contextChars = clampInteger(options.contextChars, 120, 0, 500);
  const html = String(element.outerHTML || '');
  const clipped = html.length > maxChars
    ? `${html.slice(0, maxChars)}\n... (truncated at ${maxChars} characters)`
    : html;
  const context = surroundingText(element, contextChars);
  const parts = [target, '', 'HTML:', clipped];
  if (context) parts.push('', 'Surrounding text:', context);
  return parts.join('\n');
}
