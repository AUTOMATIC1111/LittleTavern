import { createApp } from 'vue';
import { appOptions } from './app-options.js';
import { installUiErrorHandlers } from './ui-errors.js';
import { installCodeBlockActions } from './code-blocks.js';
import { installAssetImageActions } from './asset-image-actions.js';
import { markdownHtmlDirective } from './markdown-dom.js';
import { autosizeLimit } from './autosize.js';
import { api as extensionApi } from './api.js';
import { startExtensions } from './extension-core/loader.js';
import { registerSpeakerTool } from './group-chat.js';
import EditablePicker from './components/editable-picker.js';
import SliderInput from './components/slider-input.js';
import SplitButton from './components/split-button.js';
import ExtensionAnchor from './components/extension-anchor.js';
import ReorderableList from './components/reorderable-list.js';
import QuickPin from './components/quick-pin.js';
import RequestParameterField from './components/request-parameter-field.js';
import RequestParameterControl from './components/request-parameter-control.js';
import ImagegenProfiles from './components/imagegen-profiles.js';
import ImagegenConnections from './components/imagegen-connections.js';
import LlmRoutingTable from './components/llm-routing.js';
import ChatMessage from './components/chat-message.js';
import ChatMessageList from './components/chat-message-list.js';
import InlineToolBody from './components/inline-tool-body.js';
import MessageImages from './components/message-images.js';
import GreetingMedia from './components/greeting-media.js';
import ReasoningPanel from './components/reasoning-panel.js';
import FadeImage from './components/fade-image.js';
import SettingsField from './components/settings-field.js';
import SettingsToggle from './components/settings-toggle.js';
import SettingsControl from './components/settings-control.js';
import SettingsFields from './components/settings-fields.js';
import SettingHelp from './components/setting-help.js';
import ExtensionSettingsPanel from './components/extension-settings-panel.js';
import SecretField from './components/secret-field.js';
import SegmentedControl from './components/segmented-control.js';
import TabButton from './components/tab-button.js';
import EditTab from './components/edit-tab.js';
import IconButton from './components/icon-button.js';
import EmptyState from './components/empty-state.js';
import TogglePill from './components/toggle-pill.js';
import PromptProgress from './components/prompt-progress.js';
import ToolDefinition from './components/tool-definition.js';
import ActionInput from './components/action-input.js';
import ShortcutRecorder from './components/shortcut-recorder.js';
import { createTavernScene } from './picker-scene.js';

const app = createApp(appOptions);

installUiErrorHandlers({
  app,
  notify: message => {
    try {
      extensionApi.ui.notify(message);
    } catch {}
  }
});

const NOTES_PREVIEW_STYLES = `
:host {
  display: block;
  color: var(--text);
  font: inherit;
  line-height: 1.55;
  overflow: visible;
  overflow-wrap: anywhere;
}
:host img,
:host video,
:host svg {
  max-width: 100%;
  height: auto;
}
:host a {
  color: var(--accent-strong);
}
:host p {
  margin: 0.2em 0;
}
:host h1,
:host h2,
:host h3,
:host h4,
:host h5,
:host h6 {
  margin: 0.7em 0 0.3em;
  font-size: 1em;
}
:host h1 {
  font-size: 1.25em;
}
:host h2 {
  font-size: 1.15em;
}
:host h3 {
  font-size: 1.05em;
}
:host ul,
:host ol {
  margin: 0.4em 0;
  padding-left: 1.4em;
}
:host li {
  margin: 0.15em 0;
}
:host blockquote {
  margin: 0.5em 0;
  padding-left: 0.75em;
  border-left: 3px solid var(--border);
}
:host code {
  padding: 0.1em 0.3em;
  background: var(--code-bg);
  border-radius: var(--radius-sm);
  font-size: 0.88em;
}
:host pre {
  margin: 0.6em 0;
  padding: 0.75rem;
  overflow-x: auto;
  background: var(--code-bg-deep);
  border: 1px solid var(--border);
  border-radius: var(--radius);
}
:host pre code {
  padding: 0;
  background: transparent;
}
:host table {
  width: 100%;
  border-collapse: collapse;
}
:host th,
:host td {
  padding: 0.3em 0.5em;
  border: 1px solid var(--border);
}
`;

app.directive('markdown-html', markdownHtmlDirective);

app.directive('notes-preview', {
  mounted(element, binding) {
    const root = element.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = NOTES_PREVIEW_STYLES;
    root.appendChild(style);
    element.notesPreviewContent = document.createElement('div');
    element.notesPreviewContent.className = 'notes-preview-content';
    root.appendChild(element.notesPreviewContent);
    element.notesPreviewUpdate = value => {
      element.notesPreviewContent.innerHTML = value || '';
    };
    element.notesPreviewUpdate(binding.value);
  },
  updated(element, binding) {
    if (!element.notesPreviewUpdate || binding.value === binding.oldValue) return;
    element.notesPreviewUpdate(binding.value);
  },
  unmounted(element) {
    element.notesPreviewUpdate = null;
    element.notesPreviewContent = null;
  }
});

const autosizePending = new Set();
let autosizeFrame = 0;

function collectScrollPositions(elements) {
  const containers = new Set();
  for (const element of elements) {
    let parent = element.parentElement;
    while (parent) {
      if (parent.scrollHeight > parent.clientHeight) containers.add(parent);
      parent = parent.parentElement;
    }
  }
  if (document.scrollingElement) containers.add(document.scrollingElement);
  return Array.from(containers, container => ({ container, top: container.scrollTop }));
}

function flushAutosize() {
  autosizeFrame = 0;
  const elements = [];
  for (const element of autosizePending) {
    if (element.isConnected && element.offsetParent) elements.push(element);
  }
  autosizePending.clear();
  if (elements.length === 0) return;
  const scrollPositions = collectScrollPositions(elements);
  for (const element of elements) element.style.height = 'auto';
  const metrics = elements.map(element => ({
    element,
    contentHeight: element.scrollHeight,
    limit: element.autosizeLimit || 0
  }));
  for (const { element, contentHeight, limit } of metrics) {
    element.style.height = `${limit ? Math.min(contentHeight, limit) : contentHeight}px`;
    element.style.overflowY = limit && contentHeight > limit ? 'auto' : 'hidden';
    element.autosizeValue = element.value;
  }
  for (const { container, top } of scrollPositions) container.scrollTop = top;
}

function scheduleAutosize(element) {
  autosizePending.add(element);
  if (autosizeFrame) return;
  autosizeFrame = requestAnimationFrame(flushAutosize);
}

app.directive('picker-scene', {
  mounted(element) {
    element.tavernSceneCleanup = createTavernScene(element);
  },
  unmounted(element) {
    element.tavernSceneCleanup?.();
    element.tavernSceneCleanup = null;
  }
});

app.directive('autosize', {
  mounted(element, binding) {
    element.classList.add('auto-grow');
    element.autosizeLimit = autosizeLimit(element, binding.value?.maxLines);
    const resize = () => scheduleAutosize(element);
    element.autosize = resize;
    element.addEventListener('input', resize);
    window.addEventListener('resize', resize);
    scheduleAutosize(element);
  },
  updated(element) {
    if (!element.autosize) return;
    if (element.value !== element.autosizeValue) element.autosize();
  },
  unmounted(element) {
    autosizePending.delete(element);
    element.removeEventListener('input', element.autosize);
    window.removeEventListener('resize', element.autosize);
  }
});

export function mountApp() {
  installCodeBlockActions();
  window.tavern = extensionApi;
  app.component('editable-picker', EditablePicker);
  app.component('slider-input', SliderInput);
  app.component('split-button', SplitButton);
  app.component('extension-anchor', ExtensionAnchor);
  app.component('reorderable-list', ReorderableList);
  app.component('quick-pin', QuickPin);
  app.component('request-parameter-field', RequestParameterField);
  app.component('request-parameter-control', RequestParameterControl);
  app.component('imagegen-profiles', ImagegenProfiles);
  app.component('imagegen-connections', ImagegenConnections);
  app.component('llm-routing-table', LlmRoutingTable);
  app.component('chat-message', ChatMessage);
  app.component('chat-message-list', ChatMessageList);
  app.component('inline-tool-body', InlineToolBody);
  app.component('message-images', MessageImages);
  app.component('greeting-media', GreetingMedia);
  app.component('reasoning-panel', ReasoningPanel);
  app.component('fade-image', FadeImage);
  app.component('settings-field', SettingsField);
  app.component('settings-toggle', SettingsToggle);
  app.component('settings-control', SettingsControl);
  app.component('settings-fields', SettingsFields);
  app.component('setting-help', SettingHelp);
  app.component('extension-settings-panel', ExtensionSettingsPanel);
  app.component('secret-field', SecretField);
  app.component('segmented-control', SegmentedControl);
  app.component('tab-button', TabButton);
  app.component('edit-tab', EditTab);
  app.component('icon-button', IconButton);
  app.component('empty-state', EmptyState);
  app.component('toggle-pill', TogglePill);
  app.component('prompt-progress', PromptProgress);
  app.component('tool-definition', ToolDefinition);
  app.component('action-input', ActionInput);
  app.component('shortcut-recorder', ShortcutRecorder);
  registerSpeakerTool();

  startExtensions(extensionApi)
    .catch(error => console.error('Failed to load extensions', error));
  const root = app.mount('#app');
  installAssetImageActions(root);
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') mountApp();
