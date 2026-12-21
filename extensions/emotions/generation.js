import { composeEmotionPrompt } from '@tavern/emotion-config';

function cancelledError() {
  const error = new Error('Generation was cancelled');
  error.name = 'AbortError';
  return error;
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw cancelledError();
}

export async function generateMissingEmotions({
  emotions,
  existingLabels,
  base,
  generate,
  save,
  signal,
  onProgress
} = {}) {
  const list = Array.isArray(emotions) ? emotions : [];
  const known = existingLabels instanceof Set ? existingLabels : new Set();
  const prompt = String(base?.prompt ?? '').trim();
  const profile = String(base?.profile ?? '').trim();
  if (!prompt) throw new Error('Accept a base image before generating emotions');
  if (!profile) throw new Error('The accepted base has no image generation profile');
  if (!Number.isInteger(base?.seed)) throw new Error('The accepted base image has no seed');
  if (typeof generate !== 'function') throw new Error('Image generation is unavailable');
  if (typeof save !== 'function') throw new Error('Emotion storage is unavailable');

  const targets = list.filter(item => !known.has(item.label));
  const generated = [];
  const failed = [];

  for (let index = 0; index < targets.length; index += 1) {
    throwIfAborted(signal);
    const emotion = targets[index];
    if (typeof onProgress === 'function') {
      onProgress({
        label: emotion.label,
        index,
        done: index,
        total: targets.length
      });
    }
    try {
      const text = composeEmotionPrompt(prompt, emotion.phrase, emotion.label);
      const result = await generate({
        profile,
        prompt: text,
        seed: base.seed,
        signal
      });
      throwIfAborted(signal);
      const image = Array.isArray(result?.images) ? result.images[0] : null;
      if (!image) throw new Error('Image generation returned no image');
      const saved = await save(emotion.label, image, text);
      generated.push(saved);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      failed.push({ label: emotion.label, message: error?.message || 'Generation failed' });
    }
    if (typeof onProgress === 'function') {
      onProgress({
        label: emotion.label,
        index,
        done: index + 1,
        total: targets.length
      });
    }
  }

  return { generated, failed, skipped: list.length - targets.length };
}
