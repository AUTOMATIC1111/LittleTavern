const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) {
    crc ^= bytes[index];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunkHeader(type, length) {
  const header = new Uint8Array(12 + length);
  const view = new DataView(header.buffer);
  view.setUint32(0, length);
  for (let index = 0; index < 4; index += 1) header[4 + index] = type.charCodeAt(index);
  return { header, view };
}

function textChunk(keyword, text) {
  const encoder = new TextEncoder();
  const keywordBytes = encoder.encode(keyword);
  const textBytes = encoder.encode(text);
  const dataLength = keywordBytes.length + 1 + textBytes.length;
  const { header, view } = chunkHeader('tEXt', dataLength);
  header.set(keywordBytes, 8);
  header[8 + keywordBytes.length] = 0;
  header.set(textBytes, 9 + keywordBytes.length);
  view.setUint32(8 + dataLength, crc32(header.subarray(4, 8 + dataLength)));
  return header;
}

function bytesToBase64(bytes) {
  let binary = '';
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return btoa(binary);
}

function chunkEnd(bytes, offset) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return offset + 12 + view.getUint32(offset);
}

function insertCardChunks(png, card) {
  const json = JSON.stringify(card);
  const encoded = bytesToBase64(new TextEncoder().encode(json));
  const chunks = [textChunk('chara', encoded)];
  if (card?.spec === 'chara_card_v3') chunks.push(textChunk('ccv3', encoded));
  const insertAt = chunkEnd(png, 8);
  const output = new Uint8Array(png.length + chunks.reduce((total, chunk) => total + chunk.length, 0));
  output.set(png.subarray(0, insertAt), 0);
  let offset = insertAt;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  output.set(png.subarray(insertAt), offset);
  return output;
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Failed to load avatar'));
    image.src = url;
  });
}

function nameHue(name) {
  let hash = 0;
  for (const character of String(name ?? '')) hash = (hash * 31 + character.codePointAt(0)) >>> 0;
  return hash % 360;
}

function drawPlaceholder(context, width, height, name) {
  const hue = nameHue(name);
  const gradient = context.createLinearGradient(0, 0, width, height);
  gradient.addColorStop(0, `hsl(${hue}, 42%, 32%)`);
  gradient.addColorStop(1, `hsl(${(hue + 45) % 360}, 38%, 16%)`);
  context.fillStyle = gradient;
  context.fillRect(0, 0, width, height);

  const label = String(name ?? '').trim() || 'Character';
  context.fillStyle = 'rgba(255, 255, 255, 0.92)';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.font = `600 ${Math.round(width * 0.09)}px "Noto Sans", system-ui, sans-serif`;
  const lines = label.length > 22 ? [label.slice(0, 21) + '…'] : [label];
  lines.forEach((line, index) => {
    context.fillText(line, width / 2, height / 2 + index * width * 0.12);
  });
  context.fillStyle = 'rgba(255, 255, 255, 0.5)';
  context.font = `400 ${Math.round(width * 0.038)}px "Noto Sans", system-ui, sans-serif`;
  context.fillText('LittleTavern', width / 2, height / 2 + width * 0.18);
}

async function portraitPng(card, avatarUrl) {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  let image = null;
  if (avatarUrl) {
    try {
      image = await loadImage(avatarUrl);
    } catch {
      image = null;
    }
  }

  if (image) {
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    context.drawImage(image, 0, 0);
  } else {
    canvas.width = 512;
    canvas.height = 768;
    drawPlaceholder(context, canvas.width, canvas.height, card?.data?.name ?? card?.name);
  }

  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('Failed to render character image');
  return new Uint8Array(await blob.arrayBuffer());
}

export function applyCharacterExportSpec(card, setting) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return card;
  if (setting !== 'ccv2' && setting !== 'ccv3') return card;
  const spec = setting === 'ccv3' ? 'chara_card_v3' : 'chara_card_v2';
  const version = setting === 'ccv3' ? '3.0' : '2.0';
  if (card.data && typeof card.data === 'object' && !Array.isArray(card.data)) {
    return { ...card, spec, spec_version: version };
  }
  const data = { ...card };
  delete data.spec;
  delete data.spec_version;
  return { spec, spec_version: version, data };
}

export async function characterCardPng(card, avatarUrl) {
  const png = await portraitPng(card, avatarUrl);
  const signature = png.subarray(0, PNG_SIGNATURE.length);
  if (signature.some((byte, index) => byte !== PNG_SIGNATURE[index])) {
    throw new Error('Rendered character image is not a PNG');
  }
  return new Blob([insertCardChunks(png, card)], { type: 'image/png' });
}

export function characterCardName(card) {
  const name = card?.data?.name ?? card?.name;
  return String(name ?? '').trim() || 'character';
}

export function characterFileName(name, extension) {
  const base = String(name ?? '')
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
  return `${base || 'character'}.${extension}`;
}
