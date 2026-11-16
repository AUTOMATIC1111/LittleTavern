const MAX_DICE = 100;
const MAX_SIDES = 1000;
const DIE_COLORS = ['#fbf8f2', '#f3ede1', '#eae0ce', '#e1d3bd', '#d5c4aa', '#c4ae8d', '#b39b77'];
const DIE_STROKE = '#8a7a65';

function evaluate(source) {
  const expression = String(source || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!expression) throw new Error('A dice expression is required');

  const terms = [];
  let total = 0;
  const pattern = /([+-]?)(?:(\d*)d(\d+)|(\d+))/g;
  let match;
  let index = 0;

  while ((match = pattern.exec(expression)) !== null) {
    if (match.index !== index) throw new Error(`Unexpected text in dice expression: ${expression.slice(index, match.index)}`);
    index = pattern.lastIndex;
    const sign = match[1] === '-' ? -1 : 1;

    if (match[3]) {
      const count = match[2] ? Number(match[2]) : 1;
      const sides = Number(match[3]);
      if (!Number.isInteger(count) || count < 1 || count > MAX_DICE) {
        throw new Error(`Dice count must be between 1 and ${MAX_DICE}`);
      }
      if (!Number.isInteger(sides) || sides < 2 || sides > MAX_SIDES) {
        throw new Error(`Die sides must be between 2 and ${MAX_SIDES}`);
      }
      const rolls = [];
      for (let rollIndex = 0; rollIndex < count; rollIndex += 1) {
        rolls.push(Math.floor(Math.random() * sides) + 1);
      }
      const subtotal = rolls.reduce((sum, value) => sum + value, 0);
      total += sign * subtotal;
      terms.push({ type: 'dice', sign, count, sides, rolls, subtotal });
      continue;
    }

    const value = Number(match[4]);
    if (!Number.isSafeInteger(value)) throw new Error('Modifier is too large');
    total += sign * value;
    terms.push({ type: 'modifier', sign, value });
  }

  if (index !== expression.length) throw new Error(`Unexpected text in dice expression: ${expression.slice(index)}`);
  if (terms.length === 0) throw new Error('A dice expression is required');
  return { expression, total, terms };
}

function describeTerm(term, first) {
  if (term.type === 'modifier') {
    if (first && term.sign > 0) return String(term.value);
    return `${term.sign < 0 ? '-' : '+'}${term.value}`;
  }
  const sign = first && term.sign > 0 ? '' : (term.sign < 0 ? '-' : '+');
  return `${sign}${term.count}d${term.sides}[${term.rolls.join(', ')}]`;
}

function roll(args) {
  const { expression, total, terms } = evaluate(args?.roll);
  const reason = String(args?.reason ?? '').trim();
  const detail = terms.map((term, termIndex) => describeTerm(term, termIndex === 0)).join(' ');
  const label = reason || 'Roll';
  const content = `${label}: ${expression} = ${total}. ${detail}`;
  const display = `**${label}**: \`${expression}\` = **${total}**\n\n${detail}`;
  const dice = [];
  let modifier = 0;
  for (const term of terms) {
    if (term.type === 'dice') {
      for (const value of term.rolls) dice.push({ sides: term.sides, value });
    } else {
      modifier += term.sign * term.value;
    }
  }
  return { content, display, data: { expression, intent: reason || 'Roll', total, dice, modifier } };
}

function polar(cx, cy, r, deg) {
  const rad = (deg * Math.PI) / 180;
  return [+(cx + r * Math.cos(rad)).toFixed(2), +(cy + r * Math.sin(rad)).toFixed(2)];
}

function pointsText(points) {
  return points.map(point => `${point[0]},${point[1]}`).join(' ');
}

function roundedPolyPath(points, radius) {
  let path = '';
  const count = points.length;
  for (let index = 0; index < count; index += 1) {
    const previous = points[(index - 1 + count) % count];
    const current = points[index];
    const next = points[(index + 1) % count];
    const first = [previous[0] - current[0], previous[1] - current[1]];
    const second = [next[0] - current[0], next[1] - current[1]];
    const firstLength = Math.hypot(first[0], first[1]);
    const secondLength = Math.hypot(second[0], second[1]);
    const length = Math.min(radius, firstLength * 0.38, secondLength * 0.38);
    const start = [current[0] + (first[0] / firstLength) * length, current[1] + (first[1] / firstLength) * length];
    const end = [current[0] + (second[0] / secondLength) * length, current[1] + (second[1] / secondLength) * length];
    path += index === 0
      ? `M${start[0].toFixed(2)},${start[1].toFixed(2)} `
      : `L${start[0].toFixed(2)},${start[1].toFixed(2)} `;
    path += `Q${current[0].toFixed(2)},${current[1].toFixed(2)} ${end[0].toFixed(2)},${end[1].toFixed(2)} `;
  }
  return `${path}Z`;
}

function fisheyePoly(cx, cy, radius, startDeg, sides, bulgeRatio, roundRadius) {
  const points = [];
  const step = 360 / sides;
  const apothem = radius * Math.cos(Math.PI / sides);
  for (let index = 0; index < sides; index += 1) {
    const angle = startDeg + index * step;
    points.push(polar(cx, cy, radius, angle));
    if (bulgeRatio > 0) points.push(polar(cx, cy, apothem + radius * bulgeRatio, angle + step / 2));
  }
  return roundedPolyPath(points, roundRadius);
}

function regularPoly(cx, cy, radius, sides, startDeg, roundRadius) {
  const points = [];
  for (let index = 0; index < sides; index += 1) {
    points.push(polar(cx, cy, radius, startDeg + index * (360 / sides)));
  }
  return { points, path: roundedPolyPath(points, roundRadius) };
}

function defsBlock(uid, clipPath) {
  return `<defs>
    ${clipPath ? `<clipPath id="${uid}_clip"><path d="${clipPath}" /></clipPath>` : ''}
    <linearGradient id="${uid}_c" x1="20%" y1="15%" x2="80%" y2="85%">
      <stop offset="0%" stop-color="${DIE_COLORS[0]}" />
      <stop offset="55%" stop-color="${DIE_COLORS[1]}" />
      <stop offset="100%" stop-color="${DIE_COLORS[2]}" />
    </linearGradient>
    <radialGradient id="${uid}_r" cx="46%" cy="44%" r="56%">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
      <stop offset="100%" stop-color="${DIE_COLORS[3]}" stop-opacity="0.08" />
    </radialGradient>
  </defs>`;
}

function d20Svg(uid) {
  const colors = ['#fbf8f2', '#f3ede1', '#eae0ce', '#e1d3bd', '#d5c4aa', '#c8b394'];
  const radius = 47.5;
  const innerRadius = radius * 0.81;
  const cx = 50;
  const cy = 50;
  const outer = [0, 1, 2, 3, 4, 5].map(k => polar(cx, cy, radius * 1.2, -90 + k * 60));
  const inner = [0, 1, 2].map(k => polar(cx, cy, innerRadius, -90 + k * 120));
  const outerClip = fisheyePoly(cx, cy, radius, -90, 6, 0.04, 8.5);
  const innerPath = fisheyePoly(cx, cy, innerRadius, -90, 3, 0.09, 6);
  const outerFaces = [
    { points: [inner[0], outer[5], outer[0]], shade: colors[0] },
    { points: [inner[0], outer[0], outer[1]], shade: colors[1] },
    { points: [inner[2], outer[4], outer[5]], shade: colors[3] },
    { points: [inner[1], outer[1], outer[2]], shade: colors[3] },
    { points: [inner[2], outer[3], outer[4]], shade: colors[4] },
    { points: [inner[1], outer[2], outer[3]], shade: colors[4] }
  ];
  const midFaces = [
    { points: [[cx, cy], inner[2], outer[5], inner[0]], shade: colors[1] },
    { points: [[cx, cy], inner[0], outer[1], inner[1]], shade: colors[2] },
    { points: [[cx, cy], inner[1], outer[3], inner[2]], shade: colors[5] }
  ];

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-hidden="true">
    <defs>
      <clipPath id="${uid}_clip"><path d="${outerClip}" /></clipPath>
      <linearGradient id="${uid}_c" x1="20%" y1="15%" x2="80%" y2="85%">
        <stop offset="0%" stop-color="${colors[0]}" />
        <stop offset="55%" stop-color="${colors[1]}" />
        <stop offset="100%" stop-color="${colors[2]}" />
      </linearGradient>
      <radialGradient id="${uid}_r" cx="47%" cy="46%" r="55%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.55" />
        <stop offset="100%" stop-color="${colors[3]}" stop-opacity="0.06" />
      </radialGradient>
    </defs>
    <g clip-path="url(#${uid}_clip)">
      ${outerFaces.map(face => `<polygon points="${pointsText(face.points)}" fill="${face.shade}" />`).join('')}
      ${midFaces.map(face => `<polygon points="${pointsText(face.points)}" fill="${face.shade}" />`).join('')}
      <path d="${innerPath}" fill="url(#${uid}_c)" stroke="#ffffff" stroke-opacity="0.55" stroke-width="0.9" />
      <path d="${innerPath}" fill="url(#${uid}_r)" stroke="#8a7a65" stroke-opacity="0.16" stroke-width="0.7" />
    </g>
    <path d="${outerClip}" fill="none" stroke="#8a7a65" stroke-opacity="0.26" stroke-width="0.9" />
  </svg>`;
}

function pillowSquarePath(x, y, size, radius, bulge) {
  const x2 = x + size;
  const y2 = y + size;
  const mx = x + size / 2;
  const my = y + size / 2;
  const b = size * bulge;
  return `M ${x + radius},${y - b * 0.35} Q ${mx},${y - b} ${x2 - radius},${y - b * 0.35} Q ${x2},${y} ${x2 + b * 0.35},${y + radius} Q ${x2 + b},${my} ${x2 + b * 0.35},${y2 - radius} Q ${x2},${y2} ${x2 - radius},${y2 + b * 0.35} Q ${mx},${y2 + b} ${x + radius},${y2 + b * 0.35} Q ${x},${y2} ${x - b * 0.35},${y2 - radius} Q ${x - b},${my} ${x - b * 0.35},${y + radius} Q ${x},${y} ${x + radius},${y - b * 0.35} Z`;
}

function d6Svg(uid) {
  const outer = pillowSquarePath(6, 6, 88, 23, 0.04);
  const inner = pillowSquarePath(14, 14, 72, 18, 0.034);

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-label="6-sided die">
    ${defsBlock(uid, outer)}
    <g clip-path="url(#${uid}_clip)">
      <path d="${outer}" fill="${DIE_COLORS[3]}" />
      <polygon points="0,0 100,0 50,50 0,100" fill="#ffffff" fill-opacity="0.28" />
      <path d="${inner}" fill="url(#${uid}_c)" stroke="#ffffff" stroke-opacity="0.6" stroke-width="0.9" />
      <path d="${inner}" fill="url(#${uid}_r)" stroke="${DIE_STROKE}" stroke-opacity="0.16" stroke-width="0.7" />
    </g>
    <path d="${outer}" fill="none" stroke="${DIE_STROKE}" stroke-opacity="0.25" stroke-width="0.9" />
  </svg>`;
}

function d4Svg(uid) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-label="4-sided die">
    <defs>
      <clipPath id="${uid}_clip"><path d="M46.75,18.63 Q50.00,13.00 53.25,18.63 L89.19,80.87 Q92.44,86.50 85.94,86.50 L14.06,86.50 Q7.56,86.50 10.81,80.87 Z" /></clipPath>
      <linearGradient id="${uid}_front" x1="20%" y1="10%" x2="80%" y2="90%">
        <stop offset="0%" stop-color="#fcf9f3" />
        <stop offset="55%" stop-color="#f4ede0" />
        <stop offset="100%" stop-color="#ebe0ce" />
      </linearGradient>
      <radialGradient id="${uid}_glow" cx="48%" cy="48%" r="52%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
        <stop offset="100%" stop-color="#dfd0b9" stop-opacity="0.05" />
      </radialGradient>
    </defs>
    <g clip-path="url(#${uid}_clip)">
      <polygon points="50,62 -3.04,92.63 50,0.75" fill="#f4ede0" stroke="#f4ede0" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,62 50,0.75 103.04,92.63" fill="#dfd0b9" stroke="#dfd0b9" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,62 103.04,92.63 -3.04,92.63" fill="#b29978" stroke="#b29978" stroke-width="0.4" stroke-linejoin="round" />
      <path d="M47.75,27.90 Q50.00,24.00 52.25,27.90 L80.66,77.10 Q82.91,81.00 78.41,81.00 L21.59,81.00 Q17.09,81.00 19.34,77.10 Z" fill="url(#${uid}_front)" />
      <path d="M47.75,27.90 Q50.00,24.00 52.25,27.90 L80.66,77.10 Q82.91,81.00 78.41,81.00 L21.59,81.00 Q17.09,81.00 19.34,77.10 Z" fill="url(#${uid}_glow)" stroke="#ffffff" stroke-opacity="0.55" stroke-width="0.8" />
    </g>
    <path d="M46.75,18.63 Q50.00,13.00 53.25,18.63 L89.19,80.87 Q92.44,86.50 85.94,86.50 L14.06,86.50 Q7.56,86.50 10.81,80.87 Z" fill="none" stroke="#85745e" stroke-opacity="0.3" stroke-width="0.9" />
  </svg>`;
}

function d8Svg(uid) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-label="8-sided die">
    <defs>
      <clipPath id="${uid}_clip"><path d="M45.92,8.69 Q50.00,5.00 54.08,8.69 L87.92,39.31 Q92.00,43.00 90.07,48.15 L84.93,61.85 Q83.00,67.00 78.81,70.56 L54.19,91.44 Q50.00,95.00 45.81,91.44 L21.19,70.56 Q17.00,67.00 15.07,61.85 L9.93,48.15 Q8.00,43.00 12.08,39.31 Z" /></clipPath>
      <linearGradient id="${uid}_front" x1="20%" y1="10%" x2="80%" y2="90%">
        <stop offset="0%" stop-color="#fcf9f3" />
        <stop offset="55%" stop-color="#f4ede0" />
        <stop offset="100%" stop-color="#ebe0ce" />
      </linearGradient>
      <radialGradient id="${uid}_glow" cx="48%" cy="48%" r="52%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
        <stop offset="100%" stop-color="#dfd0b9" stop-opacity="0.05" />
      </radialGradient>
    </defs>
    <g clip-path="url(#${uid}_clip)">
      <polygon points="50,5 18,66 6,43" fill="#ebe0ce" stroke="#ebe0ce" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,5 94,43 82,66" fill="#d2bfa3" stroke="#d2bfa3" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="18,66 82,66 50,96" fill="#b29978" stroke="#b29978" stroke-width="0.4" stroke-linejoin="round" />
      <path d="M48.35,9.09 Q50.00,6.00 51.65,9.09 L80.35,62.91 Q82.00,66.00 78.50,66.00 L21.50,66.00 Q18.00,66.00 19.65,62.91 Z" fill="url(#${uid}_front)" />
      <path d="M48.35,9.09 Q50.00,6.00 51.65,9.09 L80.35,62.91 Q82.00,66.00 78.50,66.00 L21.50,66.00 Q18.00,66.00 19.65,62.91 Z" fill="url(#${uid}_glow)" stroke="#ffffff" stroke-opacity="0.55" stroke-width="0.8" />
    </g>
    <path d="M45.92,8.69 Q50.00,5.00 54.08,8.69 L87.92,39.31 Q92.00,43.00 90.07,48.15 L84.93,61.85 Q83.00,67.00 78.81,70.56 L54.19,91.44 Q50.00,95.00 45.81,91.44 L21.19,70.56 Q17.00,67.00 15.07,61.85 L9.93,48.15 Q8.00,43.00 12.08,39.31 Z" fill="none" stroke="#85745e" stroke-opacity="0.3" stroke-width="0.9" />
  </svg>`;
}

function d10Svg(uid) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-label="10-sided die">
    <defs>
      <clipPath id="${uid}_clip"><path d="M45.01,9.16 Q50.00,5.00 54.99,9.16 L87.01,35.84 Q92.00,40.00 92.00,46.50 L92.00,54.50 Q92.00,61.00 86.95,65.09 L55.05,90.91 Q50.00,95.00 44.95,90.91 L13.05,65.09 Q8.00,61.00 8.00,54.50 L8.00,46.50 Q8.00,40.00 12.99,35.84 Z" /></clipPath>
      <linearGradient id="${uid}_front" x1="20%" y1="10%" x2="80%" y2="90%">
        <stop offset="0%" stop-color="#fcf9f3" />
        <stop offset="55%" stop-color="#f4ede0" />
        <stop offset="100%" stop-color="#ebe0ce" />
      </linearGradient>
      <radialGradient id="${uid}_glow" cx="48%" cy="48%" r="52%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
        <stop offset="100%" stop-color="#dfd0b9" stop-opacity="0.05" />
      </radialGradient>
    </defs>
    <g clip-path="url(#${uid}_clip)">
      <polygon points="50,5 21,60 6,61 6,38" fill="#ebe0ce" stroke="#ebe0ce" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,5 94,38 94,61 79,60" fill="#d2bfa3" stroke="#d2bfa3" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="6,61 21,60 50,75 50,97" fill="#c3ad8d" stroke="#c3ad8d" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,75 79,60 94,61 50,97" fill="#b29978" stroke="#b29978" stroke-width="0.4" stroke-linejoin="round" />
      <path d="M48.11,9.52 Q50.00,6.00 51.89,9.52 L77.11,56.48 Q79.00,60.00 75.45,61.84 L53.55,73.16 Q50.00,75.00 46.45,73.16 L24.55,61.84 Q21.00,60.00 22.89,56.48 Z" fill="url(#${uid}_front)" />
      <path d="M48.11,9.52 Q50.00,6.00 51.89,9.52 L77.11,56.48 Q79.00,60.00 75.45,61.84 L53.55,73.16 Q50.00,75.00 46.45,73.16 L24.55,61.84 Q21.00,60.00 22.89,56.48 Z" fill="url(#${uid}_glow)" stroke="#ffffff" stroke-opacity="0.55" stroke-width="0.8" />
    </g>
    <path d="M45.01,9.16 Q50.00,5.00 54.99,9.16 L87.01,35.84 Q92.00,40.00 92.00,46.50 L92.00,54.50 Q92.00,61.00 86.95,65.09 L55.05,90.91 Q50.00,95.00 44.95,90.91 L13.05,65.09 Q8.00,61.00 8.00,54.50 L8.00,46.50 Q8.00,40.00 12.99,35.84 Z" fill="none" stroke="#85745e" stroke-opacity="0.3" stroke-width="0.9" />
  </svg>`;
}

function d12Svg(uid) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" aria-label="12-sided die">
    <defs>
      <clipPath id="${uid}_clip"><path d="M45.72,3.89 Q50.00,2.50 54.28,3.89 L73.64,10.18 Q77.92,11.57 80.57,15.21 L92.53,31.68 Q95.18,35.32 95.18,39.82 L95.18,60.18 Q95.18,64.68 92.53,68.32 L80.57,84.79 Q77.92,88.43 73.64,89.82 L54.28,96.11 Q50.00,97.50 45.72,96.11 L26.36,89.82 Q22.08,88.43 19.43,84.79 L7.47,68.32 Q4.82,64.68 4.82,60.18 L4.82,39.82 Q4.82,35.32 7.47,31.68 L19.43,15.21 Q22.08,11.57 26.36,10.18 Z" /></clipPath>
      <linearGradient id="${uid}_front" x1="20%" y1="10%" x2="80%" y2="90%">
        <stop offset="0%" stop-color="#fcf9f3" />
        <stop offset="55%" stop-color="#f4ede0" />
        <stop offset="100%" stop-color="#ebe0ce" />
      </linearGradient>
      <radialGradient id="${uid}_glow" cx="48%" cy="48%" r="52%">
        <stop offset="0%" stop-color="#ffffff" stop-opacity="0.52" />
        <stop offset="100%" stop-color="#dfd0b9" stop-opacity="0.05" />
      </radialGradient>
    </defs>
    <g clip-path="url(#${uid}_clip)">
      <polygon points="50,50 50,-9.38 106.47,31.65" fill="#f4ede0" stroke="#f4ede0" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,50 106.47,31.65 84.9,98.04" fill="#dfd0b9" stroke="#dfd0b9" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,50 84.9,98.04 15.1,98.04" fill="#b29978" stroke="#b29978" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,50 15.1,98.04 -6.47,31.65" fill="#c3ad8d" stroke="#c3ad8d" stroke-width="0.4" stroke-linejoin="round" />
      <polygon points="50,50 -6.47,31.65 50,-9.38" fill="#fcf9f3" stroke="#fcf9f3" stroke-width="0.4" stroke-linejoin="round" />
      <path d="M47.17,15.56 Q50.00,13.50 52.83,15.56 L81.88,36.66 Q84.71,38.72 83.63,42.05 L72.53,76.20 Q71.45,79.53 67.95,79.53 L32.05,79.53 Q28.55,79.53 27.47,76.20 L16.37,42.05 Q15.29,38.72 18.12,36.66 Z" fill="url(#${uid}_front)" />
      <path d="M47.17,15.56 Q50.00,13.50 52.83,15.56 L81.88,36.66 Q84.71,38.72 83.63,42.05 L72.53,76.20 Q71.45,79.53 67.95,79.53 L32.05,79.53 Q28.55,79.53 27.47,76.20 L16.37,42.05 Q15.29,38.72 18.12,36.66 Z" fill="url(#${uid}_glow)" stroke="#ffffff" stroke-opacity="0.55" stroke-width="0.8" />
    </g>
    <path d="M45.72,3.89 Q50.00,2.50 54.28,3.89 L73.64,10.18 Q77.92,11.57 80.57,15.21 L92.53,31.68 Q95.18,35.32 95.18,39.82 L95.18,60.18 Q95.18,64.68 92.53,68.32 L80.57,84.79 Q77.92,88.43 73.64,89.82 L54.28,96.11 Q50.00,97.50 45.72,96.11 L26.36,89.82 Q22.08,88.43 19.43,84.79 L7.47,68.32 Q4.82,64.68 4.82,60.18 L4.82,39.82 Q4.82,35.32 7.47,31.68 L19.43,15.21 Q22.08,11.57 26.36,10.18 Z" fill="none" stroke="#85745e" stroke-opacity="0.3" stroke-width="0.9" />
  </svg>`;
}

function parseRollPart(part) {
  if (part && part.data && typeof part.data === 'object') return part.data;

  let args = {};
  try {
    args = JSON.parse(part?.arguments || '{}');
  } catch {
    return null;
  }

  const expression = String(args.roll || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!expression) return null;
  const result = String(part?.result || '');
  const marker = `${expression} = `;
  const markerIndex = result.indexOf(marker);
  if (markerIndex === -1) return null;

  const rest = result.slice(markerIndex + marker.length);
  const totalMatch = rest.match(/^(-?\d+)/);
  if (!totalMatch) return null;

  const total = Number(totalMatch[1]);
  const detailIndex = rest.indexOf('. ');
  const detail = detailIndex === -1 ? '' : rest.slice(detailIndex + 2);
  const dice = [];
  let modifier = 0;
  const termPattern = /([+-]?)(?:(\d*)d(\d+)\[([^\]]+)\]|(\d+))/g;
  let match;

  while ((match = termPattern.exec(detail)) !== null) {
    const sign = match[1] === '-' ? -1 : 1;
    if (match[3]) {
      const sides = Number(match[3]);
      const values = match[4].split(',').map(item => Number(item.trim())).filter(Number.isFinite);
      for (const value of values) dice.push({ sides, value });
    } else if (match[5]) {
      modifier += sign * Number(match[5]);
    }
  }

  return { expression, intent: String(args.reason || 'Roll'), total, dice, modifier };
}

let dieCounter = 0;

export const RollCard = {
  props: ['part'],
  computed: {
    roll() {
      return parseRollPart(this.part);
    },
    intent() {
      const value = String(this.roll?.intent || 'Roll').trim();
      return value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Roll';
    },
    spec() {
      return String(this.roll?.expression || '').replace(/([+-])/g, ' $1 ');
    },
    dice() {
      const list = Array.isArray(this.roll?.dice) ? this.roll.dice : [];
      return list.map(die => {
        const sides = Number(die.sides) || 6;
        const value = Number(die.value) || 0;
        const uid = `roll_${++dieCounter}`;
        let svg;
        if (sides === 4) svg = d4Svg(uid);
        else if (sides === 8) svg = d8Svg(uid);
        else if (sides === 10) svg = d10Svg(uid);
        else if (sides === 12) svg = d12Svg(uid);
        else if (sides === 20) svg = d20Svg(uid);
        else svg = d6Svg(uid);
        const critical = sides === 20 ? (value === 20 ? 'crit-high' : value === 1 ? 'crit-low' : '') : '';
        const box = sides === 20
          ? 'd20-box'
          : sides === 4
            ? 'd4-box'
            : sides === 8
              ? 'd8-box'
              : sides === 10
                ? 'd10-box'
                : sides === 12
                  ? 'd12-box'
                  : 'd6-box';
        const num = sides === 4
          ? 'offset-d4'
          : sides === 8
            ? 'offset-d8'
            : sides === 10
              ? 'offset-d10'
              : (sides === 20 ? 'd20' : '');
        return { sides, value, svg, critical, box, num };
      });
    },
    modifierText() {
      const modifier = Number(this.roll?.modifier) || 0;
      if (modifier === 0) return '';
      return modifier > 0 ? `+ ${modifier}` : `\u2212 ${Math.abs(modifier)}`;
    },
    total() {
      return Number(this.roll?.total) || 0;
    },
    showTotal() {
      const diceCount = Array.isArray(this.roll?.dice) ? this.roll.dice.length : 0;
      const modifier = Number(this.roll?.modifier) || 0;
      return diceCount !== 1 || modifier !== 0;
    }
  },
  template: `
    <div v-if="roll" class="roll-card" :title="spec">
      <div class="roll-body">
        <div v-for="(die, dieIndex) in dice" :key="dieIndex" class="die" :class="[die.box, die.critical]">
          <div class="die-art" v-html="die.svg"></div>
          <span class="die-num" :class="die.num">{{ die.value }}</span>
        </div>
        <span v-if="modifierText" class="roll-num op-text">{{ modifierText }}</span>
        <template v-if="showTotal">
          <span class="equals-sign">=</span>
          <span class="roll-num total-val">{{ total }}</span>
        </template>
        <span class="roll-separator" aria-hidden="true"></span>
        <span class="roll-intent">{{ intent }}</span>
      </div>
    </div>
  `
};

export function setup(api) {
  return api.tools.register({
    id: 'roll',
    name: 'roll',
    description: 'Roll dice to resolve an uncertain outcome. Provide a dice expression such as 2d6+2, 1d20, or 3d8-1, and a short reason for the roll.',
    parameters: {
      type: 'object',
      properties: {
        roll: {
          type: 'string',
          description: 'Dice expression such as 2d6+2, 1d20, or 3d8-1.'
        },
        reason: {
          type: 'string',
          description: 'Short reason for the roll, for example sneaking past Ivy.'
        }
      },
      required: ['roll', 'reason'],
      additionalProperties: false
    },
    component: RollCard,
    execute(args) {
      return roll(args);
    }
  });
}
