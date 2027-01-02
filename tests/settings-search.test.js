import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appOptions } from '../public/app-options.js';
import {
  matchedSettingsSearchCategories,
  normalizeSettingsSearch,
  registerSettingsSearchItem,
  settingsCardSearchText,
  settingsPanelSearchText,
  settingsSearchMatches,
  settingsSearchState,
  settingsSearchTokens,
  unregisterSettingsSearchItem,
  updateSettingsSearchItem
} from '../public/settings-search.js';

const settings = appOptions.computed;

function categoryState(query) {
  return {
    settingsSearch: query,
    settingsCategories: [
      { id: 'interface', group: 'main', label: 'User interface', keywords: 'appearance ui' },
      { id: 'fonts', group: 'main', label: 'Fonts', keywords: 'typeface writing systems' },
      { id: 'chat', group: 'main', label: 'Chat', keywords: 'history messages' }
    ],
    extensionSettingsCategories: [],
    extensionSettingsPanels: []
  };
}

function visibleCategories(state) {
  return settings.visibleSettingsCategories.call(state).map(category => category.id);
}

test('builds settings category classes from labels', () => {
  const categoryClass = appOptions.methods.settingsCategoryClass;
  assert.equal(categoryClass('Card export'), 'settings-category-card-export');
  assert.equal(categoryClass('  User   interface! '), 'settings-category-user-interface');
  assert.equal(categoryClass('Café'), 'settings-category-cafe');
  assert.equal(categoryClass(''), '');
  assert.equal(categoryClass(null), '');
});

test('builds settings options container classes from their category labels', () => {
  const state = {
    allSettingsCategories: [
      { id: 'card-export', label: 'Card export' },
      { id: 'interface', label: 'User interface' }
    ]
  };
  const optionsClass = appOptions.methods.settingsOptionsClass;
  assert.equal(optionsClass.call(state, 'card-export'), 'settings-category-card-export');
  assert.equal(optionsClass.call(state, 'interface'), 'settings-category-user-interface');
  assert.equal(optionsClass.call(state, 'missing'), 'settings-category-missing');
});

test('matches every search word in any order', () => {
  assert.equal(normalizeSettingsSearch('  Font   Scale '), 'font scale');
  assert.deepEqual(settingsSearchTokens('Font Scale'), ['font', 'scale']);
  assert.deepEqual(settingsSearchTokens('   '), []);
  assert.equal(settingsSearchMatches('Font scale', ['scale', 'font']), true);
  assert.equal(settingsSearchMatches('Font scale', ['scale', 'width']), false);
  assert.equal(settingsSearchMatches('Font scale', []), false);
  assert.equal(settingsSearchMatches('', ['font']), false);
});

test('collects setting card text with attribute labels and without quick pins', () => {
  const pin = { closest: () => ({ classList: [] }), getAttribute: () => 'Pin Plain to Quick' };
  const toggle = {
    closest: () => null,
    getAttribute: name => (name === 'aria-label' ? 'Monospace for Plain' : null)
  };
  const card = {
    textContent: 'Plain (Plain)',
    getAttribute: name => (name === 'title' ? 'Message buttons' : null),
    querySelectorAll: () => [pin, toggle]
  };

  assert.equal(
    settingsCardSearchText(card, 'Monospace'),
    'monospace plain (plain) message buttons monospace for plain'
  );
});

test('collects extension panel labels, hints, and option labels', () => {
  const panel = {
    label: 'Notes',
    keywords: 'paper messages',
    fields: [
      {
        label: 'Style',
        description: 'Note skin',
        hint: 'Choose a look',
        keywords: 'themed',
        options: [{ label: 'Receipt', description: 'Paper slip' }]
      }
    ]
  };

  assert.equal(
    settingsPanelSearchText(panel),
    'notes paper messages style note skin choose a look themed receipt paper slip'
  );
});

test('finds a category through the settings it contains', () => {
  const state = categoryState('monospace');
  state.allSettingsCategories = settings.allSettingsCategories.call(state);
  assert.deepEqual(visibleCategories(state), []);

  const entry = registerSettingsSearchItem('chat');
  updateSettingsSearchItem(entry, 'text styles monospace italic');
  assert.deepEqual(visibleCategories(state), ['chat']);

  state.settingsSearch = 'italic monospace';
  assert.deepEqual(visibleCategories(state), ['chat']);

  state.settingsSearch = 'italic width';
  assert.deepEqual(visibleCategories(state), []);

  updateSettingsSearchItem(entry, 'text styles monospace italic quoted');
  state.settingsSearch = 'quoted';
  assert.deepEqual(visibleCategories(state), ['chat']);

  unregisterSettingsSearchItem(entry);
  assert.equal(matchedSettingsSearchCategories(settingsSearchTokens('monospace')).size, 0);
});

test('still finds a category by its own label and keywords', () => {
  const state = categoryState('writing systems');
  state.allSettingsCategories = settings.allSettingsCategories.call(state);
  assert.deepEqual(visibleCategories(state), ['fonts']);

  state.settingsSearch = 'font scale';
  assert.deepEqual(visibleCategories(state), []);

  state.settingsSearch = '';
  assert.deepEqual(visibleCategories(state), ['chat', 'fonts', 'interface']);
});

test('mounts every panel while searching and shows only matching ones', () => {
  const methods = appOptions.methods;
  const state = { settingsCategory: 'chat', settingsSearch: '', settingsCategoryVisible: true };
  assert.equal(methods.settingsPanelRendered.call(state, 'chat'), true);
  assert.equal(methods.settingsPanelRendered.call(state, 'fonts'), false);

  state.settingsSearch = 'font';
  assert.equal(methods.settingsPanelRendered.call(state, 'fonts'), true);
  assert.equal(methods.settingsPanelRendered.call(state, 'toast'), true);

  state.settingsCategoryVisible = false;
  assert.equal(methods.settingsPanelShown.call(state, 'chat'), false);

  state.settingsCategoryVisible = true;
  assert.equal(methods.settingsPanelShown.call(state, 'chat'), true);
  assert.equal(methods.settingsPanelShown.call(state, 'fonts'), false);
});

test('search query comes from the shared search state', () => {
  const descriptor = settings.settingsSearch;
  try {
    settingsSearchState.query = 'toast';
    assert.equal(descriptor.get.call({}), 'toast');
    descriptor.set.call({}, 'font');
    assert.equal(settingsSearchState.query, 'font');
    descriptor.set.call({}, undefined);
    assert.equal(settingsSearchState.query, '');
  } finally {
    settingsSearchState.query = '';
  }
});
