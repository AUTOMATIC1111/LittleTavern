import {
  actionButtons,
  anchorItems,
  characterEditTabs,
  contextPrompts,
  continuationRunners,
  generationOptions,
  imageTabActions,
  messageBodyRenderers,
  promptTransforms,
  reasoningBodyRenderers,
  settingsPanels,
  sidebarTabs,
  swipeExtraKeys,
  toolBodyRenderers,
  uiTabs
} from '../../public/extension-core/registry.js';
import { registeredTools } from '../../public/extension-core/tools.js';
import { importHandlers } from '../../public/extension-core/imports.js';
import { clear as clearEvents } from '../../public/extension-core/events.js';
import { reset as resetActivity } from '../../public/extension-core/activity.js';
import { imagegenStatus } from '../../public/extension-core/imagegen-status.js';
import { bindApp } from '../../public/extension-core/services.js';

const lists = [
  anchorItems,
  actionButtons,
  characterEditTabs,
  settingsPanels,
  messageBodyRenderers,
  toolBodyRenderers,
  reasoningBodyRenderers,
  promptTransforms,
  swipeExtraKeys,
  uiTabs,
  sidebarTabs,
  generationOptions,
  contextPrompts,
  continuationRunners,
  imageTabActions,
  registeredTools,
  importHandlers
];

export function resetExtensionState() {
  for (const list of lists) {
    if (typeof list.clear === 'function') list.clear();
    else list.splice(0, list.length);
  }
  clearEvents();
  resetActivity();
  bindApp(null);
  imagegenStatus.connections = [];
  imagegenStatus.profiles = [];
  imagegenStatus.loaded = false;
  imagegenStatus.loading = false;
}
