export function editDistance(left, right) {
  if (left === right) return 0;
  if (!left) return right.length;
  if (!right) return left.length;
  const rows = left.length + 1;
  const columns = right.length + 1;
  const matrix = Array.from({ length: rows }, () => Array.from({ length: columns }, () => 0));
  for (let row = 0; row < rows; row += 1) matrix[row][0] = row;
  for (let column = 0; column < columns; column += 1) matrix[0][column] = column;
  for (let row = 1; row < rows; row += 1) {
    for (let column = 1; column < columns; column += 1) {
      const cost = left[row - 1] === right[column - 1] ? 0 : 1;
      matrix[row][column] = Math.min(
        matrix[row - 1][column] + 1,
        matrix[row][column - 1] + 1,
        matrix[row - 1][column - 1] + cost
      );
      if (
        row > 1
        && column > 1
        && left[row - 1] === right[column - 2]
        && left[row - 2] === right[column - 1]
      ) {
        matrix[row][column] = Math.min(matrix[row][column], matrix[row - 2][column - 2] + 1);
      }
    }
  }
  return matrix[left.length][right.length];
}

export function closestMatch(target, candidates, options = {}) {
  const list = Array.isArray(candidates) ? candidates : [];
  const { maxDistance = Infinity, unique = false, identity = candidate => candidate.value } = options;
  const limitFor = typeof maxDistance === 'function' ? maxDistance : () => maxDistance;
  const text = String(target ?? '');

  let best = null;
  let bestDistance = Infinity;
  let bestIds = new Set();
  let ambiguous = false;

  for (const candidate of list) {
    const key = String(candidate?.key ?? '');
    if (!key) continue;
    const distance = editDistance(text, key);
    if (distance > limitFor(key.length)) continue;
    const id = identity(candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
      bestIds = new Set([id]);
      ambiguous = false;
      continue;
    }
    if (distance > bestDistance) continue;
    if (!bestIds.has(id)) {
      bestIds.add(id);
      ambiguous = true;
    }
  }

  if (!best) return null;
  if (unique && ambiguous) return null;
  return { ...best, distance: bestDistance };
}
