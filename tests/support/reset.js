import {
  actionButtons,
  anchorItems,
  avatarProviders,
  authorNoteSources,
  characterEditTabs,
  chatBlockers,
  composerPlaceholders,
  contextBlocks,
  contextModes,
  contextPrompts,
  dropZones,
  enabledExtensionIds,
  extensionShortcuts,
  flushHandlers,
  continuationRunners,
  generationOptions,
  imageTabActions,
  imageTabAspectRatioProviders,
  lorebookSources,
  messageBodyRenderers,
  promptTransforms,
  reasoningBodyRenderers,
  rightSidebarTabs,
  settingsPanels,
  shortcutHandlers,
  sidebarTabs,
  swipeHandlers,
  toolBodyRenderers,
  uiTabs
} from '../../public/extension-core/registry.js';
import { registeredTools } from '../../public/extension-core/tools.js';
import { characterImportFormats, importHandlers } from '../../public/extension-core/imports.js';
import { clear as clearEvents } from '../../public/extension-core/events.js';
import { reset as resetActivity } from '../../public/extension-core/activity.js';
import { imagegenStatus } from '../../public/extension-core/imagegen-status.js';
import { resetImagegenProfileEditor } from '../../public/imagegen-profile-editor.js';
import { cancelReasoning } from '../../public/extension-core/reasoning.js';
import { bindApp } from '../../public/extension-core/services.js';
import { clearSettingsDrafts } from '../../public/settings-definition.js';
import { clearExtensionStateRegistry } from '../../public/message-state-keys.js';
import { resetExtensionDataCache } from '../../public/extension-core/storage.js';

const lists = [
  anchorItems,
  avatarProviders,
  actionButtons,
  authorNoteSources,
  lorebookSources,
  characterEditTabs,
  settingsPanels,
  messageBodyRenderers,
  toolBodyRenderers,
  reasoningBodyRenderers,
  promptTransforms,
  flushHandlers,
  swipeHandlers,
  uiTabs,
  extensionShortcuts,
  shortcutHandlers,
  sidebarTabs,
  rightSidebarTabs,
  generationOptions,
  chatBlockers,
  composerPlaceholders,
  contextBlocks,
  contextModes,
  contextPrompts,
  continuationRunners,
  dropZones,
  enabledExtensionIds,
  imageTabActions,
  imageTabAspectRatioProviders,
  registeredTools,
  importHandlers,
  characterImportFormats
];

export function resetExtensionState() {
  for (const list of lists) {
    if (typeof list.clear === 'function') list.clear();
    else list.splice(0, list.length);
  }
  clearEvents();
  resetActivity();
  cancelReasoning();
  bindApp(null);
  clearSettingsDrafts();
  resetExtensionDataCache();
  imagegenStatus.connections = [];
  imagegenStatus.profiles = [];
  imagegenStatus.loaded = false;
  imagegenStatus.loading = false;
  resetImagegenProfileEditor();
  clearExtensionStateRegistry();
}
