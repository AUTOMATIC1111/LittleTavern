import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createArtifactTool, setup, stripSmil } from '../extensions/artifacts/client.js';
import {
  createArtifactResolver,
  describeArtifactObjects,
  describeArtifactTags,
  objectAliases,
  parseArtifact
} from '../extensions/artifacts/format.js';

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
