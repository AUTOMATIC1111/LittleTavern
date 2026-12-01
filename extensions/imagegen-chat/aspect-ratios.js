export const DEFAULT_ASPECT_RATIOS = '16:9, 4:3, 1:1, 3:4, 9:16';

const MAX_ASPECT_RATIOS = 12;
const MAX_RATIO = 32;

export function aspectRatioList(value) {
  const text = typeof value === 'string' ? value : '';
  const seen = new Set();
  const ratios = [];
  for (const part of text.split(/[,;\n]+/)) {
    const match = /^([0-9]+(?:\.[0-9]+)?)\s*:\s*([0-9]+(?:\.[0-9]+)?)$/.exec(part.trim());
    if (!match) continue;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!(width > 0) || !(height > 0)) continue;
    const ratio = width / height;
    if (ratio > MAX_RATIO || ratio < 1 / MAX_RATIO) continue;
    const key = ratio.toFixed(4);
    if (seen.has(key)) continue;
    seen.add(key);
    ratios.push(`${match[1]}:${match[2]}`);
    if (ratios.length >= MAX_ASPECT_RATIOS) break;
  }
  return ratios;
}
