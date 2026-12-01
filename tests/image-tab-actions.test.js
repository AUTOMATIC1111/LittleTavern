import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  collectImageTabAspectRatios,
  imageTabActions,
  registerImageTabAction,
  registerImageTabAspectRatios
} from '../public/extension-core/registry.js';
import { resetExtensionState } from './support/reset.js';

after(() => resetExtensionState());

test('registers and unregisters image tab actions', () => {
  const dispose = registerImageTabAction({ id: 'test.action', label: 'Run test', run() {} });
  assert.equal(imageTabActions.length, 1);
  assert.equal(imageTabActions[0].id, 'test.action');
  assert.equal(imageTabActions[0].order, 0);
  dispose();
  assert.equal(imageTabActions.length, 0);
});

test('rejects invalid and duplicate image tab actions', () => {
  assert.throws(() => registerImageTabAction(null));
  assert.throws(() => registerImageTabAction({ label: 'Missing id', run() {} }));
  assert.throws(() => registerImageTabAction({ id: 'test.bad', label: '', run() {} }));
  assert.throws(() => registerImageTabAction({ id: 'test.bad', label: 'Bad', run: 'no' }));

  const dispose = registerImageTabAction({ id: 'test.action', label: 'Run test', run() {} });
  assert.throws(() => registerImageTabAction({ id: 'test.action', label: 'Again', run() {} }));
  dispose();
});

test('collects aspect ratios offered by image tab providers', () => {
  assert.throws(() => registerImageTabAspectRatios('16:9'));
  assert.deepEqual(collectImageTabAspectRatios(), []);

  const disposeFirst = registerImageTabAspectRatios(() => ['16:9', ' 4:3 ', '16:9', 7]);
  const disposeSecond = registerImageTabAspectRatios(() => ['1:1', '4:3']);
  const disposeEmpty = registerImageTabAspectRatios(() => null);
  assert.deepEqual(collectImageTabAspectRatios(), ['16:9', '4:3', '1:1']);

  disposeFirst();
  disposeSecond();
  disposeEmpty();
  assert.deepEqual(collectImageTabAspectRatios(), []);
});
