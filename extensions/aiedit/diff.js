export function diffLines(before, after) {
  const left = String(before ?? '').split('\n');
  const right = String(after ?? '').split('\n');
  const rows = left.length;
  const cols = right.length;
  const table = Array.from({ length: rows + 1 }, () => Array.from({ length: cols + 1 }, () => 0));
  for (let row = rows - 1; row >= 0; row -= 1) {
    for (let col = cols - 1; col >= 0; col -= 1) {
      table[row][col] = left[row] === right[col]
        ? table[row + 1][col + 1] + 1
        : Math.max(table[row + 1][col], table[row][col + 1]);
    }
  }
  const lines = [];
  let row = 0;
  let col = 0;
  while (row < rows && col < cols) {
    if (left[row] === right[col]) {
      lines.push({ type: 'same', text: left[row] });
      row += 1;
      col += 1;
    } else if (table[row + 1][col] >= table[row][col + 1]) {
      lines.push({ type: 'del', text: left[row] });
      row += 1;
    } else {
      lines.push({ type: 'add', text: right[col] });
      col += 1;
    }
  }
  while (row < rows) {
    lines.push({ type: 'del', text: left[row] });
    row += 1;
  }
  while (col < cols) {
    lines.push({ type: 'add', text: right[col] });
    col += 1;
  }
  return lines;
}

function trimDiffLines(lines, context = 1) {
  const keep = new Set();
  lines.forEach((line, index) => {
    if (line.type === 'same') return;
    for (let offset = index - context; offset <= index + context; offset += 1) {
      if (offset >= 0 && offset < lines.length) keep.add(offset);
    }
  });
  const result = [];
  let previous = -1;
  lines.forEach((line, index) => {
    if (!keep.has(index)) return;
    if (previous !== -1 && index > previous + 1) result.push({ type: 'gap', text: '...' });
    result.push(line);
    previous = index;
  });
  return result;
}

export function displayDiffLines(lines) {
  const trimmed = trimDiffLines(lines);
  const hasSame = lines.some(line => line.type === 'same');
  const hasAdd = trimmed.some(line => line.type === 'add');
  const hasDel = trimmed.some(line => line.type === 'del');
  if (!hasSame && hasAdd && hasDel) return trimmed.filter(line => line.type !== 'del');
  return trimmed;
}

export function buildChanges(selected, base, values) {
  const result = [];
  for (const field of selected) {
    if (!Object.prototype.hasOwnProperty.call(values, field.id)) continue;
    const before = base[field.id];
    const after = values[field.id];
    if (String(before ?? '') === String(after ?? '')) continue;
    result.push({
      id: field.id,
      label: field.label,
      greetingIndex: field.greetingIndex,
      after,
      lines: displayDiffLines(diffLines(before, after))
    });
  }
  return result;
}
