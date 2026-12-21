import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArtifactTool, setup, stripSmil } from '../client.js';
import { artifactBodyLines, chooseArtifactFitScale, fitArtifactText, normalizeMinFontSize } from '../fit.js';
import { activeSwipeOf } from '../../../public/message-view.js';
import { messageFixture, textSegment } from '../../../tests/support/message-fixtures.js';
import {
  createArtifactResolver,
  describeArtifactObjects,
  describeArtifactTags,
  objectAliases,
  parseArtifact
} from '../format.js';

const CATALOG = {
  objects: [
    { id: 'receipt', family: 'Print & paper ephemera', desc: '', aliases: ['thermal receipt', 'ATM slip'] },
    { id: 'ticket', family: 'Print & paper ephemera', desc: '', aliases: [] },
    { id: 'boarding-pass', family: 'Print & paper ephemera', desc: '', aliases: [] },
    { id: 'note', family: 'Print & paper ephemera', desc: '', aliases: [], fallback: true },
    { id: 'tarot-card', family: 'Print & paper ephemera', desc: 'Tarot / oracle card', aliases: ['oracle card'] },
    { id: 'hologram', family: 'Digital displays & UI', desc: '', aliases: [] }
  ],
  skins: [
    { className: 'receipt-thermal', type: 'receipt', tags: ['thermal', 'white'], css: '.artifact.receipt-thermal {}' },
    { className: 'receipt-burnt', type: 'receipt', tags: ['burnt', 'thermal'], css: '.artifact.receipt-burnt {}' },
    { className: 'receipt-crumpled', type: 'receipt', tags: ['crumpled', 'folded', 'thermal'], css: '.artifact.receipt-crumpled {}' },
    { className: 'note-plain', type: 'note', tags: ['white'], css: '.artifact.note-plain {}' },
    { className: 'ticket-thermal', type: 'ticket', tags: ['thermal', 'barcoded'], css: '.artifact.ticket-thermal {}' },
    { className: 'boarding-pass-holo', type: 'boarding-pass', tags: ['holographic', 'barcoded'], css: '.artifact.boarding-pass-holo {}' },
    { className: 'tarot-card-ornate', type: 'tarot-card', tags: ['ornate', 'amber'], css: '.artifact.tarot-card-ornate {}' },
    { className: 'hologram-foil', type: 'hologram', tags: ['holographic', 'amber'], css: '.artifact.hologram-foil {}' }
  ]
};

const tool = createArtifactTool(CATALOG);
const aliases = objectAliases(CATALOG.objects);

test('parses the proposed artifact format', () => {
  const parsed = parseArtifact(`receipt: burnt, crumpled, thermal
# STARLIGHT DINER
2x Black Coffee          $6.00
1x Cherry Pie            $5.50
------------------------------
TOTAL                   $11.50
footer: Thank you, come again!`, aliases);

  assert.deepEqual(parsed, {
    type: 'receipt',
    tags: ['burnt', 'crumpled', 'thermal'],
    header: 'STARLIGHT DINER',
    body: '2x Black Coffee          $6.00\n1x Cherry Pie            $5.50\n------------------------------\nTOTAL                   $11.50',
    footer: 'Thank you, come again!',
    candidate: 'receipt'
  });
});

test('accepts lenient metadata lines', () => {
  assert.deepEqual(parseArtifact('[receipt, worn]\n# TITLE\nBody', aliases), {
    type: 'receipt',
    tags: ['worn'],
    header: 'TITLE',
    body: 'Body',
    footer: '',
    candidate: 'receipt'
  });
  assert.deepEqual(parseArtifact('boarding pass | holographic\nbody', aliases), {
    type: 'boarding-pass',
    tags: ['holographic'],
    header: '',
    body: 'body',
    footer: '',
    candidate: 'boarding pass'
  });
  assert.deepEqual(parseArtifact('thermal receipt\nbody', aliases), {
    type: 'receipt',
    tags: [],
    header: '',
    body: 'body',
    footer: '',
    candidate: 'thermal receipt'
  });
  assert.deepEqual(parseArtifact('receipt\nbody', aliases), {
    type: 'receipt',
    tags: [],
    header: '',
    body: 'body',
    footer: '',
    candidate: 'receipt'
  });
});

test('keeps the first line in the body when the object is unknown', () => {
  assert.deepEqual(parseArtifact('WANTED\nDead or alive', aliases), {
    type: '',
    tags: [],
    header: '',
    body: 'WANTED\nDead or alive',
    footer: '',
    candidate: ''
  });
});

test('fuzzy matches a misspelled object id and keeps its tags', () => {
  assert.deepEqual(parseArtifact('reciept: crumpled\n# DINER\nCoffee', aliases), {
    type: 'receipt',
    tags: ['crumpled'],
    header: 'DINER',
    body: 'Coffee',
    footer: '',
    candidate: 'reciept'
  });
});

test('consumes an unknown metadata line and falls back to the fallback object', () => {
  const parsed = parseArtifact('edict: parchment\n# DECREE\nBy order', aliases);
  assert.deepEqual(parsed, {
    type: '',
    tags: ['parchment'],
    header: 'DECREE',
    body: 'By order',
    footer: '',
    candidate: 'edict'
  });
  const resolver = createArtifactResolver(CATALOG.objects, CATALOG.skins);
  assert.match(resolver.resolve(parsed, 'seed'), /^note-/);
});

test('keeps comma prose and accepts comma-separated tags', () => {
  assert.deepEqual(parseArtifact('Note, I left the keys on the table.\nThey are under the mat.', aliases), {
    type: '',
    tags: [],
    header: '',
    body: 'Note, I left the keys on the table.\nThey are under the mat.',
    footer: '',
    candidate: ''
  });
  assert.deepEqual(parseArtifact('receipt, thermal, crumpled\n# DINER\nCoffee', aliases), {
    type: 'receipt',
    tags: ['thermal', 'crumpled'],
    header: 'DINER',
    body: 'Coffee',
    footer: '',
    candidate: 'receipt'
  });
});

test('keeps a prose first line with a colon in the body', () => {
  assert.deepEqual(parseArtifact('WANTED: Dead or alive\nLast seen in Redwater', aliases), {
    type: '',
    tags: [],
    header: '',
    body: 'WANTED: Dead or alive\nLast seen in Redwater',
    footer: '',
    candidate: ''
  });
});

test('keeps titles, footers, comma prose, and key/value headers out of metadata', () => {
  assert.deepEqual(parseArtifact('# WARNING: EVACUATE\nStand back', aliases), {
    type: '',
    tags: [],
    header: 'WARNING: EVACUATE',
    body: 'Stand back',
    footer: '',
    candidate: ''
  });
  assert.deepEqual(parseArtifact('footer: Confidential', aliases), {
    type: '',
    tags: [],
    header: '',
    body: '',
    footer: 'Confidential',
    candidate: ''
  });
  assert.deepEqual(parseArtifact('Paris, France, Dear, Alice, London, 1892, Coffee, Tea, Milk', aliases), {
    type: '',
    tags: [],
    header: '',
    body: 'Paris, France, Dear, Alice, London, 1892, Coffee, Tea, Milk',
    footer: '',
    candidate: ''
  });
  assert.deepEqual(parseArtifact('FROM: Alice\nSTATUS: CRITICAL\nDATE: 2026-11-28', aliases), {
    type: '',
    tags: [],
    header: '',
    body: 'FROM: Alice\nSTATUS: CRITICAL\nDATE: 2026-11-28',
    footer: '',
    candidate: ''
  });
});

test('only takes a leading H1 as the header and the last footer line as the footer', () => {
  assert.deepEqual(parseArtifact(`receipt

# TITLE

## Subtitle

Body
footer: first
more body
footer: last`, aliases), {
    type: 'receipt',
    tags: [],
    header: 'TITLE',
    body: '## Subtitle\n\nBody\nfooter: first\nmore body',
    footer: 'last',
    candidate: 'receipt'
  });
});

test('selects skins by object type and tags', () => {
  const resolver = createArtifactResolver(CATALOG.objects, CATALOG.skins);

  assert.equal(resolver.resolve(parseArtifact('receipt: burnt', aliases), 'seed'), 'receipt-burnt');
  assert.equal(resolver.resolve(parseArtifact('receipt: crumpled', aliases), 'seed'), 'receipt-crumpled');
  assert.equal(resolver.resolve(parseArtifact('note: white', aliases), 'seed'), 'note-plain');
  assert.equal(resolver.resolve(parseArtifact('unknown: white', aliases), 'seed'), 'note-plain');
});

test('ranks skins by closeness for a style picker', () => {
  const resolver = createArtifactResolver(CATALOG.objects, CATALOG.skins);

  assert.deepEqual(
    resolver.rank(parseArtifact('receipt: thermal, crumpled', aliases)),
    { type: 'receipt', classes: ['receipt-crumpled', 'receipt-burnt', 'receipt-thermal'] }
  );
  assert.deepEqual(
    resolver.rank(parseArtifact('ticket: thermal', aliases)),
    { type: 'ticket', classes: ['ticket-thermal'] }
  );
  assert.deepEqual(
    resolver.rank(parseArtifact('unknown: white', aliases)),
    { type: 'note', classes: ['note-plain'] }
  );
});

test('puts the resolved skin first among tied fitness', () => {
  const resolver = createArtifactResolver(CATALOG.objects, CATALOG.skins);
  const parsed = parseArtifact('receipt: unmatched', aliases);

  for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
    assert.equal(resolver.rank(parsed, seed).classes[0], resolver.resolve(parsed, seed));
  }
});

test('prefers a stored artifact skin over tag matching', () => {
  const artifact = createArtifactTool(CATALOG).component.computed.artifact.call({
    part: {
      callId: 'pin-1',
      artifactSkin: 'receipt-burnt',
      arguments: JSON.stringify({ content: 'receipt: thermal, crumpled\nCoffee' })
    }
  });
  assert.equal(artifact.skin, 'receipt-burnt');
  assert.deepEqual(artifact.ranked, ['receipt-crumpled', 'receipt-burnt', 'receipt-thermal']);
});

test('builds the current skin plus the requested alternatives', () => {
  const card = createArtifactTool(CATALOG).component;
  const artifact = { skin: 'receipt-crumpled', ranked: ['receipt-crumpled', 'receipt-burnt', 'receipt-thermal'] };
  const part = { callId: 'inline-1', arguments: '{}' };

  const choices = card.computed.choices.call({ styleChoices: 2, artifact, part });
  assert.deepEqual(choices.map(choice => choice.className), ['receipt-crumpled', 'receipt-burnt', 'receipt-thermal']);
  assert.equal(choices[0].part.artifactSkin, 'receipt-crumpled');
  assert.equal(choices[1].part.callId, 'inline-1');
  assert.deepEqual(card.computed.choices.call({ styleChoices: 0, artifact, part }), []);
});

test('keeps the style button for a grace period after the pointer leaves', async () => {
  const card = createArtifactTool(CATALOG).component;
  const context = {
    preview: false,
    choices: [1, 2],
    styleButtonShown: false,
    styleButtonHideTimer: 0
  };
  context.cancelStyleButtonHide = () => card.methods.cancelStyleButtonHide.call(context);
  context.showStyleButton = () => card.methods.showStyleButton.call(context);
  context.scheduleStyleButtonHide = () => card.methods.scheduleStyleButtonHide.call(context);

  context.showStyleButton();
  assert.equal(context.styleButtonShown, true);
  context.scheduleStyleButtonHide();
  assert.equal(context.styleButtonShown, true);
  await new Promise(resolve => setTimeout(resolve, 550));
  assert.equal(context.styleButtonShown, false);
});

test('writes a chosen artifact skin back to the message part', async () => {
  const messages = [messageFixture({
    id: 'msg_artifact',
    swipes: [{
      id: 'sw_artifact',
      rounds: [{
        segments: [textSegment('<artifact>receipt: thermal</artifact>', { id: 'seg_artifact' })],
        inlineExecutions: [{
          id: 'inline-0-1',
          name: 'artifact',
          arguments: {},
          anchor: {
            start: { segmentId: 'seg_artifact', offset: 0 },
            end: { segmentId: 'seg_artifact', offset: 1 }
          }
        }]
      }]
    }]
  })];
  let updated = null;
  const api = {
    messages: {
      get() {
        return messages;
      },
      async update(index, message) {
        updated = { index, message };
      }
    },
    ui: {}
  };
  const card = createArtifactTool(CATALOG, { api }).component;
  const context = {
    part: { callId: 'inline-0-1' },
    partIndex: 1,
    index: 0,
    pickerOpen: true,
    artifact: { skin: 'receipt-thermal' },
    closePicker() {
      this.pickerOpen = false;
    }
  };

  await card.methods.chooseSkin.call(context, 'receipt-burnt');

  assert.equal(context.pickerOpen, false);
  assert.equal(updated.index, 0);
  const swipe = activeSwipeOf(updated.message);
  assert.equal(swipe.rounds[0].inlineExecutions[0].data.artifactSkin, 'receipt-burnt');
  assert.equal(swipe.rounds[0].segments[0].raw, '<artifact>receipt: thermal</artifact>');
});


test('does not prefer a type-named skin over a better tag match', () => {
  const objects = [{ id: 'trading-card', family: 'Cards', desc: '', aliases: [] }];
  const skins = [
    { className: 'trading-card-hub', type: 'trading-card', tags: ['holographic', 'glossy', 'gold', 'framed'], css: '' },
    { className: 'card-alpha', type: 'trading-card', tags: ['holographic', 'blue', 'framed'], css: '' },
    { className: 'card-beta', type: 'trading-card', tags: ['blue', 'white'], css: '' },
    { className: 'card-gamma', type: 'trading-card', tags: ['glossy', 'red'], css: '' },
    { className: 'card-delta', type: 'trading-card', tags: ['glossy', 'green'], css: '' },
    { className: 'card-epsilon', type: 'trading-card', tags: ['amber'], css: '' },
    { className: 'card-zeta', type: 'trading-card', tags: ['purple'], css: '' },
    { className: 'card-eta', type: 'trading-card', tags: ['silver'], css: '' },
    { className: 'card-theta', type: 'trading-card', tags: ['kraft'], css: '' }
  ];
  const resolver = createArtifactResolver(objects, skins);
  const cardAliases = objectAliases(objects);

  assert.equal(
    resolver.resolve(parseArtifact('trading-card: holographic, blue, glossy', cardAliases), 'seed'),
    'card-alpha'
  );
});

test('strips SMIL animation from SVG data URLs', () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/><animate attributeName="opacity" values="0;1;0" dur="2s" repeatCount="indefinite"/><g><animateTransform attributeName="transform" type="rotate" from="0 5 5" to="360 5 5" dur="9s" repeatCount="indefinite"/></g></svg>';
  const css = `.artifact.x-spin { background: url("data:image/svg+xml,${encodeURIComponent(svg)}"); }`;
  const stripped = stripSmil(css);

  assert.equal(stripped.includes('animate'), false);
  assert.equal(stripped.includes('rect'), true);
  assert.equal(stripSmil('.artifact.x-spin { color: red; }'), '.artifact.x-spin { color: red; }');
});

test('resolves tags through catalog-provided synonyms', () => {
  const objects = [{ id: 'receipt', family: 'Print & paper ephemera', desc: '', aliases: [] }];
  const skins = [
    { className: 'receipt-weathered', type: 'receipt', tags: ['weathered'], css: '' },
    { className: 'receipt-clean', type: 'receipt', tags: ['clean'], css: '' }
  ];
  const aliases = objectAliases(objects);
  const resolver = createArtifactResolver(objects, skins, { worn: ['weathered', 'damaged'] });
  assert.equal(resolver.resolve(parseArtifact('receipt: worn', aliases), 'seed'), 'receipt-weathered');

  const tool = createArtifactTool({ objects, skins, tagSynonyms: { worn: ['weathered', 'damaged'] } });
  const artifact = tool.component.computed.artifact.call({
    part: { callId: 'synonym-1', arguments: JSON.stringify({ content: 'receipt: worn\nBody' }) }
  });
  assert.equal(artifact.skin, 'receipt-weathered');
});

test('resolves a receipt and stays stable for the same seed', () => {
  const resolver = createArtifactResolver(CATALOG.objects, CATALOG.skins);
  const parsed = parseArtifact('receipt: burnt, crumpled, thermal', aliases);
  const first = resolver.resolve(parsed, 'call-1');
  assert.equal(first, 'receipt-crumpled');
  assert.equal(resolver.resolve(parsed, 'call-1'), first);
});

test('describes objects by family and all tag words', () => {
  const objects = describeArtifactObjects(CATALOG.objects);
  assert.match(objects, /^Print & paper ephemera: receipt, ticket, boarding-pass/m);
  assert.match(objects, /tarot-card \(Tarot \/ oracle card\)/);
  const tags = describeArtifactTags(CATALOG.skins).split(', ');
  assert.ok(tags.includes('thermal'));
  assert.ok(tags.includes('holographic'));
  assert.ok(tags.includes('amber'));
});

test('registers an inline artifact tool with a full example', () => {
  assert.equal(tool.name, 'artifact');
  assert.equal(tool.inline, true);
  assert.equal(tool.blockBreak, true);
  assert.ok(tool.component);
  assert.match(tool.inlineExample, /^<artifact>\nreceipt:/);
  assert.match(tool.inlineExample, /footer: Thank you, come again!/);
  assert.match(tool.description, /receipt, ticket, boarding-pass/);
  assert.match(tool.description, /Tags: amber, barcoded/);
  assert.deepEqual(tool.parameters.required, ['content']);
});

test('the card parses arguments and resolves a skin', () => {
  const artifact = tool.component.computed.artifact.call({
    part: { callId: 'inline-1', arguments: JSON.stringify({ content: 'receipt: crumpled\n# DINER\nCoffee\nfooter: Bye' }) }
  });
  assert.equal(artifact.type, 'receipt');
  assert.equal(artifact.header, 'DINER');
  assert.equal(artifact.body, 'Coffee');
  assert.equal(artifact.footer, 'Bye');
  assert.equal(artifact.skin, 'receipt-crumpled');
});

test('falls back to the marked fallback object', () => {
  const artifact = tool.component.computed.artifact.call({
    part: { callId: 'unknown-1', arguments: JSON.stringify({ content: 'edict: parchment\n# DECREE\nBy order' }) }
  });
  assert.equal(artifact.skin, 'note-plain');
  assert.equal(artifact.header, 'DECREE');
  assert.equal(artifact.body, 'By order');
});

test('uses the base artifact when no object is marked fallback', () => {
  const bare = createArtifactTool({
    objects: [{ id: 'receipt', family: 'Print & paper ephemera', desc: '', aliases: [] }],
    skins: [{ className: 'receipt-thermal', type: 'receipt', tags: ['thermal'], css: '' }]
  });
  const artifact = bare.component.computed.artifact.call({
    part: { callId: 'unknown-2', arguments: JSON.stringify({ content: 'edict: parchment\n# DECREE\nBy order' }) }
  });
  assert.equal(artifact.skin, '');
  assert.equal(artifact.header, 'DECREE');
  assert.equal(artifact.body, 'By order');
});

test('injects a skin style once on first render', () => {
  const appended = [];
  const original = globalThis.document;
  globalThis.document = {
    head: {
      appendChild(node) {
        appended.push(node);
      }
    },
    createElement() {
      return { dataset: {}, textContent: '' };
    }
  };
  try {
    const card = createArtifactTool(CATALOG).component;
    const part = { callId: 'a', arguments: JSON.stringify({ content: 'receipt: crumpled\nCoffee' }) };
    const artifact = card.computed.artifact.call({ part });
    assert.equal(artifact.skin, 'receipt-crumpled');
    assert.equal(card.watch['artifact.skin'].immediate, true);
    card.watch['artifact.skin'].handler(artifact.skin);
    card.watch['artifact.skin'].handler(artifact.skin);
    assert.equal(appended.length, 1);
    assert.equal(appended[0].dataset.artifactSkin, 'receipt-crumpled');
    assert.match(appended[0].textContent, /receipt-crumpled/);
  } finally {
    globalThis.document = original;
  }
});

test('setup registers nothing when the catalog has no skins', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ objects: [], skins: [] }) });
  let registered = 0;
  try {
    const dispose = await setup({
      tools: {
        register() {
          registered += 1;
          return () => {};
        }
      }
    });
    assert.equal(registered, 0);
    assert.equal(typeof dispose, 'function');
  } finally {
    globalThis.fetch = original;
  }
});

test('setup registers the tool when the catalog has skins', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => CATALOG });
  let registered = null;
  try {
    const dispose = await setup({
      tools: {
        register(value) {
          registered = value;
          return () => {};
        }
      }
    });
    assert.equal(registered.name, 'artifact');
    assert.equal(typeof dispose, 'function');
  } finally {
    globalThis.fetch = original;
  }
});

test('registers from the small catalog and applies skins that arrive later', async () => {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async url => {
    const target = String(url);
    calls.push(target);
    if (target.endsWith('/skins')) return { ok: true, json: async () => ({ skins: CATALOG.skins }) };
    return {
      ok: true,
      json: async () => ({ objects: CATALOG.objects, tagSynonyms: CATALOG.tagSynonyms, tags: ['thermal', 'crumpled', 'burnt'] })
    };
  };
  let registered = null;
  try {
    const dispose = await setup({
      tools: {
        register(value) {
          registered = value;
          return () => {};
        }
      }
    });
    assert.equal(calls.length, 2);
    assert.match(calls[0], /\/catalog$/);
    assert.match(calls[1], /\/skins$/);
    assert.equal(registered.name, 'artifact');
    assert.ok(!registered.description.includes('receipt-thermal'));

    const card = registered.component;
    const part = { callId: 'late-1', arguments: JSON.stringify({ content: 'receipt: crumpled\nCoffee' }) };
    const pending = card.computed.artifact.call({ part });
    assert.equal(pending.skin, '');
    assert.equal(card.computed.skinsReady.call({}), false);

    await new Promise(resolve => setTimeout(resolve, 0));

    const ready = card.computed.artifact.call({ part });
    assert.equal(ready.skin, 'receipt-crumpled');
    assert.equal(card.computed.skinsReady.call({}), true);
    dispose();
  } finally {
    globalThis.fetch = original;
  }
});

test('counts only non-blank artifact body lines for fitting', () => {
  assert.deepEqual(artifactBodyLines('A\n\n   \nB\t\nC'), ['A', 'B\t', 'C']);
  assert.deepEqual(artifactBodyLines(''), []);
  assert.deepEqual(artifactBodyLines(null), []);
});

test('keeps the base scale when most body lines already fit', () => {
  assert.equal(chooseArtifactFitScale([100, 120, 140], 200), 1);
});

test('leaves short artifact bodies at the base scale', () => {
  assert.equal(chooseArtifactFitScale([900, 900], 100), 1);
});

test('shrinks to the largest scale where most body lines fit', () => {
  const lines = [300, 300, 300, 300, 300, 300, 600];
  assert.equal(chooseArtifactFitScale(lines, 185), 0.6);
});

test('does not shrink for a single overlong line when the rest fit', () => {
  assert.equal(chooseArtifactFitScale([200, 200, 200, 1000], 210), 1);
});

test('respects the minimum font scale', () => {
  const lines = [300, 300, 300, 300, 300, 300, 600];
  assert.equal(chooseArtifactFitScale(lines, 185, { minScale: 0.6 }), 0.6);
  assert.equal(chooseArtifactFitScale(lines, 185, { minScale: 0.61 }), 1);
  assert.equal(chooseArtifactFitScale([500, 500, 500], 185, { minScale: 0.5 }), 1);
});

test('stays at the base scale when no tried scale gets most lines to fit', () => {
  assert.equal(chooseArtifactFitScale([900, 900, 900], 100), 1);
  assert.equal(chooseArtifactFitScale([300, 300, 300], 0), 1);
});

test('clears the fitted size when auto-fit is off', () => {
  const style = { fontSize: '8.1px' };
  const element = { nodeType: 1, parentNode: {}, style };
  fitArtifactText(element, { autoFit: false });
  assert.equal(style.fontSize, '');
});

test('normalizes minimum text size values as CSS lengths', () => {
  assert.equal(normalizeMinFontSize('6pt'), '6pt');
  assert.equal(normalizeMinFontSize('8px'), '8px');
  assert.equal(normalizeMinFontSize('0.5rem'), '0.5rem');
  assert.equal(normalizeMinFontSize(' 6 PT '), '6pt');
  assert.equal(normalizeMinFontSize('7'), '7pt');
  assert.equal(normalizeMinFontSize('.75em'), '.75em');
  assert.equal(normalizeMinFontSize('invalid'), '6pt');
  assert.equal(normalizeMinFontSize(''), '6pt');
  assert.equal(normalizeMinFontSize('abc', '9px'), '9px');
});

test('setup registers a minimum text size setting', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => CATALOG });
  const drafts = [];
  const panels = [];
  try {
    const dispose = await setup({
      tools: {
        register() {
          return () => {};
        }
      },
      ui: {
        registerSettingsPanel(panel) {
          panels.push(panel);
          return () => {};
        }
      },
      settings: {
        async define(options) {
          drafts.push(options);
          const applied = { ...options.defaults };
          return {
            applied,
            draft: { ...applied },
            fields: options.fields,
            changed() {
              return false;
            },
            dispose() {}
          };
        }
      }
    }, { id: 'artifacts' });

    assert.equal(drafts.length, 1);
    assert.deepEqual(drafts[0].defaults, { autoFit: true, minFontSize: '6pt', styleChoices: 0 });
    assert.deepEqual(drafts[0].normalize({ minFontSize: '8px' }), { autoFit: true, minFontSize: '8px', styleChoices: 0 });
    assert.deepEqual(drafts[0].normalize({ minFontSize: '1' }), { autoFit: true, minFontSize: '1pt', styleChoices: 0 });
    assert.deepEqual(drafts[0].normalize({ minFontSize: 'nope' }), { autoFit: true, minFontSize: '6pt', styleChoices: 0 });
    assert.deepEqual(drafts[0].normalize({ autoFit: false }), { autoFit: false, minFontSize: '6pt', styleChoices: 0 });
    assert.deepEqual(drafts[0].normalize({ styleChoices: 20 }), { autoFit: true, minFontSize: '6pt', styleChoices: 10 });
    assert.deepEqual(drafts[0].normalize({ styleChoices: -2 }), { autoFit: true, minFontSize: '6pt', styleChoices: 0 });
    assert.deepEqual(drafts[0].normalize({ styleChoices: 3.7 }), { autoFit: true, minFontSize: '6pt', styleChoices: 3 });
    assert.equal(panels.length, 1);
    assert.equal(panels[0].order, 45);
    assert.deepEqual(panels[0].settings.fields.map(field => field.path), ['autoFit', 'minFontSize', 'styleChoices']);
    assert.equal(panels[0].settings.fields[1].type, 'text');
    assert.equal(panels[0].settings.fields[2].min, 0);
    dispose();
  } finally {
    globalThis.fetch = original;
  }
});


