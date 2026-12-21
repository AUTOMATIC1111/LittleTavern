function imageIdsFromRecords(records, ids) {
  if (!Array.isArray(records)) return;
  for (const image of records) {
    if (typeof image?.id === 'string' && image.id) ids.add(image.id);
  }
}

export function imageIdsInRounds(rounds) {
  const ids = new Set();
  for (const round of Array.isArray(rounds) ? rounds : []) {
    for (const tool of Array.isArray(round?.tools) ? round.tools : []) {
      for (const id of Array.isArray(tool?.imageIds) ? tool.imageIds : []) {
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
    for (const execution of Array.isArray(round?.inlineExecutions) ? round.inlineExecutions : []) {
      for (const id of Array.isArray(execution?.imageIds) ? execution.imageIds : []) {
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
  }
  return ids;
}

export function imageIdsInSwipe(swipe) {
  if (!swipe || typeof swipe !== 'object') return new Set();
  const ids = imageIdsInRounds(swipe.rounds);
  imageIdsFromRecords(swipe.images, ids);
  return ids;
}

export function imageIdsInV2Message(message) {
  const ids = new Set();
  if (!message || typeof message !== 'object') return ids;
  imageIdsFromRecords(message.attachments?.images, ids);
  for (const swipe of Array.isArray(message.swipes) ? message.swipes : []) {
    for (const id of imageIdsInSwipe(swipe)) ids.add(id);
  }
  return ids;
}


