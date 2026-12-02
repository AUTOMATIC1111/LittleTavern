import test from 'node:test';
import assert from 'node:assert/strict';
import FadeImage from '../public/components/fade-image.js';

test('cancels a pending swap when the source returns to the current image', async () => {
  const context = { ...FadeImage.data.call({}), currentSrc: 'a' };
  context.swap = FadeImage.methods.swap.bind(context);

  FadeImage.watch.src.call(context, 'b');
  assert.ok(context.swapTimer);

  FadeImage.watch.src.call(context, 'a');
  assert.equal(context.swapTimer, null);

  await new Promise(resolve => setTimeout(resolve, 50));
  assert.equal(context.currentSrc, 'a');
  assert.equal(context.visible, true);
});
