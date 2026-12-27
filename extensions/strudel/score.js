const MAX_SCORE_EVENTS = 50000;
const MAX_EVENT_VALUE_KEYS = 64;
const MAX_EVENT_VALUE_ARRAY = 256;
const MAX_EVENT_LOC_RANGES = 1024;
const MAX_EVENT_KEY_LENGTH = 256;
const MAX_EVENT_STRING_LENGTH = 4096;
const MAX_SCORE_VALUE_ENTRIES = 200000;
const MAX_SCORE_LOC_RANGES = 200000;
const MAX_SCORE_STRING_LENGTH = 2000000;

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function finiteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function nonNegativeNumber(value) {
  return finiteNumber(value) && value >= 0;
}

function chargeString(budget, length) {
  budget.stringChars += length;
  if (budget.stringChars > MAX_SCORE_STRING_LENGTH) throw new Error('Strudel returned an oversized score');
}

function cleanValue(value, budget) {
  if (!isRecord(value)) return {};
  const clean = {};
  let keyCount = 0;
  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;
    keyCount += 1;
    if (keyCount > MAX_EVENT_VALUE_KEYS) throw new Error('Strudel returned an oversized event value');
    if (key.length > MAX_EVENT_KEY_LENGTH) throw new Error('Strudel returned an oversized event value');
    chargeString(budget, key.length);
    const entry = value[key];
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    if (typeof entry === 'string') {
      if (entry.length > MAX_EVENT_STRING_LENGTH) throw new Error('Strudel returned an oversized event value');
      chargeString(budget, entry.length);
      budget.valueEntries += 1;
      if (budget.valueEntries > MAX_SCORE_VALUE_ENTRIES) throw new Error('Strudel returned an oversized score');
      clean[key] = entry;
    } else if (typeof entry === 'boolean') {
      budget.valueEntries += 1;
      if (budget.valueEntries > MAX_SCORE_VALUE_ENTRIES) throw new Error('Strudel returned an oversized score');
      clean[key] = entry;
    } else if (finiteNumber(entry)) {
      budget.valueEntries += 1;
      if (budget.valueEntries > MAX_SCORE_VALUE_ENTRIES) throw new Error('Strudel returned an oversized score');
      clean[key] = entry;
    } else if (Array.isArray(entry)) {
      if (entry.length > MAX_EVENT_VALUE_ARRAY) throw new Error('Strudel returned an oversized event value');
      let stringChars = 0;
      let valid = true;
      for (const item of entry) {
        if (typeof item === 'string') {
          if (item.length > MAX_EVENT_STRING_LENGTH) throw new Error('Strudel returned an oversized event value');
          stringChars += item.length;
        } else if (typeof item !== 'boolean' && !finiteNumber(item)) {
          valid = false;
        }
      }
      chargeString(budget, stringChars);
      budget.valueEntries += entry.length + 1;
      if (budget.valueEntries > MAX_SCORE_VALUE_ENTRIES) throw new Error('Strudel returned an oversized score');
      if (valid) clean[key] = entry.slice();
    } else {
      budget.valueEntries += 1;
      if (budget.valueEntries > MAX_SCORE_VALUE_ENTRIES) throw new Error('Strudel returned an oversized score');
    }
  }
  return clean;
}

export function sanitizeScore(value) {
  if (!isRecord(value)) throw new Error('Strudel returned an invalid score');
  if (!finiteNumber(value.version)) throw new Error('Strudel returned an invalid score version');
  if (!finiteNumber(value.cps) || value.cps <= 0) throw new Error('Strudel returned an invalid tempo');
  if (!nonNegativeNumber(value.loopDuration) || !nonNegativeNumber(value.musicalLength)) {
    throw new Error('Strudel returned invalid timing metadata');
  }
  if (!Array.isArray(value.events)) throw new Error('Strudel returned no events');
  if (value.events.length > MAX_SCORE_EVENTS) throw new Error('Strudel pattern produced too many events');
  if (Array.isArray(value.sounds) && value.sounds.length > MAX_SCORE_EVENTS) {
    throw new Error('Strudel returned too many sounds');
  }
  const budget = { valueEntries: 0, locRanges: 0, stringChars: 0 };
  const events = value.events.map(event => {
    if (!isRecord(event) || !nonNegativeNumber(event.t) || !nonNegativeNumber(event.d)) {
      throw new Error('Strudel returned an invalid event');
    }
    if (Array.isArray(event.loc) && event.loc.length > MAX_EVENT_LOC_RANGES) {
      throw new Error('Strudel returned an oversized event location list');
    }
    if (Array.isArray(event.loc)) {
      budget.locRanges += event.loc.length;
      if (budget.locRanges > MAX_SCORE_LOC_RANGES) throw new Error('Strudel returned an oversized score');
    }
    const loc = Array.isArray(event.loc)
      ? event.loc
        .map(range => {
          if (!Array.isArray(range) || range.length < 2) return null;
          const start = range[0];
          const end = range[1];
          if (!finiteNumber(start) || !finiteNumber(end)) return null;
          return [start, end];
        })
        .filter(Boolean)
      : [];
    return { t: event.t, d: event.d, value: cleanValue(event.value, budget), loc };
  });
  const sounds = [];
  if (Array.isArray(value.sounds)) {
    for (const sound of value.sounds) {
      if (typeof sound !== 'string') continue;
      if (sound.length > MAX_EVENT_STRING_LENGTH) throw new Error('Strudel returned an oversized sound name');
      chargeString(budget, sound.length);
      sounds.push(sound);
    }
  }
  return {
    version: value.version,
    cps: value.cps,
    events,
    loopDuration: value.loopDuration,
    musicalLength: value.musicalLength,
    eventCount: events.length,
    sounds
  };
}
