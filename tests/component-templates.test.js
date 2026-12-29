import { test } from 'node:test';
import assert from 'node:assert/strict';

function decodeEntities(text) {
  return String(text)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function decoderDocument() {
  return {
    createElement() {
      let html = '';
      return {
        children: [],
        get innerHTML() {
          return html;
        },
        set innerHTML(value) {
          html = String(value);
          this.children = [{
            getAttribute(name) {
              const quoted = String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
              const match = new RegExp(`${quoted}="([^"]*)"`).exec(html);
              return match ? decodeEntities(match[1]) : null;
            }
          }];
        },
        get textContent() {
          return decodeEntities(html);
        },
        set textContent(value) {
          html = String(value);
        }
      };
    }
  };
}

globalThis.document = decoderDocument();

const { compile } = await import('vue');
const { readFile } = await import('node:fs/promises');
const AsyncSelect = (await import('../public/components/async-select.js')).default;
const EditablePicker = (await import('../public/components/editable-picker.js')).default;
const SplitButton = (await import('../public/components/split-button.js')).default;
const { normalizeSplitButtonOptions, selectedSplitButtonOption } = await import('../public/components/split-button.js');
const RequestParameterControl = (await import('../public/components/request-parameter-control.js')).default;
const RequestParameterField = (await import('../public/components/request-parameter-field.js')).default;
const SettingsControl = (await import('../public/components/settings-control.js')).default;
const SettingsFields = (await import('../public/components/settings-fields.js')).default;
const SettingHelp = (await import('../public/components/setting-help.js')).default;
const ExtensionSettingsPanel = (await import('../public/components/extension-settings-panel.js')).default;
const SecretField = (await import('../public/components/secret-field.js')).default;
const LlmRoutingTable = (await import('../public/components/llm-routing.js')).default;
const ImagegenProfiles = (await import('../public/components/imagegen-profiles.js')).default;
const ShortcutRecorder = (await import('../public/components/shortcut-recorder.js')).default;
const PromptProgress = (await import('../public/components/prompt-progress.js')).default;
const GreetingMedia = (await import('../public/components/greeting-media.js')).default;
const { PANEL_TEMPLATE: BookquotesPanelTemplate } = await import('../extensions/bookquotes/client.js');
const quickView = await readFile(new URL('../public/views/sidebars/quick.html', import.meta.url), 'utf8');
const pickerView = await readFile(new URL('../public/views/picker.html', import.meta.url), 'utf8');
const toolsView = await readFile(new URL('../public/views/tools.html', import.meta.url), 'utf8');
const templatesView = await readFile(new URL('../public/views/templates.html', import.meta.url), 'utf8');
const contextBuilderView = await readFile(new URL('../public/views/context-builder.html', import.meta.url), 'utf8');
const settingsView = await readFile(new URL('../public/views/settings.html', import.meta.url), 'utf8');
const messagesView = await readFile(new URL('../public/views/chat/messages.html', import.meta.url), 'utf8');
const greetingsView = await readFile(new URL('../public/views/character/greetings.html', import.meta.url), 'utf8');
const settingsPanelViews = await Promise.all(
  ['interface', 'fonts', 'chat', 'chats', 'buttons', 'shortcuts', 'characters', 'card-import', 'card-export', 'toast', 'context', 'tools', 'routing'].map(
    name => readFile(new URL(`../public/views/settings/${name}.html`, import.meta.url), 'utf8')
  )
);
const connectionsFormView = await readFile(new URL('../public/views/connections/form.html', import.meta.url), 'utf8');

test('compiles the generated settings component templates', () => {
  for (const component of [AsyncSelect, EditablePicker, SplitButton, RequestParameterControl, RequestParameterField, SettingsControl, SettingsFields, SettingHelp, ExtensionSettingsPanel, SecretField, LlmRoutingTable, ImagegenProfiles, ShortcutRecorder, PromptProgress, GreetingMedia]) {
    assert.doesNotThrow(() => compile(component.template));
  }
});

test('normalizes split button options and resolves the selected option', () => {
  const options = normalizeSplitButtonOptions([
    { value: 'png', label: 'PNG', title: 'Export as PNG' },
    { id: 'charx', label: 'CHARX' },
    { value: 'charx', label: 'DUPLICATE' },
    { value: 'png', label: 'PNG DUPLICATE' },
    { value: '' },
    'json'
  ]);
  assert.deepEqual(options, [
    { value: 'png', label: 'PNG', title: 'Export as PNG' },
    { value: 'charx', label: 'CHARX', title: 'CHARX' },
    { value: 'json', label: 'json', title: 'json' }
  ]);
  assert.equal(selectedSplitButtonOption(options, 'charx').label, 'CHARX');
  assert.equal(selectedSplitButtonOption(options, 'missing').value, 'png');
  assert.equal(selectedSplitButtonOption([], 'png'), null);
});

test('compiles the bookquotes settings panel', () => {
  assert.doesNotThrow(() => compile(BookquotesPanelTemplate));
});

test('compiles the quick sidebar view', () => {
  assert.doesNotThrow(() => compile(quickView));
});

test('compiles the tools view', () => {
  assert.doesNotThrow(() => compile(toolsView));
});

test('compiles the login picker view', () => {
  assert.doesNotThrow(() => compile(pickerView));
});

test('compiles the chat message list', () => {
  assert.doesNotThrow(() => compile(messagesView));
});

test('compiles the character greeting preview', () => {
  assert.doesNotThrow(() => compile(greetingsView));
});

test('compiles the template and context builder views', () => {
  assert.doesNotThrow(() => compile(templatesView));
  assert.doesNotThrow(() => compile(contextBuilderView));
});

test('compiles the connection form view', () => {
  assert.doesNotThrow(() => compile(connectionsFormView));
});

test('compiles the settings views', () => {
  assert.doesNotThrow(() => compile(settingsView));
  for (const view of settingsPanelViews) {
    assert.doesNotThrow(() => compile(view));
  }
});

test('renders segmented boolean settings as field cards', () => {
  const field = {
    type: 'boolean',
    control: 'segmented',
    options: [{ id: false, label: 'Keep original' }, { id: true, label: 'Downscale' }]
  };
  assert.equal(SettingsFields.methods.fieldTag(field), 'div');
  assert.equal(SettingsFields.methods.fieldTag({ type: 'boolean' }), 'label');
  assert.equal(SettingsControl.computed.useSegmented.call({ field, options: [] }), true);
  assert.equal(SettingsControl.computed.useSegmented.call({ field: { type: 'boolean' }, options: [] }), false);
});

test('compiles control branches with expressions joined by and', () => {
  const template = '<div v-if="a"></div><div v-else-if="b && c"></div><div v-else-if="d"></div>';
  assert.doesNotThrow(() => compile(template));
});
