import { markRaw } from 'vue';
import { api as httpApi } from '../http.js';
import { normalizeAvatarCrop } from '../avatar-crop.js';
import { collectMessageImages, withGreetingSwipes, withGroupGreetingSwipes } from '../chat-messages.js';
import { emit as emitExtensionEvent } from '../extension-core/events.js';
import { createCanonicalGreetingMessage, greetingEntriesFromCard } from '../greetings.js';
import { withMaterializedInlineMacros } from '../inline-materialize.js';
import { currentLogprobStoragePolicy, trimLogprobMemory } from '../logprob-storage.js';
import { takePrefetchedCard, takePrefetchedChat } from '../chat-prefetch.js';

function chatCharacterSnapshot(character, name = character?.name) {
  return {
    characterId: character?.id || '',
    characterName: name || '',
    characterAvatarUrl: character?.avatarUrl || null,
    characterAvatarCrop: normalizeAvatarCrop(character?.avatarCrop),
    characterPersonaOverride: character?.personaOverride || ''
  };
}

function rememberChatCharacter(app) {
  const chat = app.selectedChat;
  const character = app.selectedCharacter;
  if (!chat || !character || chat.characterId !== character.id) return;
  Object.assign(chat, chatCharacterSnapshot(character));
}

export async function performSelectCharacter(app, character, openFirst = false, options = {}) {
  app.saveChatDraft();
  app.rememberLogprobTokens();
  rememberChatCharacter(app);
  app.characterAssets = new Map();
  if (character.deleted) {
    app.clearSelection();
    app.error = '';
    app.selectedCharacter = character;
    app.activeTab = 'character';
    if (app.isSmallScreen()) app.characterPanelOpen = false;
    await app.loadCharacterEditor();
    return;
  }
  app.closeTemporaryTab();
  app.closeChatArchive();
  app.chatSearch = '';
  app.error = '';
  const preferredChatName = typeof options.chatName === 'string' ? options.chatName : '';
  const preferredChatRef = options.chatRef?.characterId && options.chatRef?.chatName ? options.chatRef : null;
  const keepEmpty = options.keepEmpty === true;
  const hadChat = Boolean(app.selectedChat);
  const keepChatVisible = app.activeTab === 'chat' && hadChat;
  const shouldLoadEditor = app.activeTab === 'character' && app.characterEditId !== character.id;
  app.selectedCharacter = character;
  if (keepChatVisible) {
    app.chatLoading = true;
  } else {
    app.resetChatState();
  }
  app.characterCard = null;
  if (app.characterEditId !== character.id) {
    app.characterLorebook = null;
    app.characterLorebookOriginal = null;
  }
  if (shouldLoadEditor) app.characterEditLoading = true;
  app.characterEditError = '';
  if (app.characterEditId !== character.id) {
    app.characterAvatarCrop = normalizeAvatarCrop(character.avatarCrop);
    app.characterAvatarCropOriginal = app.characterAvatarCrop;
    app.avatarDrag = null;
    app.avatarPinch = null;
  }
  app.clearPendingAvatarUpload();
  app.avatarRemovePending = false;
  app.avatarError = '';
  app.resetGenerationState();
  if (hadChat) emitExtensionEvent('chatClosed', {});
  if (app.isSmallScreen()) {
    app.characterPanelOpen = false;
    app.personaPanelOpen = false;
    app.toastPanelOpen = false;
    app.rightExtensionPanelId = '';
    app.chatPanelOpen = true;
  }
  try {
    const assetsPromise = app.loadCharacterAssets(character.id);
    await app.loadChats(character);
    const assets = await assetsPromise;
    if (app.selectedCharacter?.id === character.id) app.characterAssets = assets;
    let opened = false;
    if (preferredChatRef) {
      const preferred = app.chats.find(chat => !chat.error
        && chat.groupRef?.characterId === preferredChatRef.characterId
        && chat.groupRef?.chatName === preferredChatRef.chatName);
      if (preferred) {
        await performOpenChat(app, preferred);
        opened = Boolean(app.selectedChat && app.selectedChat.name === preferred.name);
      }
    }
    if (!opened && preferredChatName) {
      const preferred = app.chats.find(chat => chat.name === preferredChatName && !chat.error)
        || app.chats.find(chat => chat.groupRef?.chatName === preferredChatName && !chat.error);
      if (preferred) {
        await performOpenChat(app, preferred);
        opened = Boolean(app.selectedChat && app.selectedChat.name === preferred.name);
      }
    }
    if (!opened && openFirst && app.uiSettings.autoLoadLastChat) {
      const latest = app.chats.find(chat => !chat.error);
      if (latest) {
        await performOpenChat(app, latest);
        opened = Boolean(app.selectedChat && app.selectedChat.name === latest.name);
      }
    }
    if (!opened) {
      if (keepEmpty) {
        app.resetChatState(false);
        app.draftMessage = '';
      } else {
        await performStartNewChat(app);
        if (app.selectedCharacter?.id === character.id
          && app.selectedChat?.characterId !== character.id) {
          app.resetChatState(false);
          app.draftMessage = '';
        }
      }
    }
  } catch (error) {
    app.showError(error.message);
    app.resetChatState();
  } finally {
    if (keepChatVisible) app.chatLoading = false;
  }
  if (app.activeTab === 'character') await app.loadCharacterEditor();
}

export async function performStartNewChat(app) {
  if (!app.selectedCharacter) return;
  app.saveChatDraft();
  app.rememberLogprobTokens();
  app.dropDraftImages();
  app.closeTemporaryTab();
  app.error = '';
  app.chatLoading = true;
  const openSeq = ++app.chatOpenSeq;
  const reveal = !app.selectedChat;
  if (reveal) app.chatRevealPending = true;
  try {
    const card = await app.ensureCharacterCard();
    if (openSeq !== app.chatOpenSeq) return;
    app.clearGroupState();
    app.toolResultExpanded = {};
    app.closeSpeakerPortrait();
    const available = greetingEntriesFromCard(card);
    app.draftSpeaker = null;
    app.selectedChat = {
      ...chatCharacterSnapshot(app.selectedCharacter, card.name),
      name: 'New chat',
      draft: true
    };
    app.draftMessage = '';
    app.chatHeader = { chat_metadata: { macro_seed: app.newMacroSeed() } };
    app.chatRevision = null;
    app.chatWarnings = [];
    app.savedMessages = null;
    app.messages = available.length > 0
      ? [createCanonicalGreetingMessage(card.name, available, { id: app.selectedCharacter.id, name: card.name }, { inlineTools: app.inlineTools })]
      : [];
    app.persistedImages = new Map();
    app.serverImages = new Set();
    if (collectMessageImages(app.messages).size > 0) app.ensureVisionSupport();
    app.remoteImageMetadata = {};
    app.resetGenerationState();
    emitExtensionEvent('chatOpened', {
      chat: app.chatInfo(),
      messages: app.messages.slice()
    });
    app.finishChatLoad(openSeq);
    app.$nextTick(() => app.$refs.composerInput?.focus());
  } catch (error) {
    if (openSeq === app.chatOpenSeq) app.chatRevealPending = false;
    app.showError(error.message);
  } finally {
    app.chatLoading = false;
  }
}

export async function performOpenChat(app, chat) {
  app.lastErrorMessage = '';
  if (chat.error) {
    app.lastErrorMessage = chat.error;
    app.showError(chat.error);
    return false;
  }
  if (!app.selectedCharacter) return false;
  const listed = app.chats.find(item => item.name === chat.name && !item.error);
  const row = chat.groupRef ? chat : (listed || chat);
  const target = app.chatRequestTarget(row);
  app.saveChatDraft();
  app.rememberLogprobTokens();
  app.dropDraftImages();
  app.closeTemporaryTab();
  app.chatLoading = true;
  app.error = '';
  const openSeq = ++app.chatOpenSeq;
  const reveal = !app.selectedChat;
  if (reveal) app.chatRevealPending = true;
  const cardCharacterId = app.selectedCharacter.id;
  const prefetchedCard = row.groupRef ? null : takePrefetchedCard(cardCharacterId);
  const cardPromise = row.groupRef
    ? null
    : prefetchedCard
      ? prefetchedCard.catch(() => null)
      : httpApi.character(cardCharacterId).then(data => data?.character || null).catch(() => null);
  const searchIndex = app.chatSearchMatchIndex(row);
  try {
    const prefetched = takePrefetchedChat(target.characterId, target.chatName);
    const data = prefetched
      ? await prefetched.catch(() => httpApi.chat(target.characterId, target.chatName))
      : await httpApi.chat(target.characterId, target.chatName);
    if (openSeq !== app.chatOpenSeq) return false;
    const groupSource = row.groupRef
      ? {
        characterId: row.groupRef.characterId,
        chatName: row.groupRef.chatName,
        characterName: row.groupRef.characterName
      }
      : null;
    app.selectedChat = {
      ...chatCharacterSnapshot(app.selectedCharacter),
      name: row.name,
      ...(groupSource ? { groupSource } : {})
    };
    app.restoreChatDraft();
    app.chatHeader = data.header;
    app.chatRevision = data.revision;
    const loadedMessages = Array.isArray(data.messages) ? data.messages : [];
    app.savedMessages = markRaw(loadedMessages.slice());
    const cachedMessages = app.cachedLogprobMessages(loadedMessages.slice(), target, data.revision);
    app.messages = trimLogprobMemory(cachedMessages, currentLogprobStoragePolicy());
    app.toolResultExpanded = {};
    app.draftSpeaker = null;
    await app.loadGroupChats(data.header);
    app.remoteImageMetadata = data.imageMetadata || {};
    app.chatWarnings = data.warnings || [];
    app.resetGenerationState();
    try {
      if (app.isGroupChat) {
        const migrated = withGroupGreetingSwipes(app.messages, app.groupGreetingSources(), { inlineTools: app.inlineTools });
        if (migrated) app.messages = migrated;
      } else if (cardPromise) {
        const card = await cardPromise;
        if (card && card.id === cardCharacterId) {
          app.characterCard = card;
          const migrated = withGreetingSwipes(app.messages, card, { inlineTools: app.inlineTools });
          if (migrated) app.messages = migrated;
        }
      }
    } catch {}
    app.persistedImages = collectMessageImages(app.messages);
    app.serverImages = new Set(app.persistedImages.keys());
    if (app.persistedImages.size > 0) app.ensureVisionSupport();
    const materialized = withMaterializedInlineMacros(app.messages, app.inlineTools);
    if (materialized) app.messages = materialized;
    emitExtensionEvent('chatOpened', {
      chat: app.chatInfo(),
      messages: app.messages.slice()
    });
    if (app.isSmallScreen()) app.chatPanelOpen = false;
    app.rememberLastChat();
    app.finishChatLoad(openSeq, searchIndex);
    app.$nextTick(() => app.$refs.composerInput?.focus());
    return true;
  } catch (error) {
    if (openSeq === app.chatOpenSeq) app.chatRevealPending = false;
    app.lastErrorMessage = error.message;
    app.showError(error.message);
    return false;
  } finally {
    app.chatLoading = false;
  }
}

export async function performOpenArchivedChat(app, chat) {
  if (!app.selectedCharacter) return false;
  if (chat.error) {
    app.lastErrorMessage = chat.error;
    app.showError(chat.error);
    return false;
  }
  const searchIndex = app.chatSearchMatchIndex(chat, true);
  if (!app.selectedChat?.archived) {
    app.saveChatDraft();
    app.rememberLogprobTokens();
  }
  app.dropDraftImages();
  app.closeTemporaryTab();
  app.chatLoading = true;
  app.error = '';
  app.lastErrorMessage = '';
  const openSeq = ++app.chatOpenSeq;
  const reveal = !app.selectedChat;
  if (reveal) app.chatRevealPending = true;
  try {
    const data = await httpApi.archivedChat(app.selectedCharacter.id, chat.name);
    if (openSeq !== app.chatOpenSeq) return false;
    app.selectedChat = {
      ...chatCharacterSnapshot(app.selectedCharacter),
      name: chat.name,
      archived: true
    };
    app.chatHeader = data.header;
    app.chatRevision = null;
    const loadedMessages = Array.isArray(data.messages) ? data.messages : [];
    app.savedMessages = markRaw(loadedMessages.slice());
    app.messages = trimLogprobMemory(loadedMessages.slice(), currentLogprobStoragePolicy());
    app.toolResultExpanded = {};
    app.draftSpeaker = null;
    app.draftMessage = '';
    app.groupAddMode = false;
    app.remoteImageMetadata = data.imageMetadata || {};
    app.chatWarnings = data.warnings || [];
    app.resetGenerationState();
    await app.loadGroupChats(data.header);
    const materialized = withMaterializedInlineMacros(app.messages, app.inlineTools);
    if (materialized) app.messages = materialized;
    app.persistedImages = collectMessageImages(app.messages);
    app.serverImages = new Set(app.persistedImages.keys());
    if (app.persistedImages.size > 0) app.ensureVisionSupport();
    if (app.isSmallScreen()) app.chatPanelOpen = false;
    app.finishChatLoad(openSeq, searchIndex);
    return true;
  } catch (error) {
    if (openSeq === app.chatOpenSeq) app.chatRevealPending = false;
    app.lastErrorMessage = error.message;
    app.showError(error.message);
    return false;
  } finally {
    app.chatLoading = false;
  }
}
