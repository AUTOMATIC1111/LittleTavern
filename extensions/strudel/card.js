const MAX_CARD_SOUNDS = 200;
const MAX_CARD_TITLE = 120;
const MAX_CARD_CODE = 20000;

function normalizeCardSound(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const title = String(value.title ?? '').trim();
  const code = String(value.code ?? '');
  if (!title || title.length > MAX_CARD_TITLE || code.length > MAX_CARD_CODE) return null;
  return { title, code };
}

export function readCardSounds(extensions) {
  const list = extensions?.little_tavern_strudel?.sounds ?? extensions?.strudel?.sounds;
  if (!Array.isArray(list)) return [];
  return list.map(normalizeCardSound).filter(Boolean).slice(0, MAX_CARD_SOUNDS);
}

export function writeCardSounds(extensions, sounds) {
  const base = extensions && typeof extensions === 'object' && !Array.isArray(extensions)
    ? { ...extensions }
    : {};
  const legacy = base.strudel && typeof base.strudel === 'object' && !Array.isArray(base.strudel)
    ? base.strudel
    : {};
  const current = base.little_tavern_strudel && typeof base.little_tavern_strudel === 'object' && !Array.isArray(base.little_tavern_strudel)
    ? base.little_tavern_strudel
    : {};
  const strudel = { ...legacy, ...current };
  const normalized = (Array.isArray(sounds) ? sounds : []).map(normalizeCardSound).filter(Boolean).slice(0, MAX_CARD_SOUNDS);

  delete base.strudel;
  if (normalized.length) {
    strudel.sounds = normalized;
  } else {
    delete strudel.sounds;
  }

  if (Object.keys(strudel).length) base.little_tavern_strudel = strudel;
  else delete base.little_tavern_strudel;

  return base;
}
