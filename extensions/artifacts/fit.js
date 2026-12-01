export const FIT_SCALES = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4, 0.35, 0.3];
export const FIT_MIN_LINES = 3;
export const FIT_COVERAGE = 0.7;
export const DEFAULT_MIN_FONT_SIZE = '6pt';

const FIT_SLACK = 0.5;
const fittedScales = new WeakMap();
const CSS_SIZE = /^(?:\d*\.)?\d+(?:px|pt|pc|in|cm|mm|q|rem|em|ex|ch|lh|rlh|vw|vh|vi|vb|vmin|vmax|svw|svh|lvw|lvh|dvw|dvh|cqw|cqh|cqi|cqb|cqmin|cqmax|%)$/i;

const FONT_PROPERTIES = [
  'fontFamily',
  'fontWeight',
  'fontStyle',
  'fontStretch',
  'fontVariant',
  'fontVariantCaps',
  'fontVariantLigatures',
  'fontVariantNumeric',
  'fontVariantEastAsian',
  'fontFeatureSettings',
  'fontKerning',
  'fontOpticalSizing',
  'fontSizeAdjust',
  'fontVariationSettings',
  'letterSpacing',
  'wordSpacing',
  'textTransform',
  'textIndent',
  'textRendering'
];

export function artifactBodyLines(text) {
  return String(text ?? '')
    .split('\n')
    .filter(line => line.trim() !== '');
}

export function normalizeMinFontSize(value, fallback = DEFAULT_MIN_FONT_SIZE) {
  const text = String(value ?? '').trim().replace(/\s+/g, '').toLowerCase();
  if (!text) return fallback;
  const withUnit = /^(?:\d*\.)?\d+$/.test(text) ? `${text}pt` : text;
  return CSS_SIZE.test(withUnit) ? withUnit : fallback;
}

export function chooseArtifactFitScale(widths, available, options = {}) {
  const scales = Array.isArray(options.scales) ? options.scales : FIT_SCALES;
  const coverage = Number.isFinite(options.coverage) ? options.coverage : FIT_COVERAGE;
  const minLines = Number.isFinite(options.minLines) ? options.minLines : FIT_MIN_LINES;
  const minScale = Number.isFinite(options.minScale) ? options.minScale : 0;

  if (!Number.isFinite(available) || available <= 0) return 1;
  if (!Array.isArray(widths)) return 1;

  const measured = widths.filter(width => Number.isFinite(width) && width > 0);
  if (measured.length < minLines) return 1;

  for (const scale of scales) {
    if (scale < minScale) continue;
    const fitting = measured.filter(width => width * scale <= available + FIT_SLACK).length;
    if (fitting / measured.length >= coverage) return scale;
  }

  return 1;
}

function contentWidth(element, style) {
  const left = parseFloat(style.paddingLeft) || 0;
  const right = parseFloat(style.paddingRight) || 0;
  return element.clientWidth - left - right;
}

function resolveFontSize(element, value, fallback) {
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return fallback;
  const probe = document.createElement('span');
  probe.style.position = 'absolute';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.fontSize = value;
  element.appendChild(probe);
  const size = parseFloat(getComputedStyle(probe).fontSize);
  probe.remove();
  return Number.isFinite(size) && size > 0 ? size : fallback;
}

function createProbe(style, fontSize) {
  const probe = document.createElement('span');
  for (const property of FONT_PROPERTIES) {
    const value = style[property];
    if (value) probe.style[property] = value;
  }
  probe.style.fontSize = `${fontSize}px`;
  probe.style.position = 'absolute';
  probe.style.top = '0';
  probe.style.left = '-99999px';
  probe.style.visibility = 'hidden';
  probe.style.pointerEvents = 'none';
  probe.style.whiteSpace = 'pre';
  probe.style.display = 'inline-block';
  return probe;
}

function measureWidths(element, style, fontSize, lines) {
  const probe = createProbe(style, fontSize);
  element.parentNode.appendChild(probe);
  try {
    return lines.map(line => {
      probe.textContent = line.trimEnd();
      return probe.getBoundingClientRect().width;
    });
  } finally {
    probe.remove();
  }
}

export function fitArtifactText(element, options = {}) {
  if (!element || element.nodeType !== 1 || !element.parentNode) return;

  if (options.autoFit === false) {
    element.style.fontSize = '';
    fittedScales.delete(element);
    return;
  }

  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return;

  const minFontSize = typeof options.minFontSize === 'string' && options.minFontSize.trim()
    ? options.minFontSize.trim()
    : DEFAULT_MIN_FONT_SIZE;
  const previous = fittedScales.get(element);
  element.style.fontSize = '';

  const style = getComputedStyle(element);
  const baseSize = parseFloat(style.fontSize);
  const available = contentWidth(element, style);
  const lines = artifactBodyLines(element.textContent);

  if (!(baseSize > 0) || !(available > 0) || lines.length < FIT_MIN_LINES) {
    if (previous && available <= 0 && baseSize > 0) element.style.fontSize = `${baseSize * previous}px`;
    else fittedScales.delete(element);
    return;
  }

  const widths = measureWidths(element, style, baseSize, lines);
  const minSize = resolveFontSize(element, minFontSize, 0);
  const minScale = minSize > 0 ? minSize / baseSize : 0;
  const scale = chooseArtifactFitScale(widths, available, { minScale });

  if (scale < 1) {
    element.style.fontSize = `${baseSize * scale}px`;
    fittedScales.set(element, scale);
  } else {
    fittedScales.delete(element);
  }
}
