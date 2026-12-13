export const CORE_CONTEXT_MODES = Object.freeze([
  Object.freeze({
    id: 'core.generation',
    owner: 'core',
    ownerName: 'Core',
    mode: 'generation',
    label: 'Reply',
    description: 'Normal assistant replies and swipes.',
    order: 0
  }),
  Object.freeze({
    id: 'core.inspect',
    owner: 'core',
    ownerName: 'Core',
    mode: 'inspect',
    label: 'Inspect',
    description: 'Read-only context used by previews, tools, and extension requests.',
    order: 1
  })
]);

function labelKey(value) {
  return String(value ?? '').trim().toLowerCase();
}

function ownerLabel(entry) {
  return entry.ownerName || entry.owner || 'Core';
}

export function contextModeDisplayEntries(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const labelCounts = new Map();
  for (const entry of list) {
    const key = labelKey(entry.label);
    labelCounts.set(key, (labelCounts.get(key) || 0) + 1);
  }
  const suffixed = list.map(entry => {
    const key = labelKey(entry.label);
    if ((labelCounts.get(key) || 0) <= 1) return { ...entry, displayLabel: entry.label };
    return { ...entry, displayLabel: `${entry.label} (${ownerLabel(entry)})` };
  });
  const displayCounts = new Map();
  for (const entry of suffixed) {
    const key = labelKey(entry.displayLabel);
    displayCounts.set(key, (displayCounts.get(key) || 0) + 1);
  }
  return suffixed.map(entry => {
    const key = labelKey(entry.displayLabel);
    if ((displayCounts.get(key) || 0) <= 1) return entry;
    return {
      ...entry,
      displayLabel: `${entry.label} (${ownerLabel(entry)}: ${entry.mode})`
    };
  });
}
