import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSettingsController } from '../public/settings-controller.js';

const fields = [
  { path: 'first', label: 'First', type: 'number', min: 0, max: 100, integer: true },
  { path: 'second', label: 'Second', type: 'number', min: 0, max: 100, integer: true }
];

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

test('commitPath persists one path and leaves other staged paths alone', async () => {
  const saves = [];
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1, second: 2 },
    fields,
    save: async value => {
      saves.push(JSON.parse(JSON.stringify(value)));
      return undefined;
    }
  });

  controller.setValue('first', 3);
  controller.setValue('second', 4);
  await controller.commitPath('first');

  assert.deepEqual(saves, [{ first: 3, second: 2 }]);
  assert.equal(controller.appliedValue('first'), 3);
  assert.equal(controller.appliedValue('second'), 2);
  assert.equal(controller.draft.first, 3);
  assert.equal(controller.draft.second, 4);
  assert.equal(controller.changed('first'), false);
  assert.equal(controller.changed('second'), true);
  assert.equal(controller.hasChanges(), true);
});

test('apply persists the whole draft and clears every change', async () => {
  const saves = [];
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1, second: 2 },
    fields,
    save: async value => {
      saves.push(JSON.parse(JSON.stringify(value)));
      return undefined;
    }
  });

  controller.setValue('first', 5);
  controller.setValue('second', 6);
  await controller.apply();

  assert.deepEqual(saves, [{ first: 5, second: 6 }]);
  assert.equal(controller.appliedValue('first'), 5);
  assert.equal(controller.appliedValue('second'), 6);
  assert.equal(controller.hasChanges(), false);
});

test('revert restores the draft from the baseline and leaves applied alone', async () => {
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1, second: 2 },
    fields,
    save: async () => undefined
  });

  controller.setValue('first', 9);
  assert.equal(controller.appliedValue('first'), 1);
  controller.revert();

  assert.equal(controller.draft.first, 1);
  assert.equal(controller.appliedValue('first'), 1);
  assert.equal(controller.hasChanges(), false);
});

test('scheduled commits are debounced and serialized', async () => {
  const saves = [];
  let inFlight = 0;
  let peak = 0;
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1, second: 2 },
    fields,
    debounceMs: 10,
    save: async value => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      saves.push(value.first);
      await wait(20);
      inFlight -= 1;
      return undefined;
    }
  });

  controller.setValue('first', 2);
  const first = controller.scheduleCommit('first');
  controller.setValue('first', 3);
  const second = controller.scheduleCommit('first');
  await Promise.all([first, second]);

  assert.equal(peak, 1);
  assert.deepEqual(saves, [3]);
  assert.equal(controller.appliedValue('first'), 3);
});

test('an authoritative saved value replaces applied and baseline', async () => {
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1, second: 2 },
    fields,
    save: async () => ({ first: 10, second: 2 })
  });

  controller.setValue('first', 5);
  await controller.commitPath('first');

  assert.equal(controller.appliedValue('first'), 10);
  assert.equal(controller.draft.first, 10);
  assert.equal(controller.baseline.first, 10);
  assert.equal(controller.changed('first'), false);

  controller.setValue('first', 7);
  await controller.apply();
  assert.equal(controller.appliedValue('first'), 10);
  assert.equal(controller.draft.first, 10);
  assert.equal(controller.hasChanges(), false);
});

test('flush waits for a commit that is already in flight', async () => {
  let release;
  let saves = 0;
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1 },
    fields,
    debounceMs: 0,
    save: async () => {
      saves += 1;
      await new Promise(resolve => {
        release = resolve;
      });
      return undefined;
    }
  });

  controller.setValue('first', 2);
  const scheduled = controller.scheduleCommit('first');
  await wait(5);
  let settled = false;
  const flushed = controller.flush().then(() => {
    settled = true;
  });
  await wait(5);
  assert.equal(settled, false);
  release();
  await Promise.all([scheduled, flushed]);
  assert.equal(settled, true);
  assert.equal(saves, 1);
});

test('dispose cancels pending scheduled commits', async () => {
  let saves = 0;
  const controller = createSettingsController({
    id: 'test',
    initial: { first: 1 },
    fields,
    debounceMs: 20,
    save: async () => {
      saves += 1;
      return undefined;
    }
  });

  controller.setValue('first', 2);
  const pending = controller.scheduleCommit('first');
  controller.dispose();
  await wait(40);

  assert.equal(await pending, false);
  assert.equal(saves, 0);
});
