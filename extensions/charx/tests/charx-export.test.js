import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from '../../../tests/support/zip.js';
import { startServer } from '../../../tests/support/server-process.js';
import { buildCharxArchive } from '../charx-export.js';
import { openZipArchive } from '../../../lib/zip.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-charx-export-'));
process.env.TAVERN_STORAGE = root;

const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

async function readArchiveCard(archive) {
  const opened = await openZipArchive(archive);
  try {
    const cardEntry = opened.entries.find(entry => entry.name === 'card.json');
    assert.ok(cardEntry);
    return {
      card: JSON.parse((await opened.readEntry(cardEntry)).toString('utf8')),
      names: opened.entries.map(entry => entry.name),
      read: async name => {
        const entry = opened.entries.find(item => item.name === name);
        return entry ? opened.readEntry(entry) : null;
      }
    };
  } finally {
    await opened.close();
  }
}

test('builds a CCv3 charx archive with avatar, canonical assets, and unchanged greetings', async () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Export Hero',
      first_mes: '![Hero Happy](embeded://assets/other/image/Hero%20Happy.png)',
      alternate_greetings: ['Alt'],
      extensions: { other: { keep: true } }
    }
  };
  const assets = [
    { id: 'asset-one', uri: 'embeded://assets/other/image/Hero%20Happy.png', name: 'Hero Happy', path: '/images/asset-one.png', mime: 'image/png' },
    { id: 'asset-missing', uri: 'embeded://assets/other/image/Missing.png', name: 'Missing', path: '/images/missing.png', mime: 'image/png' },
    { id: 'asset-unused', uri: 'embeded://assets/other/image/Unused.webp', name: '', path: '/images/asset-unused.webp', mime: 'image/png' }
  ];
  const result = await buildCharxArchive({
    card,
    avatar: { data: png, contentType: 'image/png' },
    assets,
    readAsset: async record => {
      if (record.id === 'asset-missing') return null;
      if (record.id === 'asset-unused') return Buffer.from([1, 2, 3, 4]);
      return png;
    }
  });
  assert.equal(result.filename, 'Export Hero.charx');
  assert.equal(result.contentType, 'application/zip');
  const { card: exported, names, read } = await readArchiveCard(result.body);
  assert.deepEqual(names, [
    'card.json',
    'assets/icon/image/main.png',
    'assets/other/image/Hero%20Happy.png',
    'assets/other/image/Unused.webp'
  ]);
  assert.equal(exported.spec, 'chara_card_v3');
  assert.equal(exported.spec_version, '3.0');
  assert.equal(exported.data.first_mes, card.data.first_mes);
  assert.deepEqual(exported.data.alternate_greetings, ['Alt']);
  assert.deepEqual(exported.data.extensions, { other: { keep: true } });
  assert.deepEqual(exported.data.assets, [
    { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png', ext: 'png' },
    { type: 'x-risu-asset', name: 'Hero Happy', uri: 'embeded://assets/other/image/Hero%20Happy.png', ext: 'png' },
    { type: 'x-risu-asset', name: 'Unused.webp', uri: 'embeded://assets/other/image/Unused.webp', ext: 'webp' }
  ]);
  assert.deepEqual(await read('assets/icon/image/main.png'), png);
  assert.deepEqual(await read('assets/other/image/Hero%20Happy.png'), png);
  assert.deepEqual(await read('assets/other/image/Unused.webp'), Buffer.from([1, 2, 3, 4]));
});

test('builds a charx archive without an avatar or card assets', async () => {
  const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Plain' } };
  const result = await buildCharxArchive({ card, avatar: null, assets: [], readAsset: null });
  const { card: exported, names } = await readArchiveCard(result.body);
  assert.deepEqual(names, ['card.json']);
  assert.equal(exported.spec, 'chara_card_v3');
  assert.deepEqual(exported.data.assets, []);
});

test('inlines greeting images with asset properties and preserves existing inline links', async () => {
  const secondImage = Buffer.from([1, 2, 3, 4, 5]);
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Greeting Export',
      first_mes: 'Hello.\n\n![](embeded://assets/other/image/inline.png)',
      alternate_greetings: ['Alt.']
    }
  };
  const greetingImages = [
    [{
      id: 'g1',
      path: '/images/g1.png',
      mime: 'image/png',
      assetUri: 'embeded://assets/other/image/inline.png',
      modelVisible: true,
      fullsize: true
    }],
    [{ id: 'g2', path: '/images/g2.png', mime: 'image/png' }]
  ];
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets: [],
    greetingImages,
    readGreetingImage: record => (record.id === 'g2' ? secondImage : png),
    settings: { greetingImages: 'inline' }
  });
  const { card: exported, names, read } = await readArchiveCard(result.body);
  assert.deepEqual(names, [
    'card.json',
    'assets/other/image/inline.png',
    'assets/other/image/g2.png'
  ]);
  assert.equal(exported.data.first_mes, 'Hello.\n\n![](embeded://assets/other/image/inline.png)');
  assert.equal(exported.data.alternate_greetings[0], 'Alt.\n\n![](embeded://assets/other/image/g2.png)');
  assert.deepEqual(exported.data.assets, [
    { type: 'x-risu-asset', name: 'inline.png', uri: 'embeded://assets/other/image/inline.png', ext: 'png' },
    { type: 'x-risu-asset', name: 'g2.png', uri: 'embeded://assets/other/image/g2.png', ext: 'png' }
  ]);
  assert.deepEqual(exported.data.extensions.little_tavern.asset_properties, {
    'embeded://assets/other/image/inline.png': { greeting: 0, modelVisible: true, fullsize: true },
    'embeded://assets/other/image/g2.png': { greeting: 1 }
  });
  assert.deepEqual(await read('assets/other/image/inline.png'), png);
  assert.deepEqual(await read('assets/other/image/g2.png'), secondImage);
});

test('strips greeting images and their inline references', async () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Greeting Strip',
      first_mes: 'Hello.\n\n![Old](embeded://assets/other/image/old.png)',
      alternate_greetings: ['Alt.']
    }
  };
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets: [],
    greetingImages: [
      [{ id: 'g1', path: '/images/g1.png', mime: 'image/png', assetUri: 'embeded://assets/other/image/old.png' }],
      []
    ],
    readGreetingImage: () => png,
    settings: { greetingImages: 'strip' }
  });
  const { card: exported, names } = await readArchiveCard(result.body);
  assert.deepEqual(names, ['card.json']);
  assert.equal(exported.data.first_mes, 'Hello.');
  assert.equal(exported.data.alternate_greetings[0], 'Alt.');
  assert.deepEqual(exported.data.assets, []);
  assert.equal(exported.data.extensions?.little_tavern?.asset_properties, undefined);
});

test('rewrites inline greeting links when a greeting image URI is reassigned', async () => {
  const shared = 'embeded://assets/other/image/shared.png';
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Reassigned Greeting',
      first_mes: `First ![](${shared})`,
      alternate_greetings: [`Second ![](${shared})`]
    }
  };
  const greetingImages = [
    [{ id: 'g1', path: '/images/g1.png', mime: 'image/png', assetUri: shared }],
    [{ id: 'g2', path: '/images/g2.png', mime: 'image/png', assetUri: shared }]
  ];
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets: [],
    greetingImages,
    readGreetingImage: () => png,
    settings: { greetingImages: 'inline' }
  });
  const { card: exported, names } = await readArchiveCard(result.body);
  const reassigned = 'embeded://assets/other/image/shared-2.png';
  assert.deepEqual(names, [
    'card.json',
    'assets/other/image/shared.png',
    'assets/other/image/shared-2.png'
  ]);
  assert.equal(exported.data.first_mes, `First ![](${shared})`);
  assert.equal(exported.data.alternate_greetings[0], `Second ![](${reassigned})`);
  assert.deepEqual(exported.data.extensions.little_tavern.asset_properties, {
    [shared]: { greeting: 0 },
    [reassigned]: { greeting: 1 }
  });
});

test('keeps stripped greeting assets that other card fields still reference', async () => {
  const old = 'embeded://assets/other/image/old.png';
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Referenced Outside Greeting',
      first_mes: `Hello.\n\n![Old](${old})`,
      description: `Keeps ![Old](${old})`,
      alternate_greetings: ['Alt.']
    }
  };
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets: [
      { id: 'old', uri: old, name: 'Old', path: '/images/old.png', mime: 'image/png' }
    ],
    greetingImages: [
      [{ id: 'old', path: '/images/old.png', mime: 'image/png', assetUri: old }],
      []
    ],
    readAsset: async () => png,
    readGreetingImage: async () => png,
    settings: { greetingImages: 'strip' }
  });
  const { card: exported, names, read } = await readArchiveCard(result.body);
  assert.deepEqual(names, ['card.json', 'assets/other/image/old.png']);
  assert.equal(exported.data.first_mes, 'Hello.');
  assert.equal(exported.data.description, card.data.description);
  assert.deepEqual(exported.data.assets, [
    { type: 'x-risu-asset', name: 'Old', uri: old, ext: 'png' }
  ]);
  assert.equal(exported.data.extensions?.little_tavern?.asset_properties, undefined);
  assert.deepEqual(await read('assets/other/image/old.png'), png);
});

test('drops stale root-level card fields from nested exports', async () => {
  const old = 'embeded://assets/other/image/old.png';
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    name: 'Stale Root',
    first_mes: `Old root ![Old](${old})`,
    custom_root: { kept: true },
    data: {
      name: 'Nested Card',
      first_mes: `Hello.\n\n![Old](${old})`,
      alternate_greetings: ['Alt.'],
      custom_field: 'kept'
    }
  };
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets: [],
    greetingImages: [
      [{ id: 'g1', path: '/images/g1.png', mime: 'image/png', assetUri: old }],
      []
    ],
    settings: { greetingImages: 'strip' }
  });
  const { card: exported } = await readArchiveCard(result.body);
  assert.equal(exported.name, undefined);
  assert.equal(exported.first_mes, undefined);
  assert.deepEqual(exported.custom_root, { kept: true });
  assert.equal(exported.data.first_mes, 'Hello.');
  assert.equal(exported.data.custom_field, 'kept');
  assert.equal(JSON.stringify(exported).includes('embeded://'), false);
});

test('strips greeting images that are also present in the card asset manifest', async () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Greeting Asset Strip',
      first_mes: 'Hello.\n\n![Old](embeded://assets/other/image/old.png)',
      alternate_greetings: ['Alt.']
    }
  };
  const assets = [
    { id: 'old', uri: 'embeded://assets/other/image/old.png', name: 'Old', path: '/images/old.png', mime: 'image/png' },
    { id: 'keep', uri: 'embeded://assets/other/image/keep.png', name: 'Keep', path: '/images/keep.png', mime: 'image/png' }
  ];
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets,
    greetingImages: [
      [{ id: 'old', path: '/images/old.png', mime: 'image/png', assetUri: 'embeded://assets/other/image/old.png' }],
      []
    ],
    readAsset: async () => png,
    readGreetingImage: async () => png,
    settings: { greetingImages: 'strip' }
  });
  const { card: exported, names } = await readArchiveCard(result.body);
  assert.deepEqual(names, ['card.json', 'assets/other/image/keep.png']);
  assert.equal(exported.data.first_mes, 'Hello.');
  assert.deepEqual(exported.data.assets, [
    { type: 'x-risu-asset', name: 'Keep', uri: 'embeded://assets/other/image/keep.png', ext: 'png' }
  ]);
});

test('converts matching greeting markdown links to Risu tags when enabled', async () => {
  const card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: 'Risu Tags Export',
      first_mes: 'Show ![Art](embeded://assets/other/image/art.png) and `![](embeded://assets/other/image/art.png)`.',
      description: 'Keep ![Art](embeded://assets/other/image/art.png) in description.',
      alternate_greetings: ['![](embeded://assets/other/image/other.png)']
    }
  };
  const assets = [
    { id: 'art', uri: 'embeded://assets/other/image/art.png', name: 'Art Shot', path: '/images/art.png', mime: 'image/png' },
    { id: 'other', uri: 'embeded://assets/other/image/other.png', name: 'Other Art', path: '/images/other.png', mime: 'image/png' }
  ];
  const result = await buildCharxArchive({
    card,
    avatar: null,
    assets,
    readAsset: () => png,
    settings: { risuImageTags: 'risu' }
  });
  const { card: exported } = await readArchiveCard(result.body);
  assert.equal(exported.data.first_mes, 'Show <img="Art Shot"> and `![](embeded://assets/other/image/art.png)`.');
  assert.equal(exported.data.description, card.data.description);
  assert.equal(exported.data.alternate_greetings[0], '<img="Other Art">');
});

test('prefixes the avatar image for image-prefixed archives and falls back to ZIP without an avatar', async () => {
  const card = { spec: 'chara_card_v2', spec_version: '2.0', data: { name: 'Prefixed Archive' } };
  const prefixed = await buildCharxArchive({
    card,
    avatar: { data: png },
    assets: [],
    settings: { archiveLayout: 'prefixed' }
  });
  assert.equal(prefixed.body.subarray(0, png.length).equals(png), true);
  const prefixedZip = await readArchiveCard(prefixed.body);
  assert.deepEqual(prefixedZip.names, ['card.json', 'assets/icon/image/main.png']);
  assert.equal(prefixedZip.card.data.name, 'Prefixed Archive');
  assert.deepEqual(await prefixedZip.read('assets/icon/image/main.png'), png);
  assert.equal(prefixedZip.card.data.assets[0].ext, 'png');
  const plain = await buildCharxArchive({
    card,
    avatar: null,
    assets: [],
    settings: { archiveLayout: 'prefixed' }
  });
  assert.equal(plain.body[0], 0x50);
  const plainZip = await readArchiveCard(plain.body);
  assert.deepEqual(plainZip.names, ['card.json']);
});

test('exports a character through the API and imports the archive back', async () => {
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'API Export Charx',
      first_mes: 'Show <img="Api Art"> and <img="Unused Art">.',
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png' },
        { type: 'x-risu-asset', name: 'Api Art', uri: 'embeded://assets/other/image/Api Art.png' },
        { type: 'x-risu-asset', name: 'Unused Art', uri: 'embeded://assets/other/image/Unused Art.png' }
      ],
      extensions: {
        little_tavern: { persona: true, persona_override: 'local-persona', context_override: 'local-context' },
        other: { keep: true }
      }
    }
  };
  const archive = makeZip([
    { name: 'card.json', data: JSON.stringify(card), deflate: true },
    { name: 'assets/icon/image/main.png', data: png },
    { name: 'assets/other/image/Api Art.png', data: png },
    { name: 'assets/other/image/Unused Art.png', data: png }
  ]);
  const server = await startServer();
  try {
    const created = await fetch(`${server.url}/api/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Charx Export User' })
    });
    assert.equal(created.status, 201);
    const profile = (await created.json()).user;
    const session = await fetch(`${server.url}/api/users/select`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: profile.id })
    });
    assert.equal(session.status, 200);
    const cookie = (session.headers.get('set-cookie') || '').split(';')[0];

    const imported = await fetch(`${server.url}/api/characters/import`, {
      method: 'POST',
      headers: {
        'content-type': 'application/octet-stream',
        'x-card-filename': encodeURIComponent('api-export.charx'),
        cookie
      },
      body: archive
    });
    assert.equal(imported.status, 201);
    const character = (await imported.json()).character;

    const extensionsResponse = await fetch(`${server.url}/api/extensions`, { headers: { cookie } });
    const charxExtension = (await extensionsResponse.json()).extensions.find(item => item.id === 'charx');
    assert.deepEqual(charxExtension.characterExports, [
      { id: 'charx', label: 'CHARX', title: 'Export as .charx', order: 10 }
    ]);

    const exported = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/export/charx`, {
      headers: { cookie }
    });
    assert.equal(exported.status, 200);
    assert.match(exported.headers.get('content-type') || '', /^application\/zip/);
    assert.match(exported.headers.get('content-disposition') || '', /attachment; filename="API Export Charx\.charx"/);
    const exportedBuffer = Buffer.from(await exported.arrayBuffer());
    const parsed = await readArchiveCard(exportedBuffer);
    assert.deepEqual(parsed.names, [
      'card.json',
      'assets/icon/image/main.png',
      'assets/other/image/Api%20Art.png',
      'assets/other/image/Unused%20Art.png'
    ]);
    assert.equal(parsed.card.spec, 'chara_card_v3');
    assert.deepEqual(parsed.card.data.extensions, { other: { keep: true } });
    assert.equal(parsed.card.data.first_mes, 'Show ![Api Art](embeded://assets/other/image/Api%20Art.png) and ![Unused Art](embeded://assets/other/image/Unused%20Art.png).');
    assert.deepEqual(parsed.card.data.assets, [
      { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png', ext: 'png' },
      { type: 'x-risu-asset', name: 'Api Art', uri: 'embeded://assets/other/image/Api%20Art.png', ext: 'png' },
      { type: 'x-risu-asset', name: 'Unused Art', uri: 'embeded://assets/other/image/Unused%20Art.png', ext: 'png' }
    ]);
    assert.deepEqual(await parsed.read('assets/icon/image/main.png'), png);
    assert.deepEqual(await parsed.read('assets/other/image/Api%20Art.png'), png);

    const unknown = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/export/unknown`, {
      headers: { cookie }
    });
    assert.equal(unknown.status, 404);
    assert.equal((await unknown.json()).error, 'Unsupported export format');

    const roundtrip = await fetch(`${server.url}/api/characters/import`, {
      method: 'POST',
      headers: {
        'content-type': 'application/zip',
        'x-card-filename': encodeURIComponent('roundtrip.charx'),
        'x-card-duplicate-policy': 'rename',
        cookie
      },
      body: exportedBuffer
    });
    assert.equal(roundtrip.status, 201);
    const reimported = (await roundtrip.json()).character;
    assert.equal(reimported.hasAvatar, true);
    assert.equal(reimported.importSummary.media.imported, 2);
    const assetsResponse = await fetch(`${server.url}/api/characters/${encodeURIComponent(reimported.id)}/assets`, {
      headers: { cookie }
    });
    const assets = (await assetsResponse.json()).assets;
    assert.deepEqual(assets.map(asset => asset.uri).sort(), [
      'embeded://assets/other/image/Api%20Art.png',
      'embeded://assets/other/image/Unused%20Art.png'
    ]);
    const imageResponse = await fetch(`${server.url}/api/characters/${encodeURIComponent(reimported.id)}${assets[0].path}`, {
      headers: { cookie }
    });
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), png);
  } finally {
    await server.stop();
  }
});

test('exports greeting images as Risu tags with metadata and restores them on import through the API', async () => {
  const server = await startServer();
  try {
    const created = await fetch(`${server.url}/api/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Charx Greeting User' })
    });
    assert.equal(created.status, 201);
    const profile = (await created.json()).user;
    const session = await fetch(`${server.url}/api/users/select`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: profile.id })
    });
    assert.equal(session.status, 200);
    const cookie = (session.headers.get('set-cookie') || '').split(';')[0];

    const createdCharacter = await fetch(`${server.url}/api/characters`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ name: 'Greeting Export API', first_mes: 'Hello.', alternate_greetings: ['Alt.'] })
    });
    assert.equal(createdCharacter.status, 201);
    const character = (await createdCharacter.json()).character;

    const avatarResponse = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/avatar`, {
      method: 'PUT',
      headers: { 'content-type': 'image/png', cookie },
      body: png
    });
    assert.equal(avatarResponse.status, 200);
    const storedAvatar = Buffer.from(await (await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/avatar`, {
      headers: { cookie }
    })).arrayBuffer());

    const imageUpload = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/images`, {
      method: 'POST',
      headers: { 'content-type': 'image/png', cookie },
      body: png
    });
    assert.equal(imageUpload.status, 201);
    const greetingImage = (await imageUpload.json()).image;

    const saved = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({
        name: 'Greeting Export API',
        first_mes: 'Hello.',
        alternate_greetings: ['Alt.'],
        greeting_images: [[{
          id: greetingImage.id,
          path: greetingImage.path,
          mime: greetingImage.mime,
          assetUri: 'embeded://assets/other/image/api-greeting.png',
          modelVisible: true,
          fullsize: true
        }], []]
      })
    });
    assert.equal(saved.status, 200);

    const settingsResponse = await fetch(`${server.url}/api/extensions/charx/data`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ greetingImages: 'inline', risuImageTags: 'risu', archiveLayout: 'prefixed' })
    });
    assert.equal(settingsResponse.status, 200);

    const exported = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/export/charx`, {
      headers: { cookie }
    });
    assert.equal(exported.status, 200);
    const exportedBuffer = Buffer.from(await exported.arrayBuffer());
    assert.equal(exportedBuffer.subarray(0, storedAvatar.length).equals(storedAvatar), true);
    const parsed = await readArchiveCard(exportedBuffer);
    assert.deepEqual(parsed.names, [
      'card.json',
      'assets/icon/image/main.png',
      'assets/other/image/api-greeting.png'
    ]);
    assert.equal(parsed.card.data.first_mes, 'Hello.\n\n<img="api-greeting.png">');
    assert.deepEqual(parsed.card.data.extensions.little_tavern.asset_properties, {
      'embeded://assets/other/image/api-greeting.png': { greeting: 0, modelVisible: true, fullsize: true }
    });
    assert.deepEqual(await parsed.read('assets/other/image/api-greeting.png'), png);

    const roundtrip = await fetch(`${server.url}/api/characters/import`, {
      method: 'POST',
      headers: {
        'content-type': 'application/zip',
        'x-card-filename': encodeURIComponent('greeting-roundtrip.charx'),
        'x-card-duplicate-policy': 'rename',
        cookie
      },
      body: exportedBuffer
    });
    assert.equal(roundtrip.status, 201);
    const reimported = (await roundtrip.json()).character;
    assert.equal(reimported.importSummary.media.imported, 1);
    const restored = await (await fetch(`${server.url}/api/characters/${encodeURIComponent(reimported.id)}`, {
      headers: { cookie }
    })).json();
    const restoredCard = restored.character;
    assert.equal(restoredCard.first_mes, 'Hello.\n\n![api-greeting.png](embeded://assets/other/image/api-greeting.png)');
    assert.equal(restoredCard.extensions?.little_tavern?.asset_properties, undefined);
    assert.equal(restoredCard.greeting_images.length, 2);
    assert.equal(restoredCard.greeting_images[0].length, 1);
    assert.equal(restoredCard.greeting_images[0][0].assetUri, 'embeded://assets/other/image/api-greeting.png');
    assert.equal(restoredCard.greeting_images[0][0].modelVisible, true);
    assert.equal(restoredCard.greeting_images[0][0].fullsize, true);
    assert.equal(restoredCard.greeting_images[1].length, 0);
    const restoredImage = await fetch(`${server.url}/api/characters/${encodeURIComponent(reimported.id)}${restoredCard.greeting_images[0][0].path}`, {
      headers: { cookie }
    });
    assert.deepEqual(Buffer.from(await restoredImage.arrayBuffer()), png);
  } finally {
    await server.stop();
  }
});

test('export route requires a character and an enabled export provider', async () => {
  const server = await startServer();
  try {
    const created = await fetch(`${server.url}/api/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Charx Export Error User' })
    });
    const profile = (await created.json()).user;
    const session = await fetch(`${server.url}/api/users/select`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: profile.id })
    });
    const cookie = (session.headers.get('set-cookie') || '').split(';')[0];
    const missing = await fetch(`${server.url}/api/characters/Missing/export/charx`, { headers: { cookie } });
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error, 'Character not found');
    const disabled = await fetch(`${server.url}/api/extensions`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ extensions: { charx: false } })
    });
    assert.equal(disabled.status, 200);
    const exportDisabled = await fetch(`${server.url}/api/characters/Missing/export/charx`, { headers: { cookie } });
    assert.equal(exportDisabled.status, 404);
    assert.equal((await exportDisabled.json()).error, 'Unsupported export format');
  } finally {
    await server.stop();
  }
});
