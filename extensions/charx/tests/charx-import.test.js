import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { makeZip } from '../../../tests/support/zip.js';
import { startServer } from '../../../tests/support/server-process.js';
import { CardImportError } from '../../../lib/card-import.js';
import { rewriteStaticRisuImages, sanitizeCharxCard } from '../charx-import.js';
import { readZipEntries, readZipEntry } from '../../../lib/zip.js';
import { parseMarkdown } from '../../../public/parser.js';
import { appOptions } from '../../../public/app-options.js';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'little-tavern-charx-'));
process.env.TAVERN_STORAGE = root;
const characters = await import('../../../lib/characters.js');
const images = await import('../../../lib/character-images.js');
const settingsStore = await import('../../../lib/settings.js');
const uiSettings = await import('../../../lib/ui-settings.js');

async function saveCharxSettings(targetUser, value) {
  await settingsStore.updateSettings(targetUser, settings => {
    if (!settings.extensionData || typeof settings.extensionData !== 'object' || Array.isArray(settings.extensionData)) {
      settings.extensionData = {};
    }
    const current = settings.extensionData.charx;
    settings.extensionData.charx = {
      ...(current && typeof current === 'object' && !Array.isArray(current) ? current : {}),
      ...value
    };
  });
}

const user = { handle: 'charx-user' };
const png = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000002000100e221bc330000000049454e44ae426082',
  'hex'
);

after(async () => {
  await fs.rm(root, { recursive: true, force: true });
});

function charxArchive(card, extra = [], prefix = Buffer.alloc(0)) {
  const zip = makeZip([
    { name: 'card.json', data: JSON.stringify(card), deflate: true },
    ...extra
  ]);
  return Buffer.concat([prefix, zip]);
}

test('imports prefixed charx archives with cleaned card fields and card assets', async () => {
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'Charx Hero',
      description: 'Hero description.',
      first_mes: 'Hello <img="Hero Happy"> and <img src="{{raw::dynamic}}">.',
      alternate_greetings: ['Alt <img src="Hero Happy">'],
      tags: ['one'],
      extensions: {
        depth_prompt: { prompt: 'Stay in character.', depth: 2, role: 'system' },
        risuai: { backgroundHTML: '<style>body{}</style>', lowLevelAccess: true }
      },
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png' },
        { type: 'x-risu-asset', name: 'Hero Happy', uri: 'embeded://assets/other/image/Hero Happy.png' },
        { type: 'x-risu-asset', name: 'Canonical', uri: 'embeded://assets/other/image/Canonical.webp' },
        { type: 'x-risu-asset', name: 'Unsupported', uri: 'embeded://assets/other/image/audio.mp3' }
      ],
      character_book: {
        name: 'Hero Book',
        scan_depth: 4,
        extensions: { risu_fullWordMatching: false },
        entries: [
          { name: 'Normal', comment: 'Normal', keys: ['hero'], content: 'Plain lore.', enabled: true, constant: false, use_regex: false, mode: 'normal', extensions: { risu_case_sensitive: false, case_sensitive: true } },
          { name: 'Folder', keys: ['\uf000folder:abc'], content: '', mode: 'folder', constant: false, enabled: true },
          { name: 'Child', keys: ['hero'], folder: '\uf000folder:abc', content: 'Child lore.', enabled: true, constant: false, mode: 'normal' },
          { name: 'Data', keys: [''], content: '@@dont_activate {"schema":"asset-maid"}', enabled: true, constant: false },
          { name: 'Depth', keys: [''], content: '@@depth 0\n\nDepth lore.', enabled: true, constant: true },
          { name: 'Unrecursive', keys: ['hero'], content: '@@unrecursive\n\nUnrecursive lore.', enabled: true, constant: false },
          { name: 'Empty', keys: ['hero'], content: '   ', enabled: true, constant: false },
          { name: 'Dangling', keys: [''], content: 'Never active.', enabled: true, constant: false },
          { name: 'Always', keys: [''], content: 'Always on.', enabled: true, constant: true }
        ]
      }
    }
  };
  const prefix = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(700, 0x41)]);
  const archive = charxArchive(card, [
    { name: 'assets/icon/image/main.png', data: png },
    { name: 'assets/other/image/Hero Happy.png', data: png, deflate: true },
    { name: 'assets/other/image/Canonical.webp', data: png },
    { name: 'assets/other/image/audio.mp3', data: Buffer.from('ID3 not an image') },
    { name: 'module.risum', data: Buffer.from('ignored') },
    { name: 'x_meta/iconx.json', data: '{}' }
  ], prefix);

  const entries = await readZipEntries(archive);
  assert.ok(entries.some(entry => entry.name === 'card.json'));
  assert.deepEqual(await readZipEntry(archive, entries.find(entry => entry.name === 'card.json')), Buffer.from(JSON.stringify(card)));

  const character = await characters.importCharacterCard(user, { data: archive, filename: 'charx-hero.charx' });
  assert.equal(character.name, 'Charx Hero');
  assert.equal(character.hasAvatar, true);
  assert.equal(character.lorebookEntries, 5);
  assert.equal(character.importSummary.format, '.charx');
  assert.equal(character.importSummary.bytes, archive.length);
  assert.equal(character.importSummary.greetings, 2);
  assert.deepEqual(character.importSummary.lorebook, { entries: 5, disabled: 0 });
  assert.equal(character.importSummary.avatar.imported, true);
  assert.equal(character.importSummary.media.imported, 2);

  const loaded = await characters.getCharacterCard(user, character.id);
  assert.match(loaded.first_mes, /!\[Hero Happy\]\(embeded:\/\/assets\/other\/image\/Hero%20Happy\.png\)/);
  assert.match(loaded.first_mes, /<img src="\{\{raw::dynamic\}\}">/);
  assert.match(loaded.alternate_greetings[0], /!\[Hero Happy\]\(embeded:\/\/assets\/other\/image\/Hero%20Happy\.png\)/);
  assert.equal(loaded.lorebook.entries.length, 5);
  const depth = loaded.lorebook.entries.find(entry => entry.name === 'Depth');
  assert.equal(depth.position, 'depth:system');
  assert.equal(depth.depth, 0);
  assert.equal(depth.constant, true);
  assert.equal(depth.content, 'Depth lore.');
  const unrecursive = loaded.lorebook.entries.find(entry => entry.name === 'Unrecursive');
  assert.equal(unrecursive.content, 'Unrecursive lore.');
  const normal = loaded.lorebook.entries.find(entry => entry.name === 'Normal');
  assert.equal(normal.caseSensitive, true);
  assert.equal(normal.content, 'Plain lore.');

  const storedCard = JSON.parse(await fs.readFile(path.join(root, 'users', user.handle, 'characters', character.id, 'card.json'), 'utf8'));
  assert.equal(storedCard.data.assets, undefined);
  assert.equal(storedCard.data.extensions.risuai, undefined);
  assert.deepEqual(storedCard.data.extensions.depth_prompt, { prompt: 'Stay in character.', depth: 2, role: 'system' });
  assert.equal(storedCard.data.character_book.extensions, undefined);
  assert.equal(storedCard.data.character_book.entries.some(entry => entry.name === 'Folder' || entry.name === 'Data'), false);
  assert.equal(storedCard.data.character_book.entries.some(entry => entry.extensions && 'risu_case_sensitive' in entry.extensions), false);

  const assets = await images.loadCharacterCardAssets(user, character.id);
  assert.equal(assets.length, 2);
  const happy = assets.find(asset => asset.name === 'Hero Happy');
  assert.equal(happy.uri, 'embeded://assets/other/image/Hero%20Happy.png');
  assert.equal(happy.mime, 'image/png');
  const canonical = assets.find(asset => asset.name === 'Canonical');
  assert.equal(canonical.uri, 'embeded://assets/other/image/Canonical.webp');
  assert.equal(canonical.mime, 'image/png');
  const fileName = happy.path.split('/').pop();
  assert.deepEqual((await images.readCharacterImage(user, character.id, fileName)).data, png);

  assert.deepEqual(await images.pruneCharacterImages(user, character.id, [happy.id]), { deleted: [] });
  assert.equal((await images.deleteCharacterImage(user, character.id, happy.id)).kept, true);
  assert.deepEqual((await images.readCharacterImage(user, character.id, fileName)).data, png);
});

test('matches percent-encoded charx asset URIs to raw archive entry names and skips unsupported avatars', async () => {
  const user = { handle: 'charx-encoded' };
  const gif = Buffer.from('GIF89a0000000000000000', 'latin1');
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'Encoded Charx',
      first_mes: 'Show <img="Encoded Art">.',
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main%20icon.png' },
        { type: 'x-risu-asset', name: 'Encoded Art', uri: 'embeded://assets/other/image/Encoded%20Art.png' }
      ]
    }
  };
  const archive = charxArchive(card, [
    { name: 'assets/icon/image/main icon.png', data: gif },
    { name: 'assets/other/image/Encoded Art.png', data: png }
  ]);
  const character = await characters.importCharacterCard(user, { data: archive, filename: 'encoded-charx.charx' });
  assert.equal(character.hasAvatar, false);
  const loaded = await characters.getCharacterCard(user, character.id);
  assert.match(loaded.first_mes, /!\[Encoded Art\]\(embeded:\/\/assets\/other\/image\/Encoded%20Art\.png\)/);
  const assets = await images.loadCharacterCardAssets(user, character.id);
  assert.equal(assets.length, 1);
  assert.equal(assets[0].uri, 'embeded://assets/other/image/Encoded%20Art.png');
});

test('applies card import media policy and limits to charx assets', async () => {
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'Policy Charx',
      first_mes: 'Show <img="Used Greeting">.',
      character_book: {
        entries: [
          { name: 'Linked', keys: ['book'], content: 'See ![Used Lore](embeded://assets/other/image/Used%20Lore.png).', enabled: true, constant: false }
        ]
      },
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png' },
        { type: 'x-risu-asset', name: 'Used Greeting', uri: 'embeded://assets/other/image/Used%20Greeting.png' },
        { type: 'x-risu-asset', name: 'Unused One', uri: 'embeded://assets/other/image/Unused%20One.png' },
        { type: 'x-risu-asset', name: 'Used Lore', uri: 'embeded://assets/other/image/Used%20Lore.png' },
        { type: 'x-risu-asset', name: 'Unused Two', uri: 'embeded://assets/other/image/Unused%20Two.png' }
      ]
    }
  };
  const archive = charxArchive(card, [
    { name: 'assets/icon/image/main.png', data: png },
    { name: 'assets/other/image/Used%20Greeting.png', data: png },
    { name: 'assets/other/image/Unused%20One.png', data: png },
    { name: 'assets/other/image/Used%20Lore.png', data: png },
    { name: 'assets/other/image/Unused%20Two.png', data: png }
  ]);

  const discardUser = { handle: 'charx-discard-user' };
  await saveCharxSettings(discardUser, { unusedMedia: 'discard' });
  const discarded = await characters.importCharacterCard(discardUser, { data: archive, filename: 'policy.charx' });
  const discardedAssets = await images.loadCharacterCardAssets(discardUser, discarded.id);
  assert.deepEqual(discardedAssets.map(asset => asset.name).sort(), ['Used Greeting', 'Used Lore']);
  assert.deepEqual(discarded.importSummary.media, {
    total: 4,
    imported: 2,
    unused: 2,
    unsupported: 0,
    overLimit: 0,
    failed: 0
  });

  const limitedUser = { handle: 'charx-limit-user' };
  await saveCharxSettings(limitedUser, { unusedMedia: 'keep', maxAssets: 2 });
  const limited = await characters.importCharacterCard(limitedUser, { data: archive, filename: 'policy.charx' });
  const limitedAssets = await images.loadCharacterCardAssets(limitedUser, limited.id);
  assert.equal(limitedAssets.length, 2);
  assert.deepEqual(limited.importSummary.media, {
    total: 4,
    imported: 2,
    unused: 0,
    unsupported: 0,
    overLimit: 2,
    failed: 0
  });

  const largePng = Buffer.concat([png, Buffer.alloc(700 * 1024)]);
  const largeArchive = charxArchive(
    {
      spec: 'chara_card_v3',
      spec_version: '3.0',
      data: {
        name: 'Large Charx',
        assets: [
          { type: 'x-risu-asset', name: 'Large One', uri: 'embeded://assets/other/image/Large One.png' },
          { type: 'x-risu-asset', name: 'Large Two', uri: 'embeded://assets/other/image/Large Two.png' }
        ]
      }
    },
    [
      { name: 'assets/other/image/Large One.png', data: largePng },
      { name: 'assets/other/image/Large Two.png', data: largePng }
    ]
  );
  const sizeUser = { handle: 'charx-size-user' };
  await saveCharxSettings(sizeUser, { maxTotalMb: 1 });
  const sizeLimited = await characters.importCharacterCard(sizeUser, { data: largeArchive, filename: 'large.charx' });
  const sizeAssets = await images.loadCharacterCardAssets(sizeUser, sizeLimited.id);
  assert.equal(sizeAssets.length, 1);
  assert.equal(sizeLimited.importSummary.media.overLimit, 1);
});

test('honors card import behavior settings for tags, lorebooks, duplicates, and archive size', async () => {
  const user = { handle: 'charx-behavior-user' };
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'Behavior Card',
      first_mes: 'Show <img="Behavior Art">.',
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png' },
        { type: 'x-risu-asset', name: 'Behavior Art', uri: 'embeded://assets/other/image/Behavior%20Art.png' }
      ],
      character_book: {
        entries: [
          { name: 'Enabled', keys: ['on'], content: 'Enabled lore.', enabled: true },
          { name: 'Disabled', keys: ['off'], content: 'Disabled lore.', enabled: false }
        ]
      }
    }
  };
  const archive = charxArchive(card, [
    { name: 'assets/icon/image/main.png', data: png },
    { name: 'assets/other/image/Behavior%20Art.png', data: png }
  ]);
  await saveCharxSettings(user, { rewriteRisuTags: false });
  await uiSettings.saveUiSettings(user, {
    cardImportKeepDisabledLorebook: false,
    cardImportDuplicateNames: 'ask'
  });
  const imported = await characters.importCharacterCard(user, { data: archive, filename: 'behavior.charx' });
  assert.equal(imported.hasAvatar, true);
  assert.equal(imported.lorebookEntries, 1);
  const loaded = await characters.getCharacterCard(user, imported.id);
  assert.equal(loaded.first_mes, 'Show <img="Behavior Art">.');
  const assets = await images.loadCharacterCardAssets(user, imported.id);
  assert.equal(assets.length, 1);

  await assert.rejects(
    characters.importCharacterCard(user, { data: archive, filename: 'behavior.charx' }),
    error => error.status === 409
  );
  const copied = await characters.importCharacterCard(user, { data: archive, filename: 'behavior.charx', duplicatePolicy: 'rename' });
  assert.equal(copied.id, 'Behavior Card-2');

  const oversizedArchive = charxArchive(card, [
    { name: 'assets/icon/image/main.png', data: png },
    { name: 'assets/other/image/Behavior%20Art.png', data: png },
    { name: 'padding.bin', data: Buffer.alloc(1024 * 1024, 0x41) }
  ]);
  await saveCharxSettings(user, { maxArchiveMb: 1 });
  await assert.rejects(
    characters.importCharacterCard(user, {
      data: oversizedArchive,
      filename: 'behavior.charx'
    }),
    error => error.status === 413
  );
});

test('probes charx archives by content when the filename does not match', async () => {
  const user = { handle: 'charx-probe-user' };
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: { name: 'Probe Charx', description: 'Content-probed card.' }
  };
  const character = await characters.importCharacterCard(user, {
    data: charxArchive(card),
    filename: 'mystery.bin',
    mime: 'application/octet-stream'
  });
  assert.equal(character.name, 'Probe Charx');
});

test('rejects zip archives without a character card', async () => {
  const user = { handle: 'charx-plain-zip-user' };
  await assert.rejects(
    characters.importCharacterCard(user, {
      data: makeZip([{ name: 'notes.txt', data: 'nothing' }]),
      filename: 'plain.bin',
      mime: 'application/octet-stream'
    }),
    error => error instanceof CardImportError && error.message === 'Unsupported character card file'
  );
  await assert.rejects(
    characters.importCharacterCard(user, {
      data: Buffer.alloc(1024 * 1024 + 1, 0x41),
      filename: 'oversized.bin',
      mime: 'application/octet-stream',
      settings: { cardImportMaxCardMb: 1 }
    }),
    error => error instanceof CardImportError && error.message === 'Unsupported character card file'
  );
});

test('imports charx archives and serves card assets through the API', async () => {
  const card = {
    spec: 'chara_card_v3',
    spec_version: '3.0',
    data: {
      name: 'API Charx',
      first_mes: 'Show <img="Api Art">.',
      assets: [
        { type: 'icon', name: 'main', uri: 'embeded://assets/icon/image/main.png' },
        { type: 'x-risu-asset', name: 'Api Art', uri: 'embeded://assets/other/image/Api Art.png' }
      ]
    }
  };
  const archive = charxArchive(card, [
    { name: 'assets/icon/image/main.png', data: png },
    { name: 'assets/other/image/Api Art.png', data: png }
  ]);
  const server = await startServer();
  try {
    const created = await fetch(`${server.url}/api/users`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Charx API User' })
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
        'x-card-filename': encodeURIComponent('api-charx.charx'),
        cookie
      },
      body: archive
    });
    assert.equal(imported.status, 201);
    const character = (await imported.json()).character;
    assert.equal(character.name, 'API Charx');

    const assetsResponse = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}/assets`, { headers: { cookie } });
    assert.equal(assetsResponse.status, 200);
    const assets = (await assetsResponse.json()).assets;
    assert.equal(assets.length, 1);
    assert.equal(assets[0].uri, 'embeded://assets/other/image/Api%20Art.png');
    const imageResponse = await fetch(`${server.url}/api/characters/${encodeURIComponent(character.id)}${assets[0].path}`, { headers: { cookie } });
    assert.equal(imageResponse.status, 200);
    assert.deepEqual(Buffer.from(await imageResponse.arrayBuffer()), png);

    const settingsResponse = await fetch(`${server.url}/api/ui-settings`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ cardImportDuplicateNames: 'ask' })
    });
    assert.equal(settingsResponse.status, 200);
    const charxSettingsResponse = await fetch(`${server.url}/api/extensions/charx/data`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ maxArchiveMb: 1 })
    });
    assert.equal(charxSettingsResponse.status, 200);
    const importHeaders = {
      'content-type': 'application/octet-stream',
      'x-card-filename': encodeURIComponent('api-charx.charx'),
      cookie
    };
    const conflict = await fetch(`${server.url}/api/characters/import`, { method: 'POST', headers: importHeaders, body: archive });
    assert.equal(conflict.status, 409);
    const copyResponse = await fetch(`${server.url}/api/characters/import`, {
      method: 'POST',
      headers: { ...importHeaders, 'x-card-duplicate-policy': 'rename' },
      body: archive
    });
    assert.equal(copyResponse.status, 201);
    assert.equal((await copyResponse.json()).character.id, 'API Charx-2');
    const oversizedArchive = charxArchive(card, [
      { name: 'assets/icon/image/main.png', data: png },
      { name: 'assets/other/image/Api Art.png', data: png },
      { name: 'padding.bin', data: Buffer.alloc(1024 * 1024, 0x41) }
    ]);
    const tooLarge = await fetch(`${server.url}/api/characters/import`, {
      method: 'POST',
      headers: importHeaders,
      body: oversizedArchive
    });
    assert.equal(tooLarge.status, 413);
  } finally {
    await server.stop();
  }
});

test('rejects charx archives without a card', async () => {
  const empty = makeZip([{ name: 'notes.txt', data: 'nothing' }]);
  await assert.rejects(
    characters.importCharacterCard(user, { data: empty, filename: 'empty.charx' }),
    error => error instanceof CardImportError
  );
});

test('rewrites only static risu image tags and resolves card asset markdown statically', () => {
  const saved = [{ uri: 'embeded://assets/other/image/Hero%20Happy.png', name: 'Hero Happy' }];
  const card = sanitizeCharxCard({
    spec: 'chara_card_v3',
    data: {
      first_mes: '<img="Hero Happy"> <img="Hero Happy"> <img="Missing"> <img="Hero Happy">',
      alternate_greetings: ['<img src=Hero Happy>'],
      description: '<img="Hero Happy">'
    }
  });
  const rewritten = rewriteStaticRisuImages(card, saved);
  assert.equal(rewritten.data.first_mes.match(/!\[Hero Happy\]\(embeded:/g)?.length, 3);
  assert.match(rewritten.data.first_mes, /<img="Missing">/);
  assert.match(rewritten.data.alternate_greetings[0], /!\[Hero Happy\]\(embeded:/);
  assert.equal(rewritten.data.description, '<img="Hero Happy">');

  const resolver = appOptions.methods.markdownAssetImageResolver.call(
    { visionSupported: true },
    [],
    () => null,
    {
      fallbackAssets: new Map([['embeded://assets/other/image/Hero%20Happy.png', { path: '/images/12345678-1234-1234-1234-123456789abc.png' }]]),
      fallbackSource: asset => `/api/characters/card${asset.path}`
    }
  );
  const html = parseMarkdown('![Hero](embeded://assets/other/image/Hero%20Happy.png)', {
    resolveAssetImage: resolver
  });
  assert.match(html, /src="\/api\/characters\/card\/images\/12345678-1234-1234-1234-123456789abc\.png"/);
  assert.match(html, /class="markdown-asset-image-wrap"/);
  assert.equal(html.includes('message-image-open'), false);
});
