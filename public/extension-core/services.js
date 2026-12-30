let app = null;

export function bindApp(instance) {
  app = instance;
}

function requireApp() {
  if (!app) throw new Error('Extension API is not ready');
  return app;
}

export function getMessages() {
  return requireApp().extensionGetMessages();
}

export function previewMessage(index, message, options) {
  return requireApp().extensionPreviewMessage(index, message, options);
}

export function clearMessagePreview(index, id) {
  return requireApp().extensionClearMessagePreview(index, id);
}

export function getChat() {
  return requireApp().extensionGetChat();
}

export function getChatBlocker() {
  return requireApp().extensionChatBlocker();
}

export function getActiveTab() {
  return requireApp().activeTab;
}

export function setSidebarAnchor(panel) {
  requireApp().setSidebarAnchor(panel);
}

export function clearSidebarAnchor(id) {
  requireApp().clearSidebarAnchor(id);
}

export function getChatHeader() {
  return requireApp().extensionGetChatHeader();
}

export function getCharacterCard() {
  return requireApp().extensionGetCharacterCard();
}

export function pickCharacterChat(options = {}) {
  return requireApp().extensionPickCharacterChat(options);
}

export function createChat(options) {
  return requireApp().extensionCreateChat(options);
}

export function openChat(name) {
  return requireApp().extensionOpenChat(name);
}

export function replaceMessages(messages, options) {
  return requireApp().extensionReplaceMessages(messages, options);
}

export function updateMessage(index, message, options) {
  return requireApp().extensionUpdateMessage(index, message, options);
}

export function removeMessage(index, options) {
  return requireApp().extensionRemoveMessage(index, options);
}

export function selectSwipe(index, swipeIndex) {
  return requireApp().extensionSelectSwipe(index, swipeIndex);
}

export function deleteSwipe(index, swipeIndex) {
  return requireApp().extensionDeleteSwipe(index, swipeIndex);
}

export function continueMessage(index, options) {
  return requireApp().continueMessage(index, options);
}

export function attachMessageImage(index, image, options) {
  return requireApp().extensionAttachImage(index, image, options);
}

export function removeMessageImage(index, imageId, options) {
  return requireApp().extensionRemoveImage(index, imageId, options);
}

export function sendMessage(text) {
  return requireApp().extensionSendMessage(text);
}

export function setCharacterAvatar(characterId, blob) {
  return requireApp().extensionSetCharacterAvatar(characterId, blob);
}

export function stageCharacterAvatar(blob) {
  return requireApp().extensionStageCharacterAvatar(blob);
}

export function setCharacterLorebook(characterId, lorebook) {
  return requireApp().extensionSetCharacterLorebook(characterId, lorebook);
}

export function notify(message) {
  requireApp().extensionNotify(message);
}

export function showToast(toast) {
  requireApp().extensionShowToast(toast);
}

export function openTemporaryTab(tab) {
  return requireApp().extensionOpenTemporaryTab(tab);
}

export function openSettingsPanel(extensionId) {
  return requireApp().extensionOpenSettingsPanel(extensionId);
}

export function closeTemporaryTab() {
  requireApp().extensionCloseTemporaryTab();
}

export function focusTemporaryTab() {
  return requireApp().extensionFocusTemporaryTab();
}

export function openCharacterTab(tabId) {
  return requireApp().extensionOpenCharacterTab(tabId);
}

export function buildMessageContext(index, options) {
  return requireApp().extensionBuildMessageContext(index, options);
}

export function getLifecyclePrompt(key) {
  return requireApp().extensionGetLifecyclePrompt(key);
}

export function getActiveInstructTemplate() {
  return requireApp().extensionActiveInstructTemplate();
}

export function getPrefillSupport() {
  return requireApp().activeProviderPrefillSupport;
}

export function getActiveProviderIsText() {
  return requireApp().activeProviderIsText === true;
}

export function messageImageSrc(image) {
  return requireApp().extensionMessageImageSrc(image);
}

export function resolveMessageImageData(image) {
  return requireApp().extensionResolveMessageImage(image);
}

export function openImagePreview(src, alt) {
  requireApp().extensionOpenImagePreview(src, alt);
}

export function isToolEnabled(tool) {
  return requireApp().isToolEnabled(tool);
}

export function toolsSupport() {
  return requireApp().extensionToolsSupport();
}

export function renderMarkdown(text) {
  return requireApp().renderMarkdown(String(text ?? ''));
}

export function scrollToBottom() {
  requireApp().scrollMessagesToBottom();
}

export function scrollToMessage(index) {
  requireApp().scrollMessageIntoView(index);
}

export function anchorMessage(index) {
  requireApp().anchorMessage(index);
}

export function getComposerDraft() {
  return requireApp().extensionGetComposerDraft();
}

export function setComposerDraft(text) {
  requireApp().extensionSetComposerDraft(String(text ?? ''));
}

export function getUiSettings() {
  return { ...requireApp().uiSettings };
}

export function getRequestTypeModel(llmRequestType) {
  return requireApp().requestTypeModel(llmRequestType);
}


