const TARGET_LABEL_SEPARATOR = '->';

function cleanText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function normalizeRect(rect) {
  if (!rect || typeof rect !== 'object') return null;
  const left = Number(rect.left);
  const top = Number(rect.top);
  const right = Number(rect.right);
  const bottom = Number(rect.bottom);
  if (![left, top, right, bottom].every(Number.isFinite)) return null;
  return {
    left,
    top,
    right,
    bottom,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top)
  };
}

function rounded(value) {
  return Number.isFinite(value) ? Math.round(value * 10) / 10 : 0;
}

export function parseTutorialLineSpec(value) {
  const text = cleanText(value);
  if (!text) return { target: '', label: '' };
  const separator = text.indexOf(TARGET_LABEL_SEPARATOR);
  if (separator === -1) return { target: '', label: text };
  const target = text.slice(0, separator).trim();
  const label = text.slice(separator + TARGET_LABEL_SEPARATOR.length).trim();
  return { target, label: label || target };
}

export function selectorFallbacks(selector) {
  const source = String(selector ?? '');
  const selectors = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  let escaped = false;
  const push = end => {
    const part = source.slice(start, end).trim();
    if (part) selectors.push(part);
    start = end + 1;
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (character === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
      continue;
    }
    if (character === '(' || character === '[') {
      depth += 1;
      continue;
    }
    if (character === ')' || character === ']') {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (character === ',' && depth === 0) push(index);
  }
  const tail = source.slice(start).trim();
  if (tail) selectors.push(tail);
  return selectors;
}

function parseSelectorChain(selector) {
  const source = String(selector ?? '').trim();
  const compounds = [];
  const combinators = [];
  let current = '';
  let depth = 0;
  let quote = '';
  let escaped = false;
  let pendingExplicit = '';
  const finishCompound = () => {
    if (!current) return;
    if (compounds.length > 0) combinators.push(pendingExplicit || ' ');
    compounds.push(current);
    current = '';
    pendingExplicit = '';
  };
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    if (escaped) {
      current += character;
      escaped = false;
      continue;
    }
    if (character === '\\') {
      current += character;
      escaped = true;
      continue;
    }
    if (quote) {
      current += character;
      if (character === quote) quote = '';
      continue;
    }
    if (character === '"' || character === "'") {
      current += character;
      quote = character;
      continue;
    }
    if (character === '(' || character === '[') {
      depth += 1;
      current += character;
      continue;
    }
    if (character === ')' || character === ']') {
      depth = Math.max(0, depth - 1);
      current += character;
      continue;
    }
    if (depth > 0) {
      current += character;
      continue;
    }
    if (/\s/.test(character)) {
      finishCompound();
      continue;
    }
    if (character === '>' || character === '+' || character === '~') {
      finishCompound();
      pendingExplicit = character;
      continue;
    }
    current += character;
  }
  finishCompound();
  return { compounds, combinators };
}

function joinSelectorPrefix(chain, count) {
  if (count <= 0) return '';
  let result = chain.compounds[0];
  for (let index = 1; index < count; index += 1) {
    const combinator = chain.combinators[index - 1] || ' ';
    result += combinator === ' ' ? ` ${chain.compounds[index]}` : ` ${combinator} ${chain.compounds[index]}`;
  }
  return result;
}

export function selectorRelaxations(selector) {
  const fallbacks = selectorFallbacks(selector);
  if (fallbacks.length === 0) return [];
  const chains = fallbacks.map(fallback => ({ fallback, chain: parseSelectorChain(fallback) }));
  let maxLength = 0;
  for (const item of chains) maxLength = Math.max(maxLength, item.chain.compounds.length);
  const candidates = [];
  const seen = new Set();
  for (let remove = 0; remove < maxLength; remove += 1) {
    for (const item of chains) {
      const count = item.chain.compounds.length - remove;
      if (count < 1) continue;
      const candidate = remove === 0 ? item.fallback : joinSelectorPrefix(item.chain, count);
      if (!candidate || seen.has(candidate)) continue;
      seen.add(candidate);
      candidates.push(candidate);
    }
  }
  return candidates;
}

export function parseTutorialLineArguments(args) {
  if (typeof args === 'string') return parseTutorialLineSpec(args);
  if (!args || typeof args !== 'object') return { target: '', label: '' };
  if (typeof args.spec === 'string') return parseTutorialLineSpec(args.spec);
  const target = cleanText(args.target);
  const label = cleanText(args.label);
  return { target, label: label || target };
}

function parsedToolArguments(part) {
  let args = {};
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
    } catch {
      args = { spec: raw };
    }
  }
  return args;
}

export function tutorialCalloutFromPart(part) {
  return parseTutorialLineArguments(parsedToolArguments(part));
}

export function tutorialSidebarAnchorSide(card) {
  const extensions = card?.extensions;
  if (!extensions || typeof extensions !== 'object' || Array.isArray(extensions)) return '';
  const tavern = extensions.little_tavern;
  if (!tavern || typeof tavern !== 'object' || Array.isArray(tavern)) return '';
  const side = typeof tavern.sidebar_anchor === 'string' ? tavern.sidebar_anchor.trim().toLowerCase() : '';
  return side === 'left' || side === 'right' ? side : '';
}

const MIN_TILT = Math.PI / 6;

export function calloutAimAngle(dx, dy, seed = 1) {
  const raw = Math.atan2(dy, dx);
  const horizontalSign = seed % 2 === 0 ? 1 : -1;
  if (Math.abs(raw) < MIN_TILT) {
    return (raw === 0 ? horizontalSign : Math.sign(raw)) * MIN_TILT;
  }
  if (Math.PI - Math.abs(raw) < MIN_TILT) {
    const sign = raw === Math.PI || raw === -Math.PI ? horizontalSign : Math.sign(raw);
    return sign * (Math.PI - MIN_TILT);
  }
  return raw;
}

export function buildTutorialCalloutGeometry(options = {}) {
  const rects = (Array.isArray(options.labelRects) ? options.labelRects : [])
    .map(normalizeRect)
    .filter(rect => rect && rect.width > 0 && rect.height > 0)
    .sort((left, right) => left.top - right.top || left.left - right.left);
  if (rects.length === 0) return null;

  const underlineOffset = Number.isFinite(options.underlineOffset) ? options.underlineOffset : 1;
  const padding = Number.isFinite(options.padding) ? options.padding : 16;
  const seed = Number.isFinite(options.seed) ? options.seed : 1;
  const underlineY = rect => rect.bottom + underlineOffset;
  const underlines = rects.map(rect => ({
    x1: rect.left,
    y1: underlineY(rect),
    x2: rect.right,
    y2: underlineY(rect)
  }));

  const target = normalizeRect(options.targetRect);
  if (!target || target.width <= 0 || target.height <= 0) {
    return { underlines, connector: null, ring: null, arrow: null };
  }

  const centerX = target.left + target.width / 2;
  const centerY = target.top + target.height / 2;
  let sourceRect = rects[0];
  let sourceDistance = Infinity;
  for (const rect of rects) {
    const gapX = centerX < rect.left ? rect.left - centerX : (centerX > rect.right ? centerX - rect.right : 0);
    const gapY = centerY < rect.top ? rect.top - centerY : (centerY > rect.bottom ? centerY - rect.bottom : 0);
    const distance = gapX + gapY;
    if (distance < sourceDistance) {
      sourceDistance = distance;
      sourceRect = rect;
    }
  }

  const startAtRight = centerX >= sourceRect.left + sourceRect.width / 2;
  const startX = startAtRight ? sourceRect.right : sourceRect.left;
  const startY = underlineY(sourceRect);
  const radiusX = target.width / 2 + padding;
  const radiusY = target.height / 2 + padding;
  const aimAngle = calloutAimAngle(centerX - startX, centerY - startY, seed);
  const aimX = Math.cos(aimAngle);
  const aimY = Math.sin(aimAngle);
  const ringScale = 1 / Math.hypot(aimX / radiusX, aimY / radiusY);
  const landingX = centerX - aimX * ringScale;
  const landingY = centerY - aimY * ringScale;
  const available = (landingX - startX) * aimX + (landingY - startY) * aimY;
  if (available <= 0.5) {
    return {
      underlines,
      connector: null,
      ring: {
        cx: centerX,
        cy: centerY,
        rx: radiusX,
        ry: radiusY
      },
      arrow: null
    };
  }
  const arrowGap = ringWobbleLimit({ rx: radiusX, ry: radiusY }) + 9;
  const gap = Math.min(arrowGap, Math.max(0, available - 1));
  const tipX = landingX - aimX * gap;
  const tipY = landingY - aimY * gap;
  const span = Math.hypot(tipX - startX, tipY - startY);
  const departureDirection = startAtRight ? 1 : -1;
  const departureHandle = Math.min(Math.max(14, span * 0.32), Math.max(1, span * 0.75));
  const arrivalHandle = Math.min(Math.max(8, span * 0.42), Math.max(1, span * 0.6));
  const control1 = {
    x: startX + departureDirection * departureHandle,
    y: startY
  };
  const control2 = {
    x: tipX - aimX * arrivalHandle,
    y: tipY - aimY * arrivalHandle
  };
  const barbLength = 13;
  const barbAngle = 0.55;
  const backX = -aimX;
  const backY = -aimY;
  const cos = Math.cos(barbAngle);
  const sin = Math.sin(barbAngle);

  return {
    underlines,
    connector: {
      start: { x: startX, y: startY },
      end: { x: tipX, y: tipY },
      control1,
      control2
    },
    ring: {
      cx: centerX,
      cy: centerY,
      rx: radiusX,
      ry: radiusY
    },
    arrow: {
      tip: { x: tipX, y: tipY },
      left: {
        x: tipX + (backX * cos - backY * sin) * barbLength,
        y: tipY + (backX * sin + backY * cos) * barbLength
      },
      right: {
        x: tipX + (backX * cos + backY * sin) * barbLength,
        y: tipY + (-backX * sin + backY * cos) * barbLength
      }
    }
  };
}

export function underlinePathData(geometry) {
  if (!geometry) return '';
  return (geometry.underlines || [])
    .map(underline => `M ${rounded(underline.x1)} ${rounded(underline.y1)} L ${rounded(underline.x2)} ${rounded(underline.y2)}`)
    .join(' ');
}

export function connectorPathData(geometry) {
  return curvePathData(geometry?.connector);
}

export function calloutPathData(geometry) {
  const underline = underlinePathData(geometry);
  const connector = connectorPathData(geometry);
  return [underline, connector].filter(Boolean).join(' ');
}

function lerpPoint(from, to, amount) {
  return {
    x: from.x + (to.x - from.x) * amount,
    y: from.y + (to.y - from.y) * amount
  };
}

function cubicPoint(curve, amount) {
  const inverse = 1 - amount;
  const startWeight = inverse * inverse * inverse;
  const firstControlWeight = 3 * inverse * inverse * amount;
  const secondControlWeight = 3 * inverse * amount * amount;
  const endWeight = amount * amount * amount;
  return {
    x: curve.start.x * startWeight + curve.control1.x * firstControlWeight
      + curve.control2.x * secondControlWeight + curve.end.x * endWeight,
    y: curve.start.y * startWeight + curve.control1.y * firstControlWeight
      + curve.control2.y * secondControlWeight + curve.end.y * endWeight
  };
}

function connectorStubAmount(connector, maxLength) {
  const samples = 64;
  let previous = connector.start;
  let previousAmount = 0;
  let previousLength = 0;
  for (let index = 1; index <= samples; index += 1) {
    const amount = index / samples;
    const point = cubicPoint(connector, amount);
    const length = previousLength + Math.hypot(point.x - previous.x, point.y - previous.y);
    if (length >= maxLength) {
      const span = length - previousLength;
      const ratio = span > 0 ? (maxLength - previousLength) / span : 0;
      return previousAmount + (amount - previousAmount) * Math.max(0, Math.min(1, ratio));
    }
    previous = point;
    previousAmount = amount;
    previousLength = length;
  }
  return 1;
}

export function connectorStubGeometry(geometry, maxLength = 32) {
  const connector = geometry?.connector;
  if (!connector) return null;
  const limit = Number.isFinite(maxLength) ? Math.max(0, maxLength) : 32;
  const amount = connectorStubAmount(connector, limit);
  const firstControl = lerpPoint(connector.start, connector.control1, amount);
  const middleControl = lerpPoint(connector.control1, connector.control2, amount);
  const lastControl = lerpPoint(connector.control2, connector.end, amount);
  const firstJoin = lerpPoint(firstControl, middleControl, amount);
  const secondJoin = lerpPoint(middleControl, lastControl, amount);
  const end = lerpPoint(firstJoin, secondJoin, amount);
  return {
    start: connector.start,
    control1: firstControl,
    control2: firstJoin,
    end
  };
}

function curvePathData(curve) {
  if (!curve) return '';
  return `M ${rounded(curve.start.x)} ${rounded(curve.start.y)} `
    + `C ${rounded(curve.control1.x)} ${rounded(curve.control1.y)}, `
    + `${rounded(curve.control2.x)} ${rounded(curve.control2.y)}, `
    + `${rounded(curve.end.x)} ${rounded(curve.end.y)}`;
}

function ringWobbleLimit(ring) {
  return Math.min(10, Math.min(ring.rx, ring.ry) * 0.18);
}

function seededRandom(seed) {
  let state = (Number.isFinite(seed) ? Math.floor(seed) : 1) >>> 0;
  if (state === 0) state = 0x9e3779b9;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

function smoothOpenPath(points) {
  if (!points.length) return '';
  if (points.length === 1) return `M ${rounded(points[0].x)} ${rounded(points[0].y)}`;
  let data = `M ${rounded(points[0].x)} ${rounded(points[0].y)}`;
  for (let index = 0; index < points.length - 1; index += 1) {
    const previous = points[Math.max(0, index - 1)];
    const current = points[index];
    const next = points[index + 1];
    const following = points[Math.min(points.length - 1, index + 2)];
    const control1 = {
      x: current.x + (next.x - previous.x) / 6,
      y: current.y + (next.y - previous.y) / 6
    };
    const control2 = {
      x: next.x - (following.x - current.x) / 6,
      y: next.y - (following.y - current.y) / 6
    };
    data += ` C ${rounded(control1.x)} ${rounded(control1.y)}, ${rounded(control2.x)} ${rounded(control2.y)}, ${rounded(next.x)} ${rounded(next.y)}`;
  }
  return data;
}

export function handDrawnRingPath(ring, seed = 1) {
  if (!ring) return '';
  const random = seededRandom(seed);
  const count = 18;
  const startAngle = random() * Math.PI * 2;
  const closureOffset = (random() - 0.5) * 0.8;
  const sweep = Math.PI * 2 + closureOffset;
  const phase = random() * Math.PI * 2;
  const amplitude = ringWobbleLimit(ring);
  const points = [];
  for (let index = 0; index <= count; index += 1) {
    const angle = startAngle + (index / count) * sweep;
    const wobble = (
      Math.sin(angle * 2 + phase) * 0.5
      + Math.sin(angle * 3 - phase * 1.7) * 0.3
      + (random() - 0.5) * 0.4
    ) * amplitude;
    points.push({
      x: ring.cx + (ring.rx + wobble) * Math.cos(angle),
      y: ring.cy + (ring.ry + wobble) * Math.sin(angle)
    });
  }
  return smoothOpenPath(points);
}

export function calloutMarkup(geometry, options = {}) {
  if (!geometry) return '';
  const id = typeof options.id === 'string' && /^[a-zA-Z0-9_-]+$/.test(options.id)
    ? options.id
    : 'tutorial-wisp-line';
  const seed = Number.isFinite(options.seed) ? options.seed : 1;
  const active = options.active !== false;
  const underline = underlinePathData(geometry);
  const connectorGeometry = active ? geometry.connector : connectorStubGeometry(geometry, 32);
  const connector = active ? connectorPathData(geometry) : curvePathData(connectorGeometry);
  const ring = active && geometry.ring ? handDrawnRingPath(geometry.ring, seed) : '';
  const gradient = connectorGeometry
    ? active
      ? `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" `
        + `x1="${rounded(connectorGeometry.start.x)}" y1="${rounded(connectorGeometry.start.y)}" `
        + `x2="${rounded(connectorGeometry.end.x)}" y2="${rounded(connectorGeometry.end.y)}">`
        + '<stop offset="0%" class="tutorial-wisp-stop" stop-opacity="1"></stop>'
        + '<stop offset="5%" class="tutorial-wisp-stop" stop-opacity="1"></stop>'
        + '<stop offset="30%" class="tutorial-wisp-stop" stop-opacity="0.22"></stop>'
        + '<stop offset="70%" class="tutorial-wisp-stop" stop-opacity="0.22"></stop>'
        + '<stop offset="95%" class="tutorial-wisp-stop" stop-opacity="1"></stop>'
        + '<stop offset="100%" class="tutorial-wisp-stop" stop-opacity="1"></stop>'
        + '</linearGradient></defs>'
      : `<defs><linearGradient id="${id}" gradientUnits="userSpaceOnUse" `
        + `x1="${rounded(connectorGeometry.start.x)}" y1="${rounded(connectorGeometry.start.y)}" `
        + `x2="${rounded(connectorGeometry.end.x)}" y2="${rounded(connectorGeometry.end.y)}">`
        + '<stop offset="0%" class="tutorial-wisp-stop" stop-opacity="1"></stop>'
        + '<stop offset="100%" class="tutorial-wisp-stop" stop-opacity="0"></stop>'
        + '</linearGradient></defs>'
    : '';
  const underlinePath = underline
    ? `<path class="tutorial-wisp-stroke" d="${underline}"></path>`
    : '';
  const connectorPath = connector
    ? `<path class="tutorial-wisp-stroke tutorial-wisp-connector${active ? '' : ' tutorial-wisp-connector-stub'}" style="stroke: url(#${id})" d="${connector}"></path>`
    : '';
  const ringPath = ring
    ? `<path class="tutorial-wisp-stroke tutorial-wisp-ring" d="${ring}"></path>`
    : '';
  const arrow = active && geometry.arrow
    ? `<path class="tutorial-wisp-arrow" d="M ${rounded(geometry.arrow.left.x)} ${rounded(geometry.arrow.left.y)} `
      + `L ${rounded(geometry.arrow.tip.x)} ${rounded(geometry.arrow.tip.y)} `
      + `L ${rounded(geometry.arrow.right.x)} ${rounded(geometry.arrow.right.y)}"></path>`
    : '';
  return `<g>${gradient}${underlinePath}${connectorPath}${ringPath}${arrow}</g>`;
}
