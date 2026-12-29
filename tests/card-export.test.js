import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCharacterExportSpec } from '../public/card-export.js';

test('applies the exported card spec setting without mutating the source card', () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: { name: 'Spec Card' },
    custom_root: { kept: true }
  };
  assert.equal(applyCharacterExportSpec(card, 'keep'), card);
  const v3 = applyCharacterExportSpec(card, 'ccv3');
  assert.equal(v3.spec, 'chara_card_v3');
  assert.equal(v3.spec_version, '3.0');
  assert.deepEqual(v3.data, card.data);
  assert.deepEqual(v3.custom_root, { kept: true });
  assert.equal(card.spec, 'chara_card_v2');

  const v2 = applyCharacterExportSpec({ ...v3, spec: 'chara_card_v3' }, 'ccv2');
  assert.equal(v2.spec, 'chara_card_v2');
  assert.equal(v2.spec_version, '2.0');

  const flat = { name: 'Flat Card', spec: 'chara_card_v2', spec_version: '2.0' };
  const wrapped = applyCharacterExportSpec(flat, 'ccv3');
  assert.equal(wrapped.spec, 'chara_card_v3');
  assert.equal(wrapped.spec_version, '3.0');
  assert.deepEqual(wrapped.data, { name: 'Flat Card' });
});
