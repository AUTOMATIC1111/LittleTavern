import { markRaw } from 'vue';
import { api as httpApi } from '../http.js';
import { buildPromptWithSegments } from '../prompt.js';
import { cloneMessages, collectMessageImages, isPlainObjectValue, messageChangeOps, withGreetingSwipes, withGroupGreetingSwipes, withSwipeIndex } from '../chat-messages.js';
import { createGreetingMessage, normalizeGreetings } from '../greetings.js';
import {
  currentSpeaker as lastSpeakerFromChain,
  groupFromHeader,
  normalizeSpeakerName,
  resolveSpeaker,
  sameSpeaker,
  setSpeakerParticipants,
  speakerChain,
  speakerToolSchema
} from '../group-chat.js';
import { downloadUrl } from '../download.js';
import { emit as emitExtensionEvent } from '../extension-core/events.js';
import { extensionsReady } from '../extension-core/loader.js';
import { swipeExtraKeys, promptTransforms, contextPrompts, contextBlocks, enabledExtensionIds, collectAuthorNoteNotes, collectLorebookSources } from '../extension-core/registry.js';
import { byDeclaredOrder } from '../primitives.js';
import { blockRequires, isExtensionBlockKind } from '../context.js';
import { parseInlineToolCalls, syncInlineToolParts, visibleInlineToolText } from '../inline-tools.js';
import { registeredTools } from '../extension-core/tools.js';
import { emptyCharacterForm } from '../forms.js';
import { chatNameFromFile, parseChatJsonl } from '../chat-file.js';
import { clearLastChat, readChatDraft, renameChatDraft, writeChatDraft } from '../session-prefs.js';
import { takePrefetchedCard, takePrefetchedChat, takePrefetchedChats } from '../chat-prefetch.js';
import { assertChatOpen } from './guards.js';
import { scrollIntent, SCROLL_TO_BOTTOM_DISTANCE } from '../scroll-intent.js';
import { MarkdownStreamParser } from '../parser.js';

let messagesContentObserver = null;
let messagesObservedContent = null;
let messagesContentFrame = 0;
let streamingRenderCache = { parts: null, images: null, html: null, imageMetadata: null, entries: [] };
let chatFontsPromise = null;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function nextContentFrame(callback) {
  return typeof requestAnimationFrame === 'function'
    ? requestAnimationFrame(callback)
    : setTimeout(callback, 0);
}

function cancelContentFrame(handle) {
  if (!handle) return;
  if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(handle);
  else clearTimeout(handle);
}

function ensureChatFonts() {
  if (!chatFontsPromise) {
    chatFontsPromise = (async () => {
      if (!document.fonts) return;
      try {
        await document.fonts.load('16px "Noto Sans"');
        await document.fonts.load('italic 16px "Noto Sans"');
        await document.fonts.ready;
      } catch {}
    })();
  }
  return chatFontsPromise;
}

export function warmChatFonts() {
  return ensureChatFonts();
}

function streamRenderSettings(app) {
  return {
    images: app.uiSettings?.allowImages !== false,
    html: app.uiSettings?.renderChatHtml !== false,
    imageMetadata: app.remoteImageMetadata
  };
}

function createStreamingParser(app) {
  return new MarkdownStreamParser(streamRenderSettings(app));
}

function withSyncedInlineParts(message) {
  const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : null;
  if (!parts) return message;
  const synced = syncInlineToolParts(parts, registeredTools);
  if (JSON.stringify(synced) === JSON.stringify(parts)) return message;
  return { ...message, extra: { ...message.extra, parts: synced } };
}

function applyPromptTransforms(messages, context) {
  let result = messages;
  const transforms = [...promptTransforms].sort(byDeclaredOrder);
  for (const transform of transforms) {
    try {
      const next = transform.apply(result, context);
      if (Array.isArray(next)) result = next;
    } catch (error) {
      console.error(`Prompt transform ${transform.id} failed`, error);
    }
  }
  return result;
}

export const chatMethods = {
  disconnectMessagesObserver() {
    messagesContentObserver?.disconnect();
    messagesContentObserver = null;
    messagesObservedContent = null;
    cancelContentFrame(messagesContentFrame);
    messagesContentFrame = 0;
  },
  ensureMessagesObserver() {
    this.ensureScrollIntent();
    const content = this.$refs.messagesContentEl;
    if (!content || typeof ResizeObserver !== 'function') return;
    if (messagesContentObserver && messagesObservedContent === content) return;
    this.disconnectMessagesObserver();
    messagesContentObserver = new ResizeObserver(() => {
      if (messagesContentFrame) return;
      messagesContentFrame = nextContentFrame(() => {
        messagesContentFrame = 0;
        const element = this.$refs.messagesEl;
        if (!element) return;
        if (!this.followChatEnd) {
          this.updateChatScrollDistance(element);
          return;
        }
        this.pinMessagesToBottom(element);
      });
    });
    messagesObservedContent = content;
    messagesContentObserver.observe(content);
  },
  ensureScrollIntent() {
    const element = this.$refs.messagesEl;
    if (!element) return null;
    scrollIntent.setUpIntentHandler(() => {
      const scroller = this.$refs.messagesEl;
      if (!scroller) return;
      if (scroller.scrollHeight - scroller.clientHeight <= 1) return;
      if (scroller.scrollTop <= 0) return;
      this.followChatEnd = false;
    });
    scrollIntent.attach(element);
    return scrollIntent;
  },
  pinMessagesToBottom(element) {
    if (!element) return;
    if (element.scrollHeight - element.scrollTop - element.clientHeight <= 1) {
      this.chatScrollDistance = 0;
      return;
    }
    element.scrollTop = element.scrollHeight;
    this.chatScrollDistance = 0;
    scrollIntent.noteProgrammatic(element.scrollTop);
  },
  updateChatScrollDistance(element = this.$refs.messagesEl) {
    if (!element) {
      this.chatScrollDistance = 0;
      return;
    }
    this.chatScrollDistance = Math.max(0, element.scrollHeight - element.scrollTop - element.clientHeight);
  },
  scrollToBottomFromButton() {
    this.followChatEnd = true;
    this.chatScrollDistance = 0;
    this.scrollMessagesToBottom(true);
  },
  resetChatState(clearList = true) {
    this.dropDraftImages();
    this.disconnectMessagesObserver();
    scrollIntent.detach();
    scrollIntent.setUpIntentHandler(null);
    this.chatOpenSeq += 1;
    this.chatRevealPending = false;
    this.chatScrollDistance = 0;
    this.selectedChat = null;
    this.chatHeader = null;
    this.chatRevision = null;
    this.chatWarnings = [];
    this.messages = [];
    this.savedMessages = null;
    this.toolResultExpanded = {};
    this.groupAddMode = false;
    this.groupAdding = false;
    this.groupCards = {};
    this.draftSpeaker = null;
    this.closeSpeakerPortrait();
    setSpeakerParticipants([]);
    if (clearList) this.chats = [];
  },
  clearGroupState() {
    this.groupAddMode = false;
    this.groupAdding = false;
    this.groupCards = {};
    setSpeakerParticipants([]);
  },
  loadGroupState(header) {
    const group = groupFromHeader(header);
    this.groupAddMode = false;
    if (!group) {
      this.groupCards = {};
      setSpeakerParticipants([]);
      return [];
    }
    setSpeakerParticipants(group.characters);
    this.groupCards = {};
    return group.characters;
  },
  async ensureGroupCards() {
    if (!this.isGroupChat) return [];
    const participants = this.groupParticipants;
    const missing = participants.filter(participant => !this.groupCards?.[participant.id]);
    if (missing.length === 0) {
      setSpeakerParticipants(participants);
      return participants.map(participant => this.groupCards[participant.id]);
    }
    const header = this.chatHeader;
    const characterId = this.selectedCharacter?.id;
    const results = await Promise.all(missing.map(async participant => {
      try {
        if (this.selectedCharacter && participant.id === this.selectedCharacter.id) {
          return [participant.id, await this.ensureCharacterCard()];
        }
        const data = await httpApi.character(participant.id);
        return [participant.id, data.character];
      } catch (error) {
        if (error?.status === 404) {
          return [participant.id, {
            id: participant.id,
            name: participant.name,
            description: '',
            hasAvatar: false,
            avatarUrl: null,
            missing: true
          }];
        }
        return [participant.id, null];
      }
    }));
    if (this.chatHeader !== header || this.selectedCharacter?.id !== characterId) return [];
    const cards = { ...(this.groupCards || {}) };
    for (const [id, card] of results) {
      if (card) cards[id] = card;
    }
    this.groupCards = cards;
    setSpeakerParticipants(this.groupParticipants);
    return this.groupParticipants.map(participant => cards[participant.id] || {
      id: participant.id,
      name: participant.name,
      description: '',
      hasAvatar: false,
      avatarUrl: null
    });
  },
  async loadGroupChats(header) {
    this.loadGroupState(header);
    await this.ensureGroupCards();
  },
  isGroupParticipant(characterId) {
    return this.groupParticipants.some(participant => participant.id === characterId);
  },
  syncGroupCharacterCard(card) {
    const id = card?.id;
    if (!id || !this.groupCards?.[id] || this.groupCards[id] === card) return;
    this.groupCards = { ...this.groupCards, [id]: card };
    setSpeakerParticipants(this.groupParticipants);
  },
  canAddToGroup(character) {
    if (!this.groupAddMode || !this.selectedChat || this.isArchivedChat || this.isGenerating || this.extensionBusy || this.chatLoading) return false;
    if (!character || character.deleted || !character.hasCard) return false;
    return !this.isGroupParticipant(character.id);
  },
  toggleGroupAddMode() {
    if (!this.selectedChat || this.isArchivedChat || this.extensionBusy || this.isGenerating) return;
    this.groupAddMode = !this.groupAddMode;
    if (this.groupAddMode) {
      if (!this.characterPanelOpen) this.characterPanelOpen = true;
      this.personaPanelOpen = false;
      this.toastPanelOpen = false;
    }
  },
  handleCharacterCardClick(character) {
    if (this.referencePickMode) {
      this.chooseReferenceCharacter(character);
      return;
    }
    if (this.groupAddMode) return;
    return this.selectCharacter(character, true);
  },
  groupGreetingSources() {
    return this.groupParticipants.map(participant => {
      const card = this.groupCards?.[participant.id]
        || (participant.id === this.selectedCharacter?.id ? this.characterCard : null);
      return {
        speaker: { id: participant.id, name: card?.name || participant.name },
        greetings: normalizeGreetings(card?.first_mes, card?.alternate_greetings)
      };
    });
  },
  async mergeGroupGreetings() {
    if (!this.isGroupChat || this.messages.length > 1) return false;
    let changed = false;
    if (this.messages.length === 0) {
      const source = this.groupGreetingSources().find(item => item.greetings.length > 0);
      if (!source) return false;
      this.messages = [createGreetingMessage(source.speaker.name, source.greetings, source.speaker)];
      changed = true;
    }
    const message = this.messages[0];
    if (!message || message.is_user || message.is_system || message.gen_started) return changed;
    if (Array.isArray(message.extra?.parts) && message.extra.parts.length > 0) return changed;
    const merged = withGroupGreetingSwipes(this.messages, this.groupGreetingSources());
    if (!merged) return changed;
    this.messages = merged;
    return true;
  },
  async addGroupCharacter(character) {
    if (!this.canAddToGroup(character) || this.groupAdding) return;
    this.groupAdding = true;
    this.error = '';
    try {
      this.saveChatDraft();
      if (this.selectedChat.draft) {
        await this.persistChat();
        if (this.selectedChat.draft) throw new Error('The chat could not be saved');
      }
      const target = this.chatRequestTarget();
      const data = await httpApi.addGroupCharacter(
        target.characterId,
        target.chatName,
        character.id,
        this.chatRevision
      );
      this.chatHeader = data.header || this.chatHeader;
      this.chatRevision = data.revision || this.chatRevision;
      await this.loadChats(this.selectedCharacter);
      await this.loadGroupChats(this.chatHeader);
      if (await this.mergeGroupGreetings()) await this.persistChat();
      this.refreshChatSummary();
      this.scrollMessagesToBottom();
    } catch (error) {
      this.showError(error.message, 'Group chat update failed');
    } finally {
      this.groupAdding = false;
    }
  },
  async removeGroupCharacter(participant) {
    if (!this.selectedChat || this.selectedChat.draft || this.isArchivedChat || this.groupAdding) return;
    if (this.isGenerating || this.extensionBusy || this.chatLoading) return;
    const id = typeof participant === 'string' ? participant : participant?.id;
    if (!id) return;
    const self = id === this.selectedCharacter?.id;
    if (self && id === this.groupOwnerId) return;
    const name = typeof participant === 'object' && participant?.name ? participant.name : id;
    if (!window.confirm(`Remove ${name} from this group chat?`)) return;
    this.groupAdding = true;
    this.error = '';
    try {
      const target = this.chatRequestTarget();
      const data = await httpApi.removeGroupCharacter(target.characterId, target.chatName, id, this.chatRevision);
      if (self) {
        const source = this.selectedChat?.groupSource;
        const owner = source?.characterId ? await this.characterById(source.characterId) : null;
        this.groupAddMode = false;
        if (!owner || !source?.chatName) {
          this.resetChatState(false);
          this.showError('The group chat owner was not found.');
          return;
        }
        await this.selectCharacter(owner, false, { chatName: source.chatName, keepEmpty: true });
        return;
      }
      this.chatHeader = data.header || this.chatHeader;
      this.chatRevision = data.revision || this.chatRevision;
      this.closeSpeakerPortrait(id);
      await this.loadChats(this.selectedCharacter);
      await this.loadGroupChats(this.chatHeader);
      this.$nextTick(() => this.scrollMessagesToBottom());
    } catch (error) {
      this.showError(error.message, 'Group chat update failed');
    } finally {
      this.groupAdding = false;
    }
  },
  speakerInfo(speaker) {
    if (!speaker) return null;
    if (speaker.user === true) {
      const persona = this.activePersona;
      return {
        id: persona?.id || String(speaker.id ?? ''),
        name: persona?.name || speaker.name || this.activeUserName,
        hasAvatar: Boolean(persona?.hasAvatar),
        avatarUrl: persona?.avatarUrl || null,
        avatarCrop: persona?.avatarCrop || null,
        user: true
      };
    }
    const participant = this.groupParticipants.find(item => (
      speaker.id ? item.id === speaker.id : normalizeSpeakerName(item.name) === normalizeSpeakerName(speaker.name)
    ));
    const id = participant?.id || speaker.id || '';
    const card = this.groupCards?.[id]
      || (id === this.selectedCharacter?.id ? this.characterCard : null)
      || (participant?.id === this.selectedCharacter?.id ? this.selectedCharacter : null);
    return {
      id,
      name: card?.name || participant?.name || speaker.name || id || 'Character',
      hasAvatar: Boolean(card?.hasAvatar),
      avatarUrl: card?.avatarUrl || null,
      avatarCrop: card?.avatarCrop || null
    };
  },
  resolveMessageSpeaker(value) {
    return resolveSpeaker(value, this.groupParticipants);
  },
  skippedFromSpeakerFlow(message) {
    return message?.extra?.ghosted === true;
  },
  speakerForGeneration(swipeIndex = null, continuation = false) {
    const participants = this.groupParticipants;
    const fallback = participants[0] || null;
    if (!this.isGroupChat) return fallback;
    const end = Number.isInteger(swipeIndex) ? swipeIndex : this.messages.length;
    const slice = continuation ? this.messages : this.messages.slice(0, end);
    return lastSpeakerFromChain(speakerChain(slice, {
      participants,
      initialSpeaker: fallback,
      userSpeaker: this.userSpeaker,
      skip: message => this.skippedFromSpeakerFlow(message)
    }), fallback);
  },
  resetStreamingRenderCache() {
    streamingRenderCache = { parts: null, images: null, html: null, imageMetadata: null, entries: [] };
  },
  resetGenerationState() {
    this.openReasoning = [];
    this.resetStreamState();
    this.chatConflict = null;
    this.chatRequestError = null;
    this.draftStartedAt = null;
    this.generationStartedAt = null;
  },
  scheduleChatSearch(delay = 250) {
    clearTimeout(this.chatSearchTimer);
    this.chatSearchTimer = null;
    if (this.uiSettings.chatSearchMode !== 'full' || !this.selectedCharacter || !this.chatSearch.trim()) {
      this.chatSearchSeq += 1;
      this.chatSearchResults = [];
      this.chatSearchResultQuery = '';
      this.chatSearchResultArchived = false;
      this.chatSearchLoading = false;
      return;
    }
    this.chatSearchTimer = setTimeout(() => {
      this.chatSearchTimer = null;
      this.loadChatSearch().catch(error => this.showError(error.message));
    }, delay);
  },
  async loadChatSearch() {
    const character = this.selectedCharacter;
    const query = this.chatSearch.trim();
    if (this.uiSettings.chatSearchMode !== 'full' || !character || !query) return;
    const archived = this.chatsArchiveOpen;
    const seq = ++this.chatSearchSeq;
    this.chatSearchLoading = true;
    try {
      const data = archived
        ? await httpApi.searchArchivedChats(character.id, query)
        : await httpApi.searchChats(character.id, query);
      if (seq !== this.chatSearchSeq) return;
      this.chatSearchResults = Array.isArray(data?.matches) ? data.matches : [];
      this.chatSearchResultQuery = query;
      this.chatSearchResultArchived = archived;
    } catch (error) {
      if (seq !== this.chatSearchSeq) return;
      this.chatSearchResults = [];
      this.chatSearchResultQuery = query;
      this.chatSearchResultArchived = archived;
      throw error;
    } finally {
      if (seq === this.chatSearchSeq) this.chatSearchLoading = false;
    }
  },
  refreshChatSearch() {
    if (this.chatSearch.trim()) this.scheduleChatSearch();
  },
  filterChatList(list, archived) {
    const query = this.chatSearch.trim();
    if (this.uiSettings.chatSearchMode !== 'full' || !query) return list;
    if (this.chatSearchResultArchived !== archived) return list;
    if (!this.chatSearchResultQuery) return list;
    const names = new Set(this.chatSearchResults.map(item => item.name));
    return list.filter(chat => names.has(chat.name));
  },
  chatSearchEntry(chat, archived = false) {
    if (this.uiSettings.chatSearchMode !== 'full' || !this.chatSearch.trim() || !chat) return null;
    if (this.chatSearchResultArchived !== archived) return null;
    return this.chatSearchResults.find(item => item.name === chat.name) || null;
  },
  chatSearchSnippet(chat, archived = false) {
    return this.chatSearchEntry(chat, archived)?.snippet || '';
  },
  chatSearchMatchCount(chat, archived = false) {
    return Number(this.chatSearchEntry(chat, archived)?.matches) || 0;
  },
  chatSearchMatchIndex(chat, archived = false) {
    const index = this.chatSearchEntry(chat, archived)?.firstIndex;
    return Number.isInteger(index) ? index : null;
  },
  chatSearchPreviewParts(chat, archived = false) {
    const text = this.chatSearchSnippet(chat, archived) || this.chatPreview(chat) || 'No messages yet';
    const terms = this.chatSearch.trim().split(/\s+/).filter(Boolean);
    if (!terms.length) return [{ text, match: false }];
    const ordered = [...terms].sort((left, right) => right.length - left.length);
    const pattern = new RegExp(`(${ordered.map(escapeRegExp).join('|')})`, 'gi');
    return text
      .split(pattern)
      .filter(part => part !== '')
      .map(part => ({
        text: part,
        match: terms.some(term => term.toLowerCase() === part.toLowerCase())
      }));
  },
  chatSearchWordRect(element) {
    const terms = this.chatSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length || !element) return null;
    const bodies = element.querySelectorAll('.message-body');
    const roots = bodies.length ? [...bodies] : [element];
    for (const root of roots) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const lower = (node.textContent || '').toLowerCase();
        let bestIndex = -1;
        let bestLength = 0;
        for (const term of terms) {
          const at = lower.indexOf(term);
          if (at === -1) continue;
          if (bestIndex === -1 || at < bestIndex || (at === bestIndex && term.length > bestLength)) {
            bestIndex = at;
            bestLength = term.length;
          }
        }
        if (bestIndex === -1) continue;
        const range = document.createRange();
        range.setStart(node, bestIndex);
        range.setEnd(node, bestIndex + bestLength);
        const rect = range.getClientRects()[0];
        if (rect && rect.width > 0 && rect.height > 0) return rect;
      }
    }
    return null;
  },
  flashChatSearchMatch(index) {
    if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) return;
    const seq = this.chatOpenSeq;
    this.$nextTick(() => this.alignChatSearchFrame(index, seq, 2));
  },
  alignChatSearchFrame(index, seq, attempts) {
    if (seq !== this.chatOpenSeq) return;
    const element = this.$el?.querySelector(`[data-message-index="${index}"]`);
    if (!element) return;
    const wordRect = this.chatSearchWordRect(element);
    const scroller = this.$refs.messagesEl;
    if (wordRect && scroller && attempts > 0) {
      const view = scroller.getBoundingClientRect();
      const margin = Math.min(48, view.height / 4);
      const outside = wordRect.top < view.top + margin || wordRect.bottom > view.bottom - margin;
      if (outside) {
        const offset = wordRect.top - view.top - view.height / 2 + wordRect.height / 2;
        scroller.scrollTop = Math.max(0, scroller.scrollTop + offset);
        scrollIntent.noteProgrammatic(scroller.scrollTop);
        this.followChatEnd = false;
        this.updateChatScrollDistance(scroller);
        nextContentFrame(() => {
          if (seq !== this.chatOpenSeq) return;
          this.$nextTick(() => this.alignChatSearchFrame(index, seq, attempts - 1));
        });
        return;
      }
    }
    const rect = wordRect
      ? {
        top: wordRect.top - 4,
        left: wordRect.left - 4,
        width: wordRect.width + 8,
        height: wordRect.height + 8
      }
      : element.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const grow = 8;
    this.chatSearchTarget = {
      seq,
      nonce: (this.chatSearchTarget?.nonce || 0) + 1,
      style: {
        top: `${rect.top}px`,
        left: `${rect.left}px`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
        '--frame-scale-x': `${(rect.width + grow * 2) / rect.width}`,
        '--frame-scale-y': `${(rect.height + grow * 2) / rect.height}`
      }
    };
    clearTimeout(this.chatSearchTargetTimer);
    this.chatSearchTargetTimer = setTimeout(() => {
      this.chatSearchTargetTimer = null;
      this.chatSearchTarget = null;
    }, 800);
  },
  revealChatSearchMatch(index) {
    this.scrollMessageIntoView(index);
    this.flashChatSearchMatch(index);
  },
  filterChatSearch(list) {
    const terms = this.chatSearch.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return list;
    return list.filter(chat => {
      const haystack = `${chat?.name || ''}\n${this.chatPreview(chat)}`.toLowerCase();
      return terms.every(term => haystack.includes(term));
    });
  },
  async loadChats(character) {
    const prefetched = takePrefetchedChats(character.id);
    const data = prefetched
      ? await prefetched.catch(() => httpApi.chats(character.id))
      : await httpApi.chats(character.id);
    this.chats = data.chats;
    this.archivedChatCount = Math.max(0, Number(data?.archivedCount) || 0);
    if (this.chatsArchiveOpen) await this.loadArchivedChats(character);
  },
  async loadArchivedChats(character = this.selectedCharacter) {
    if (!character) {
      this.archivedChats = [];
      return;
    }
    const seq = ++this.archivedChatsSeq;
    this.archivedChatsLoading = true;
    this.archivedChatsError = '';
    try {
      const data = await httpApi.archivedChats(character.id);
      if (seq !== this.archivedChatsSeq) return;
      this.archivedChats = Array.isArray(data?.chats) ? data.chats : [];
      this.archivedChatCount = this.archivedChats.length;
      if (this.chatsArchiveOpen && !this.archivedChats.length) this.chatsArchiveOpen = false;
      if (this.isArchivedChat && !this.archivedChats.some(chat => chat.name === this.selectedChat.name)) {
        this.resetChatState(false);
      }
    } catch (error) {
      if (seq !== this.archivedChatsSeq) return;
      this.archivedChats = [];
      this.archivedChatsError = error.message;
    } finally {
      if (seq === this.archivedChatsSeq) this.archivedChatsLoading = false;
    }
  },
  toggleChatArchive() {
    if (this.extensionBusy) return;
    if (!this.chatsArchiveOpen && !this.archivedChatCount) return;
    this.chatsArchiveOpen = !this.chatsArchiveOpen;
    if (this.chatsArchiveOpen) this.loadArchivedChats().catch(error => this.showError(error.message));
  },
  closeChatArchive() {
    this.chatsArchiveOpen = false;
  },
  async restoreChat(chat) {
    if (!this.selectedCharacter || this.extensionBusy) return;
    this.error = '';
    try {
      const data = await httpApi.restoreArchivedChat(this.selectedCharacter.id, chat.name);
      await this.loadChats(this.selectedCharacter);
      this.refreshChatSearch();
      await this.openChat({ name: data?.chat?.name || chat.name });
    } catch (error) {
      this.showError(error.message);
    }
  },
  async purgeArchivedChat(chat) {
    if (!this.selectedCharacter || this.extensionBusy) return;
    if (!window.confirm(`Permanently delete archived chat "${chat.name}"? This cannot be undone.`)) return;
    this.error = '';
    try {
      await httpApi.deleteArchivedChat(this.selectedCharacter.id, chat.name);
      writeChatDraft(localStorage, this.user, this.selectedCharacter.id, chat.name, '');
      await this.loadArchivedChats(this.selectedCharacter);
      this.refreshChatSearch();
    } catch (error) {
      this.showError(error.message);
    }
  },
  async renameChat(chat) {
    if (!this.selectedCharacter || this.isGenerating || this.extensionBusy) return;
    await this.runExtensionFlushes();
    if (!this.selectedCharacter || this.isGenerating || this.extensionBusy) return;
    const input = window.prompt('Rename chat', chat.name);
    if (input === null) return;
    const name = input.trim();
    if (!name || name === chat.name) return;
    this.error = '';
    try {
      const target = this.chatRequestTarget(chat);
      const data = await httpApi.renameChat(target.characterId, target.chatName, name);
      renameChatDraft(localStorage, this.user, target.characterId, target.chatName, data.chat.name);
      const openChat = Boolean(this.selectedChat && !this.selectedChat.draft && !this.selectedChat.archived
        && this.selectedChat.name === chat.name);
      const openSource = openChat ? this.selectedChat.groupSource : null;
      if (openChat) {
        this.selectedChat = {
          ...this.selectedChat,
          name: openSource ? this.selectedChat.name : data.chat.name,
          ...(openSource ? { groupSource: { ...openSource, chatName: data.chat.name } } : {})
        };
        this.rememberLastChat();
      }
      await this.loadChats(this.selectedCharacter);
      if (openSource) {
        const row = this.chats.find(item => item.groupRef?.characterId === openSource.characterId
          && item.groupRef?.chatName === data.chat.name);
        if (row && this.selectedChat?.groupSource?.chatName === data.chat.name) {
          this.selectedChat = { ...this.selectedChat, name: row.name };
          this.rememberLastChat();
        }
      }
      this.refreshChatSearch();
    } catch (error) {
      this.showError(error.message);
    }
  },
  async archiveChat(chat) {
    if (!this.selectedCharacter || this.isGenerating || this.extensionBusy) return;
    await this.runExtensionFlushes();
    if (!this.selectedCharacter || this.isGenerating || this.extensionBusy) return;
    this.error = '';
    try {
      const target = this.chatRequestTarget(chat);
      await httpApi.deleteChat(target.characterId, target.chatName);
      writeChatDraft(localStorage, this.user, target.characterId, target.chatName, '');
      const wasSelected = this.selectedChat && !this.selectedChat.draft && this.selectedChat.name === chat.name;
      await this.loadChats(this.selectedCharacter);
      if (wasSelected) {
        clearLastChat(localStorage, this.user);
        this.resetChatState(false);
        emitExtensionEvent('chatClosed', {});
        await this.startNewChat();
      }
    } catch (error) {
      this.showError(error.message);
    }
  },
  downloadChat(chat) {
    if (!this.selectedCharacter) return;
    const target = this.chatRequestTarget(chat);
    downloadUrl(httpApi.chatDownloadUrl(target.characterId, target.chatName), `${chat.name}.jsonl`);
  },
  triggerChatImport() {
    if (this.extensionBusy || this.fileImporting || !this.selectedCharacter) return;
    this.$refs.chatImportInput?.click();
  },
  async importChatFile(event) {
    const input = event.target;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file) return;
    try {
      await this.importChatFromFile(file);
    } catch (error) {
      this.showError(error.message, 'Import failed');
    }
  },
  async importChatFromFile(file) {
    if (!this.selectedCharacter) throw new Error('Select a character before importing a chat');
    if (this.extensionBusy || this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    await this.runExtensionFlushes();
    if (this.extensionBusy || this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    const parsed = parseChatJsonl(await file.text());
    const data = await httpApi.createChat(this.selectedCharacter.id, {
      name: chatNameFromFile(file.name),
      header: parsed.header,
      messages: parsed.messages,
      data: parsed.data
    });
    await this.loadChats(this.selectedCharacter);
    this.refreshChatSearch();
    if (!(await this.openChat({ name: data.chat.name }))) {
      throw new Error(this.lastErrorMessage || 'Imported chat could not be opened');
    }
    return data.chat;
  },
  async startNewChat() {
    if (this.extensionBusy || !this.selectedCharacter) return;
    await this.runExtensionFlushes();
    if (this.extensionBusy || !this.selectedCharacter) return;
    this.saveChatDraft();
    this.dropDraftImages();
    this.closeTemporaryTab();
    this.error = '';
    this.chatLoading = true;
    const openSeq = ++this.chatOpenSeq;
    const reveal = !this.selectedChat;
    if (reveal) this.chatRevealPending = true;
    try {
      const card = await this.ensureCharacterCard();
      if (openSeq !== this.chatOpenSeq) return;
      this.clearGroupState();
      this.toolResultExpanded = {};
      this.closeSpeakerPortrait();
      const available = normalizeGreetings(card.first_mes, card.alternate_greetings);
      this.draftSpeaker = null;
      this.selectedChat = {
        characterId: this.selectedCharacter.id,
        characterName: card.name,
        characterAvatarUrl: this.selectedCharacter.avatarUrl || null,
        name: 'New chat',
        draft: true
      };
      this.draftMessage = '';
      this.chatHeader = { chat_metadata: { macro_seed: this.newMacroSeed() } };
      this.chatRevision = null;
      this.chatWarnings = [];
      this.savedMessages = null;
      this.messages = available.length > 0
        ? [createGreetingMessage(card.name, available, { id: this.selectedCharacter.id, name: card.name })]
        : [];
      this.persistedImages = new Map();
      this.serverImages = new Set();
      this.remoteImageMetadata = {};
      this.resetGenerationState();
      emitExtensionEvent('chatOpened', {
        chat: this.chatInfo(),
        messages: cloneMessages(this.messages)
      });
      this.finishChatLoad(openSeq);
      this.$nextTick(() => this.$refs.composerInput?.focus());
    } catch (error) {
      if (openSeq === this.chatOpenSeq) this.chatRevealPending = false;
      this.showError(error.message);
    } finally {
      this.chatLoading = false;
    }
  },
  async openChatItem(chat) {
    const current = this.selectedChat;
    if (current && !current.draft && !current.archived
      && current.name === chat.name
      && current.characterId === this.selectedCharacter?.id) {
      if (this.isSmallScreen()) this.chatPanelOpen = false;
      this.$nextTick(() => this.$refs.composerInput?.focus());
      const searchIndex = this.chatSearchMatchIndex(chat);
      if (searchIndex !== null) this.revealChatSearchMatch(searchIndex);
      return true;
    }
    return this.openChat(chat);
  },
  chatRequestTarget(chat = this.selectedChat) {
    const source = chat?.groupRef || chat?.groupSource;
    if (source?.characterId && source?.chatName) {
      return { characterId: source.characterId, chatName: source.chatName };
    }
    return {
      characterId: this.selectedCharacter?.id || '',
      chatName: chat?.name || ''
    };
  },
  async openChat(chat) {
    if (this.extensionBusy) return false;
    await extensionsReady();
    await this.runExtensionFlushes();
    if (this.extensionBusy) return false;
    this.lastErrorMessage = '';
    if (chat.error) {
      this.lastErrorMessage = chat.error;
      this.showError(chat.error);
      return false;
    }
    if (!this.selectedCharacter) return false;
    const listed = this.chats.find(item => item.name === chat.name && !item.error);
    const row = chat.groupRef ? chat : (listed || chat);
    const target = this.chatRequestTarget(row);
    this.saveChatDraft();
    this.dropDraftImages();
    this.closeTemporaryTab();
    this.chatLoading = true;
    this.error = '';
    const openSeq = ++this.chatOpenSeq;
    const reveal = !this.selectedChat;
    if (reveal) this.chatRevealPending = true;
    const cardCharacterId = this.selectedCharacter.id;
    const prefetchedCard = row.groupRef ? null : takePrefetchedCard(cardCharacterId);
    const cardPromise = row.groupRef
      ? null
      : prefetchedCard
        ? prefetchedCard.catch(() => null)
        : httpApi.character(cardCharacterId).then(data => data?.character || null).catch(() => null);
    const searchIndex = this.chatSearchMatchIndex(row);
    try {
      const prefetched = takePrefetchedChat(target.characterId, target.chatName);
      const data = prefetched
        ? await prefetched.catch(() => httpApi.chat(target.characterId, target.chatName))
        : await httpApi.chat(target.characterId, target.chatName);
      if (openSeq !== this.chatOpenSeq) return false;
      const groupSource = row.groupRef
        ? {
          characterId: row.groupRef.characterId,
          chatName: row.groupRef.chatName,
          characterName: row.groupRef.characterName
        }
        : null;
      this.selectedChat = {
        characterId: this.selectedCharacter.id,
        characterName: this.selectedCharacter.name,
        characterAvatarUrl: this.selectedCharacter.avatarUrl || null,
        name: row.name,
        ...(groupSource ? { groupSource } : {})
      };
      this.restoreChatDraft();
      this.chatHeader = data.header;
      this.chatRevision = data.revision;
      this.savedMessages = markRaw(cloneMessages(Array.isArray(data.messages) ? data.messages : []));
      this.messages = data.messages.map(withSyncedInlineParts);
      this.toolResultExpanded = {};
      this.draftSpeaker = null;
      await this.loadGroupChats(data.header);
      this.persistedImages = collectMessageImages(this.messages);
      this.serverImages = new Set(this.persistedImages.keys());
      if (this.persistedImages.size > 0) this.ensureVisionSupport();
      this.remoteImageMetadata = data.imageMetadata || {};
      this.chatWarnings = data.warnings || [];
      this.resetGenerationState();
      try {
        if (this.isGroupChat) {
          const migrated = withGroupGreetingSwipes(this.messages, this.groupGreetingSources());
          if (migrated) this.messages = migrated;
        } else if (cardPromise) {
          const card = await cardPromise;
          if (card && card.id === cardCharacterId) {
            this.characterCard = card;
            const migrated = withGreetingSwipes(this.messages, card);
            if (migrated) this.messages = migrated;
          }
        }
      } catch {}
      emitExtensionEvent('chatOpened', {
        chat: this.chatInfo(),
        messages: cloneMessages(this.messages)
      });
      if (this.isSmallScreen()) this.chatPanelOpen = false;
      this.rememberLastChat();
      this.finishChatLoad(openSeq, searchIndex);
      this.$nextTick(() => this.$refs.composerInput?.focus());
      return true;
    } catch (error) {
      if (openSeq === this.chatOpenSeq) this.chatRevealPending = false;
      this.lastErrorMessage = error.message;
      this.showError(error.message);
      return false;
    } finally {
      this.chatLoading = false;
    }
  },
  async openArchivedChat(chat) {
    if (this.extensionBusy || !this.selectedCharacter) return false;
    if (chat.error) {
      this.lastErrorMessage = chat.error;
      this.showError(chat.error);
      return false;
    }
    const searchIndex = this.chatSearchMatchIndex(chat, true);
    await extensionsReady();
    await this.runExtensionFlushes();
    if (this.extensionBusy) return false;
    if (!this.selectedChat?.archived) this.saveChatDraft();
    this.dropDraftImages();
    this.closeTemporaryTab();
    this.chatLoading = true;
    this.error = '';
    this.lastErrorMessage = '';
    const openSeq = ++this.chatOpenSeq;
    const reveal = !this.selectedChat;
    if (reveal) this.chatRevealPending = true;
    try {
      const data = await httpApi.archivedChat(this.selectedCharacter.id, chat.name);
      if (openSeq !== this.chatOpenSeq) return false;
      this.selectedChat = {
        characterId: this.selectedCharacter.id,
        characterName: this.selectedCharacter.name,
        characterAvatarUrl: this.selectedCharacter.avatarUrl || null,
        name: chat.name,
        archived: true
      };
      this.chatHeader = data.header;
      this.chatRevision = null;
      this.savedMessages = markRaw(cloneMessages(Array.isArray(data.messages) ? data.messages : []));
      this.messages = data.messages.map(withSyncedInlineParts);
      this.toolResultExpanded = {};
      this.draftSpeaker = null;
      this.draftMessage = '';
      this.groupAddMode = false;
      this.remoteImageMetadata = data.imageMetadata || {};
      this.chatWarnings = data.warnings || [];
      this.resetGenerationState();
      await this.loadGroupChats(data.header);
      this.persistedImages = collectMessageImages(this.messages);
      this.serverImages = new Set(this.persistedImages.keys());
      if (this.persistedImages.size > 0) this.ensureVisionSupport();
      if (this.isSmallScreen()) this.chatPanelOpen = false;
      this.finishChatLoad(openSeq, searchIndex);
      return true;
    } catch (error) {
      if (openSeq === this.chatOpenSeq) this.chatRevealPending = false;
      this.lastErrorMessage = error.message;
      this.showError(error.message);
      return false;
    } finally {
      this.chatLoading = false;
    }
  },
  async restoreOpenArchivedChat() {
    if (!this.selectedChat?.archived) return;
    await this.restoreChat({ name: this.selectedChat.name });
  },
  async purgeOpenArchivedChat() {
    const name = this.selectedChat?.name;
    if (!this.selectedCharacter || !this.selectedChat?.archived || this.extensionBusy || !name) return;
    if (!window.confirm(`Permanently delete archived chat "${name}"? This cannot be undone.`)) return;
    this.error = '';
    try {
      await httpApi.deleteArchivedChat(this.selectedCharacter.id, name);
      writeChatDraft(localStorage, this.user, this.selectedCharacter.id, name, '');
      await this.loadChats(this.selectedCharacter);
      this.resetChatState(false);
    } catch (error) {
      this.showError(error.message);
    }
  },
  clearSelection() {
    this.saveChatDraft();
    this.closeTemporaryTab();
    const hadChat = Boolean(this.selectedChat);
    this.selectedCharacter = null;
    this.resetChatState();
    this.persistedImages = new Map();
    this.serverImages = new Set();
    this.remoteImageMetadata = {};
    this.closeImageDialog();
    this.characterCard = null;
    this.characterLorebook = null;
    this.characterLorebookOriginal = null;
    this.characterEditId = null;
    this.characterEditForm = emptyCharacterForm();
    this.characterEditOriginal = null;
    this.characterEditError = '';
    this.clearPendingAvatarUpload();
    this.avatarRemovePending = false;
    this.characterAvatarCrop = null;
    this.characterAvatarCropOriginal = null;
    this.avatarDrag = null;
    this.avatarPinch = null;
    this.characterGreetingIndex = 0;
    this.characterGreetingEditing = false;
    this.characterCreatorNotesEditing = false;
    this.avatarError = '';
    this.draftMessage = '';
    this.resetGenerationState();
    if (hadChat) emitExtensionEvent('chatClosed', {});
  },
  async finishChatLoad(seq, searchIndex = null) {
    await this.$nextTick();
    if (seq !== this.chatOpenSeq) return;
    const element = this.$refs.messagesEl;
    const showSearchTarget = Number.isInteger(searchIndex)
      && searchIndex >= 0
      && searchIndex < this.messages.length;
    if (element) {
      this.ensureMessagesObserver();
      if (showSearchTarget) this.scrollMessageIntoView(searchIndex);
      else {
        element.scrollTop = element.scrollHeight;
        this.followChatEnd = true;
        this.chatScrollDistance = 0;
        scrollIntent.noteProgrammatic(element.scrollTop);
      }
    }
    this.chatRevealPending = false;
    await ensureChatFonts();
    if (seq !== this.chatOpenSeq) return;
    await this.$nextTick();
    if (seq !== this.chatOpenSeq) return;
    const settled = this.$refs.messagesEl;
    if (settled && this.followChatEnd) {
      settled.scrollTop = settled.scrollHeight;
      this.chatScrollDistance = 0;
      scrollIntent.noteProgrammatic(settled.scrollTop);
    }
    if (showSearchTarget) this.flashChatSearchMatch(searchIndex);
    nextContentFrame(() => {
      setTimeout(() => {
        if (seq === this.chatOpenSeq) emitExtensionEvent('chatRevealed', { chat: this.chatInfo() });
      }, 0);
    });
  },
  scrollMessagesToBottom(force = false) {
    if (!this.followChatEnd && !force) return;
    this.followChatEnd = true;
    this.chatScrollDistance = 0;
    this.$nextTick(() => {
      if (!this.followChatEnd && !force) return;
      const element = this.$refs.messagesEl;
      if (!element) return;
      this.ensureMessagesObserver();
      element.scrollTop = element.scrollHeight;
      this.chatScrollDistance = 0;
      scrollIntent.noteProgrammatic(element.scrollTop);
    });
  },
  onMessagesScroll(event) {
    const element = event.target;
    if (!element) return;
    this.ensureScrollIntent();
    this.updateChatScrollDistance(element);
    const outcome = scrollIntent.classify(element);
    if (outcome === 'programmatic') return;
    if (outcome === 'unfollow') {
      this.followChatEnd = false;
      return;
    }
    if (outcome === 'follow') this.followChatEnd = true;
    if (this.followChatEnd) this.pinMessagesToBottom(element);
  },
  scrollMessageIntoView(index) {
    this.followChatEnd = false;
    const list = this.$refs.messageList;
    if (list?.scrollToIndex) list.scrollToIndex(index);
    else {
      const element = this.$el?.querySelector(`[data-message-index="${index}"]`);
      if (element) element.scrollIntoView({ block: 'nearest' });
    }
    this.$nextTick(() => {
      const scroller = this.$refs.messagesEl;
      if (!scroller) return;
      this.ensureScrollIntent();
      scrollIntent.noteProgrammatic(scroller.scrollTop);
      this.followChatEnd = false;
      this.updateChatScrollDistance(scroller);
    });
  },
  anchorMessage(index) {
    const list = this.$refs.messageList;
    if (!Number.isInteger(index)) {
      list?.setAnchor?.(null);
      return;
    }
    const scroller = this.$refs.messagesEl;
    const keepAtEnd = index === this.messages.length - 1
      && scroller
      && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 8;
    if (keepAtEnd) {
      this.followChatEnd = true;
      list?.setAnchor?.(null);
      return;
    }
    this.followChatEnd = false;
    list?.setAnchor?.(index);
  },
  refreshChatSummary(messages = this.messages) {
    if (!this.selectedChat || this.selectedChat.draft) return;
    const summary = this.chats.find(chat => chat.name === this.selectedChat.name);
    if (!summary) return;
    const last = messages[messages.length - 1];
    summary.messageCount = messages.length;
    summary.lastMessage = typeof last?.mes === 'string' ? last.mes.slice(0, 400) : '';
    summary.lastDate = typeof last?.send_date === 'string' ? last.send_date : null;
    summary.revision = this.chatRevision;
  },
  async persistChat(messages = this.messages, options = {}) {
    if (!this.selectedChat || !this.selectedCharacter || this.selectedChat.archived) return;
    if (this.selectedChat.draft) {
      const snapshot = cloneMessages(messages);
      const data = await httpApi.createChat(this.selectedCharacter.id, {
        header: options.header ?? this.chatHeader,
        messages: snapshot
      });
      const chat = data.chat;
      this.chatHeader = chat.header ?? this.chatHeader;
      this.chatRevision = chat.revision;
      this.savedMessages = markRaw(snapshot);
      this.chatWarnings = Array.isArray(chat.warnings) ? chat.warnings : [];
      this.selectedChat = { ...this.selectedChat, name: chat.name, draft: false };
      this.rememberLastChat();
      try {
        await this.loadChats(this.selectedCharacter);
      } catch (error) {
        this.showError(error.message);
      }
      this.refreshChatSummary(messages);
      await this.reconcileChatImages(messages);
      return;
    }
    const canPatch = !options.force
      && Array.isArray(this.savedMessages)
      && this.chatRevision !== null
      && this.chatRevision !== undefined;
    const header = options.header ?? this.chatHeader;
    const snapshot = cloneMessages(messages);
    const target = this.chatRequestTarget();
    try {
      const data = await httpApi.saveChat(target.characterId, target.chatName, canPatch
        ? {
          header,
          ops: messageChangeOps(this.savedMessages, snapshot),
          baseCount: this.savedMessages.length,
          expectedRevision: this.chatRevision
        }
        : {
          header,
          messages: snapshot,
          expectedRevision: options.force ? undefined : this.chatRevision,
          force: options.force === true
        });
      this.chatRevision = data.revision;
      this.savedMessages = markRaw(snapshot);
      if (Array.isArray(data.warnings) && data.warnings.length > 0) {
        this.chatWarnings = data.warnings;
      }
      this.refreshChatSummary(messages);
      await this.reconcileChatImages(messages);
    } catch (error) {
      if (error.status === 409 && !options.force) {
        this.chatConflict = {
          message: error.message,
          messages: cloneMessages(messages),
          header: this.chatHeader === null || this.chatHeader === undefined ? this.chatHeader : cloneMessages(this.chatHeader),
          source: options.source || ''
        };
      }
      throw error;
    }
  },
  async commitChatMessages(messages, options = {}) {
    this.dismissChatRequestError();
    const previousMessages = this.messages;
    const previousRevision = this.chatRevision;
    this.messages = messages;
    if (options.resetReasoning) this.openReasoning = [];
    if (options.persist !== false) {
      try {
        await this.persistChat();
      } catch (error) {
        if (error.status !== 409) {
          this.messages = previousMessages;
          this.chatRevision = previousRevision;
          this.refreshChatSummary();
          if (typeof options.onRollback === 'function') await options.onRollback(error);
        }
        throw error;
      }
    }
    const chat = this.chatInfo();
    if (options.scroll !== false) this.scrollMessagesToBottom();
    if (options.emit !== false) {
      emitExtensionEvent('messagesChanged', {
        source: options.source || 'extension',
        messages: cloneMessages(this.messages),
        chat
      });
    }
    return chat;
  },
  chatDraftKey() {
    if (!this.user || !this.selectedChat || this.selectedChat.draft || this.selectedChat.archived) return null;
    const source = this.selectedChat.groupSource;
    if (source?.characterId && source?.chatName) return { characterId: source.characterId, chatName: source.chatName };
    const characterId = this.selectedChat.characterId || this.selectedCharacter?.id;
    const chatName = this.selectedChat.name;
    if (!characterId || !chatName) return null;
    return { characterId, chatName };
  },
  saveChatDraft(value) {
    const key = this.chatDraftKey();
    if (!key) return;
    const text = typeof value === 'string' ? value : this.draftMessage;
    writeChatDraft(localStorage, this.user, key.characterId, key.chatName, text);
  },
  restoreChatDraft() {
    const key = this.chatDraftKey();
    if (!key) {
      this.draftMessage = '';
      return;
    }
    let text = readChatDraft(localStorage, this.user, key.characterId, key.chatName);
    if (!text && this.selectedChat?.groupSource) text = this.adoptLegacyGroupDraft(key);
    this.draftMessage = text;
  },
  adoptLegacyGroupDraft(stable) {
    const viewer = this.selectedChat?.characterId || this.selectedCharacter?.id;
    const displayName = this.selectedChat?.name;
    if (!viewer || !displayName) return '';
    if (viewer === stable.characterId && displayName === stable.chatName) return '';
    const text = readChatDraft(localStorage, this.user, viewer, displayName);
    if (!text) return '';
    writeChatDraft(localStorage, this.user, stable.characterId, stable.chatName, text);
    writeChatDraft(localStorage, this.user, viewer, displayName, '');
    return text;
  },
  newMacroSeed() {
    const cryptoApi = globalThis.crypto;
    if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID();
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  },
  macroSeed() {
    const stored = this.chatHeader?.chat_metadata?.macro_seed;
    if (typeof stored === 'string' && stored) return stored;
    return this.selectedChat?.name || '';
  },
  replyContinuation() {
    const last = [...this.messages].reverse().find(message => (
      message && !message.is_system && !this.skippedFromSpeakerFlow(message)
    ));
    return !last || !last.is_user;
  },
  chatInfo() {
    if (!this.selectedChat || !this.selectedCharacter) return null;
    return {
      name: this.selectedChat.name,
      characterId: this.selectedCharacter.id,
      characterName: this.selectedCharacter.name,
      userName: this.activeUserName,
      userAvatarUrl: this.activePersona?.avatarUrl || null,
      revision: this.chatRevision,
      draft: Boolean(this.selectedChat.draft),
      archived: Boolean(this.selectedChat.archived),
      ...(this.selectedChat.groupSource ? { groupSource: { ...this.selectedChat.groupSource } } : {}),
      ...(this.isGroupChat ? { characters: this.groupParticipants.map(participant => ({ ...participant })) } : {})
    };
  },
  messageWithTargetText(message, targetText) {
    const updated = { ...message, mes: targetText };
    if (Array.isArray(message.extra?.parts)
      && !message.extra.parts.some(part => part?.type === 'tool' && part.inline !== true)) {
      const extra = { ...message.extra };
      delete extra.parts;
      updated.extra = extra;
    }
    return updated;
  },
  async assemblePrompt(options = {}) {
    await this.ensureContextLoaded();
    const end = Number.isInteger(options.end) ? options.end : this.messages.length;
    const mode = typeof options.mode === 'string' && options.mode ? options.mode : 'inspect';
    const targetMessage = options.targetMessage ?? null;
    const continuation = options.continuation === true;
    const textContinuation = this.activeProviderIsText && options.textContinuation === true;
    const targetText = typeof options.targetText === 'string' ? options.targetText : null;
    const targetIndex = Number.isInteger(options.targetIndex) ? options.targetIndex : -1;
    const history = targetText !== null && targetIndex >= 0 && targetIndex < end
      ? this.messages.slice(0, end).map((message, index) => (
        index === targetIndex ? this.messageWithTargetText(message, targetText) : message
      ))
      : this.messages.slice(0, end);
    if (this.isGroupChat) await this.ensureGroupCards();
    const card = await this.ensureCharacterCard();
    const promptCharacter = this.isGroupChat
      ? (this.groupCards?.[this.groupOwnerId] || card)
      : card;
    const promptName = promptCharacter?.name || this.selectedCharacter.name;
    const persona = await this.resolvePersona();
    const promptMessages = applyPromptTransforms(history, {
      chat: this.chatInfo(),
      characterName: promptName,
      userName: this.activeUserName,
      mode,
      targetIndex: options.targetIndex,
      targetMessage,
      allMessages: this.messages,
      end,
      generationExtra: options.generationExtra
    });
    const historyChain = this.isGroupChat
      ? speakerChain(history, {
        participants: this.groupParticipants,
        initialSpeaker: this.groupParticipants[0] || null,
        userSpeaker: this.userSpeaker,
        skip: message => this.skippedFromSpeakerFlow(message)
      })
      : null;
    const speakerEntries = new Map();
    if (historyChain) history.forEach((message, index) => speakerEntries.set(message, historyChain[index]));
    const group = this.isGroupChat
      ? {
        participants: this.groupParticipants,
        primaryId: this.groupOwnerId,
        cards: this.groupCards || {},
        chain: speakerChain(promptMessages, {
          participants: this.groupParticipants,
          initialSpeaker: this.groupParticipants[0] || null,
          userSpeaker: this.userSpeaker,
          skip: message => this.skippedFromSpeakerFlow(message)
        }),
        entryFor: message => speakerEntries.get(message) || null,
        currentSpeaker: !textContinuation && mode !== 'impersonate'
          ? (lastSpeakerFromChain(historyChain, this.groupParticipants[0] || null)?.name || '')
          : ''
      }
      : null;
    const imageUrls = this.hasPromptImages(promptMessages) && await this.ensureVisionSupport()
      ? (options.previewImages === true
        ? this.previewPromptImageUrls(promptMessages)
        : await this.resolvePromptImages(promptMessages))
      : new Map();
    if (textContinuation && options.continuationUser === true) {
      promptMessages.push({
        name: this.activeUserName,
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: typeof options.continuationText === 'string' ? options.continuationText : '',
        extra: {}
      });
    }
    let inputIndex = -1;
    if (options.inputIndexMode === 'last-user') {
      const last = promptMessages[promptMessages.length - 1];
      if (last?.is_user && !last.is_system) inputIndex = promptMessages.length - 1;
    } else if (options.inputIndexMode === 'target-user') {
      if (targetMessage?.is_user && mode !== 'impersonate' && mode !== 'continue' && promptMessages.length > 0) {
        inputIndex = promptMessages.length - 1;
      }
    }
    const append = [];
    const appendBeforeContinuation = [];
    if (typeof options.appendPrompt === 'string' && options.appendPrompt.trim()) {
      const appendPrompt = {
        role: options.appendRole || 'user',
        text: options.appendPrompt,
        category: typeof options.appendCategory === 'string' && options.appendCategory ? options.appendCategory : 'extension'
      };
      if (textContinuation && options.continuationUser === true) appendBeforeContinuation.push(appendPrompt);
      else if (!textContinuation) append.push(appendPrompt);
    }
    if (!textContinuation && continuation && this.effectiveContextDoc) {
      const lifecycle = this.resolveLifecyclePrompt('continue_empty');
      if (lifecycle.text.trim()) append.push({ role: lifecycle.role, text: lifecycle.text, category: 'continuation' });
    }
    const extensionContext = {
      mode: typeof options.appendMode === 'string' && options.appendMode ? options.appendMode : mode,
      chat: this.chatInfo(),
      characterName: promptName,
      userName: this.activeUserName
    };
    const authorNotePlan = collectAuthorNoteNotes({
      ...extensionContext,
      character: promptCharacter,
      chatMetadata: isPlainObjectValue(this.chatHeader?.chat_metadata) ? this.chatHeader.chat_metadata : {}
    });
    const instructionPrompts = contextPrompts
      .filter(prompt => prompt.append === true)
      .sort(byDeclaredOrder);
    for (const prompt of (textContinuation ? [] : instructionPrompts)) {
      let included = true;
      if (typeof prompt.include === 'function') {
        try {
          included = Boolean(prompt.include(extensionContext));
        } catch (error) {
          console.error(`Context prompt include failed for ${prompt.id}`, error);
          included = false;
        }
      }
      if (!included) continue;
      const resolved = this.resolveLifecyclePrompt(prompt.id);
      if (!resolved.text.trim()) continue;
      append.push({ role: resolved.role, text: resolved.text, category: 'extension' });
    }
    const inlineDefinitions = [];
    const inlinePrompts = contextPrompts
      .filter(prompt => prompt.inline === true)
      .sort(byDeclaredOrder);
    for (const prompt of inlinePrompts) {
      let included = true;
      if (typeof prompt.include === 'function') {
        try {
          included = Boolean(prompt.include(extensionContext));
        } catch (error) {
          console.error(`Context prompt include failed for ${prompt.id}`, error);
          included = false;
        }
      }
      if (!included) continue;
      const resolved = this.resolveLifecyclePrompt(prompt.id);
      if (!resolved.text.trim()) continue;
      inlineDefinitions.push({ role: resolved.role, text: resolved.text });
    }
    const toolContext = {
      mode: typeof options.appendMode === 'string' && options.appendMode ? options.appendMode : mode,
      chat: this.chatInfo(),
      characterName: promptName,
      userName: this.activeUserName
    };
    const inlineTools = this.enabledInlineTools(toolContext);
    const functionTools = this.enabledToolDefinitions(toolContext).length > 0;
    const lorebookPlan = await collectLorebookSources({
      chat: this.chatInfo(),
      character: promptCharacter,
      characterName: promptName,
      userName: this.activeUserName,
      mode,
      targetIndex: options.targetIndex ?? null,
      targetMessage
    });
    const built = buildPromptWithSegments(promptCharacter, this.activeUserName, promptMessages, persona, {
      layout: this.promptLayout(options),
      merge: this.activeProviderMerge,
      inputIndex,
      append,
      appendBeforeContinuation,
      inlineDefinitions,
      inlineTools,
      functionTools,
      authorNotes: authorNotePlan.notes,
      suppressCharacterAuthorNote: authorNotePlan.suppressCharacter,
      group,
      model: this.requestTypeModel('chat'),
      extensionLorebooks: lorebookPlan.books,
      characterBookEnabled: lorebookPlan.characterBookEnabled,
      lorebookEnabled: this.uiSettings.lorebooksEnabled !== false,
      allowDisruptiveContext: this.uiSettings.allowDisruptiveContext === true,
      maxContextDepth: this.uiSettings.maxContextDepth,
      includeNames: this.activeProviderIsText,
      imageUrls,
      chatSeed: this.macroSeed()
    });
    return built;
  },
  promptLayout(options = {}) {
    const doc = this.effectiveContextDoc;
    if (!doc) return doc;
    const mode = typeof options.appendMode === 'string' && options.appendMode ? options.appendMode : options.mode;
    const blockMode = mode === 'inspect' || !mode ? 'generation' : mode;
    const definitionContext = {
      mode: blockMode,
      inspect: options.mode === 'inspect',
      chat: this.chatInfo(),
      targetMessage: options.targetMessage ?? null,
      targetIndex: Number.isInteger(options.targetIndex) ? options.targetIndex : -1,
      characterName: this.promptCharacter?.name || this.selectedCharacter?.name || '',
      userName: this.activeUserName
    };
    let changed = false;
    const blocks = [];
    for (const block of doc.blocks) {
      if (block.enabled === false) {
        blocks.push(block);
        continue;
      }
      if (options.skipPostHistory === true && block.kind === 'field' && block.field === 'character.post_history_instructions') {
        changed = true;
        continue;
      }
      const requires = blockRequires(block);
      if (requires && !enabledExtensionIds.has(requires)) {
        changed = true;
        continue;
      }
      if (!isExtensionBlockKind(block.kind)) {
        blocks.push(block);
        continue;
      }
      const definition = contextBlocks.find(item => item.id === block.kind);
      if (!definition) {
        changed = true;
        continue;
      }
      if (definition.modes.length > 0 && !definition.modes.includes(blockMode)) {
        changed = true;
        continue;
      }
      if (typeof definition.include === 'function') {
        try {
          if (!definition.include(definitionContext)) {
            changed = true;
            continue;
          }
        } catch (error) {
          console.error(`Context block include failed for ${block.kind}`, error);
          changed = true;
          continue;
        }
      }
      if (typeof definition.render === 'function') {
        changed = true;
        let rendered = '';
        try {
          rendered = definition.render(definitionContext, block);
        } catch (error) {
          console.error(`Context block render failed for ${block.kind}`, error);
        }
        blocks.push({ ...block, text: typeof rendered === 'string' ? rendered : String(rendered ?? '') });
        continue;
      }
      blocks.push(block);
    }
    if (!changed) return doc;
    return { ...doc, blocks };
  },
  async extensionBuildMessageContext(index, options = {}) {
    if (!Number.isInteger(index) || index < 0) throw new Error('Invalid message index');
    if (!this.selectedChat || !this.selectedCharacter) throw new Error('No chat is open');
    const message = this.messages[index];
    if (!message) throw new Error('Message not found');
    if (!isPlainObjectValue(options)) options = {};
    const mode = typeof options.mode === 'string' && options.mode ? options.mode : 'inspect';
    const targetText = typeof options.targetText === 'string' ? options.targetText : null;
    const generationExtra = isPlainObjectValue(options.generationExtra)
      ? options.generationExtra
      : (['generation', 'continue'].includes(mode) ? {} : undefined);
    const textContinuation = options.textContinuation === true;

    const extra = isPlainObjectValue(message.extra) ? JSON.parse(JSON.stringify(message.extra)) : {};
    const stored = isPlainObjectValue(message.extra?.promptContext) ? message.extra.promptContext : null;
    if (options.skipStored !== true && stored && Array.isArray(stored.messages) && stored.messages.length > 0) {
      const storedMessages = JSON.parse(JSON.stringify(stored.messages));
      const storedContinuation = typeof stored.textContinuation === 'boolean'
        ? stored.textContinuation
        : textContinuation;
      const promptData = await this.renderTextPromptData(storedMessages, { continuation: storedContinuation });
      return {
        messages: storedMessages,
        segments: Array.isArray(stored.segments) ? JSON.parse(JSON.stringify(stored.segments)) : undefined,
        tools: Array.isArray(stored.tools) ? JSON.parse(JSON.stringify(stored.tools)) : [],
        inlineTools: this.inlineTools,
        lorebook: stored.lorebook && typeof stored.lorebook === 'object' ? JSON.parse(JSON.stringify(stored.lorebook)) : null,
        extra,
        userName: typeof stored.userName === 'string' ? stored.userName : this.activeUserName,
        characterName: typeof stored.characterName === 'string' ? stored.characterName : this.selectedCharacter.name,
        targetIndex: index,
        targetIsUser: Boolean(message.is_user),
        totalMessages: this.messages.length,
        generationExtra,
        promptText: promptData ? promptData.text : null,
        promptTextSections: promptData ? promptData.sections : null,
        stored: true
      };
    }

    const includeTarget = options.includeTarget === true;
    const end = includeTarget ? index + 1 : (message.is_user ? index + 1 : index);
    let previous = null;
    for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
      const candidate = this.messages[cursor];
      if (!candidate || candidate.is_system || this.skippedFromSpeakerFlow(candidate)) continue;
      previous = candidate;
      break;
    }
    const storedContinuation = message.extra?.continuation;
    const continuation = typeof options.continuation === 'boolean'
      ? options.continuation
      : (includeTarget ? false : (storedContinuation === true || (
        storedContinuation === undefined &&
        !message.is_user &&
        previous &&
        !previous.is_user &&
        !previous.is_system
      )));
    const built = await this.assemblePrompt({
      end,
      mode,
      targetIndex: index,
      targetMessage: targetText === null ? message : this.messageWithTargetText(message, targetText),
      targetText: targetText === null ? undefined : targetText,
      continuation,
      generationExtra,
      inputIndexMode: 'target-user',
      appendPrompt: options.appendPrompt,
      appendRole: options.appendRole,
      appendCategory: options.appendCategory,
      appendMode: mode === 'inspect' ? 'generation' : mode,
      skipPostHistory: options.skipPostHistory === true,
      textContinuation,
      continuationText: typeof options.continuationText === 'string' ? options.continuationText : '',
      continuationUser: options.continuationUser === true
    });
    let tools = [];
    try {
      await this.ensureToolsLoaded();
      tools = this.enabledToolDefinitions({
        mode: mode === 'inspect' ? 'generation' : mode,
        chat: this.chatInfo(),
        characterName: this.promptCharacter?.name || this.selectedCharacter?.name || '',
        userName: this.activeUserName
      });
    } catch {}

    const promptData = await this.renderTextPromptData(built.messages, { continuation: textContinuation });
    return {
      messages: built.messages,
      segments: built.segments,
      lorebook: built.lorebook || null,
      tools,
      inlineTools: this.inlineTools,
      extra,
      userName: this.activeUserName,
      characterName: this.promptCharacter?.name || this.selectedCharacter.name,
      targetIndex: index,
      targetIsUser: Boolean(message.is_user),
      totalMessages: this.messages.length,
      generationExtra,
      promptText: promptData ? promptData.text : null,
      promptTextSections: promptData ? promptData.sections : null
    };
  },
  async extensionCreateChat(options = {}) {
    assertChatOpen(this);
    if (!isPlainObjectValue(options)) throw new Error('options must be an object');
    if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    const name = typeof options.name === 'string' ? options.name.trim() : '';
    const header = isPlainObjectValue(options.header) ? cloneMessages(options.header) : null;
    const messages = Array.isArray(options.messages) ? cloneMessages(options.messages) : null;
    const data = await httpApi.createChat(this.selectedCharacter.id, {
      ...(name ? { name } : {}),
      ...(header ? { header } : {}),
      ...(messages ? { messages } : {})
    });
    try {
      await this.loadChats(this.selectedCharacter);
    } catch (error) {
      this.showError(error.message);
    }
    if (!(await this.openChat({ name: data.chat.name }))) {
      throw new Error(this.lastErrorMessage || 'Failed to open the new chat');
    }
    return this.chatInfo();
  },
  async extensionOpenChat(name) {
    if (typeof name !== 'string' || !name.trim()) throw new Error('Chat name is required');
    if (!this.selectedCharacter) throw new Error('No character is selected');
    if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    if (!(await this.openChat({ name: name.trim() }))) {
      throw new Error(this.lastErrorMessage || 'Failed to open the chat');
    }
    return this.chatInfo();
  },
  async commitSwipeChange(messages, source) {
    if (this.isArchivedChat) {
      this.messages = messages;
      this.openReasoning = [];
      return this.chatInfo();
    }
    const draft = Boolean(this.selectedChat && this.selectedChat.draft);
    return this.commitChatMessages(messages, {
      source,
      resetReasoning: true,
      persist: !draft,
      emit: !draft,
      scroll: !draft
    });
  },
  async switchSwipe(index, direction) {
    if (this.chatConflict || this.isGenerating || this.extensionBusy) return;
    await this.runExtensionFlushes();
    if (this.chatConflict || this.isGenerating || this.extensionBusy) return;
    const message = this.messages[index];
    if (!message || !Array.isArray(message.swipes) || message.swipes.length < 2) return;
    const current = typeof message.swipe_id === 'number' ? message.swipe_id : 0;
    const next = (current + direction + message.swipes.length) % message.swipes.length;
    const messages = this.messages.map((item, itemIndex) => (itemIndex === index ? withSwipeIndex(item, next, swipeExtraKeys) : item));
    this.error = '';
    try {
      await this.commitSwipeChange(messages, 'swipe');
    } catch (error) {
      if (error.status !== 409) this.showError(error.message, 'Save failed');
    }
  },
  async extensionSelectSwipe(index, swipeIndex) {
    assertChatOpen(this);
    if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    await this.runExtensionFlushes();
    if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    const message = this.messages[index];
    if (!message) throw new Error('Message not found');
    if (!Array.isArray(message.swipes) || message.swipes.length === 0) throw new Error('Message has no swipes');
    if (!Number.isInteger(swipeIndex) || swipeIndex < 0 || swipeIndex >= message.swipes.length) {
      throw new Error('Swipe not found');
    }
    const messages = this.messages.map((item, itemIndex) => (
      itemIndex === index ? withSwipeIndex(item, swipeIndex, swipeExtraKeys) : item
    ));
    this.error = '';
    return this.commitSwipeChange(messages, 'swipe');
  },
  async commitSwipeDelete(index, swipeIndex = null) {
    const message = this.messages[index];
    if (!message || !Array.isArray(message.swipes) || message.swipes.length < 2) return false;
    const rawCurrent = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
    const current = Math.min(Math.max(rawCurrent, 0), message.swipes.length - 1);
    const target = Number.isInteger(swipeIndex)
      ? Math.min(Math.max(swipeIndex, 0), message.swipes.length - 1)
      : current;
    const swipes = message.swipes.filter((item, itemIndex) => itemIndex !== target);
    const info = Array.isArray(message.swipe_info)
      ? message.swipe_info.filter((item, itemIndex) => itemIndex !== target)
      : [];
    while (info.length < swipes.length) info.push({ extra: {} });
    const base = { ...message, swipes, swipe_info: info };
    const next = target === current
      ? Math.min(current, swipes.length - 1)
      : (target < current ? current - 1 : current);
    const updated = target === current
      ? withSwipeIndex(base, next, swipeExtraKeys)
      : { ...base, swipe_id: next };
    const messages = this.messages.map((item, itemIndex) => (itemIndex === index ? updated : item));
    this.error = '';
    await this.commitSwipeChange(messages, 'swipe-delete');
    return true;
  },
  async deleteSwipe(index, swipeIndex = null) {
    if (this.chatConflict || this.isGenerating || this.extensionBusy || this.chatLoading) return;
    await this.runExtensionFlushes();
    if (this.chatConflict || this.isGenerating || this.extensionBusy || this.chatLoading) return;
    try {
      await this.commitSwipeDelete(index, swipeIndex);
    } catch (error) {
      if (error.status !== 409) this.showError(error.message, 'Save failed');
    }
  },
  async extensionDeleteSwipe(index, swipeIndex) {
    assertChatOpen(this);
    if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    const message = this.messages[index];
    if (!message) throw new Error('Message not found');
    if (!Array.isArray(message.swipes) || message.swipes.length < 2) throw new Error('Message has no swipes to delete');
    if (!Number.isInteger(swipeIndex) || swipeIndex < 0 || swipeIndex >= message.swipes.length) {
      throw new Error('Swipe not found');
    }
    await this.runExtensionFlushes();
    if (this.isGenerating || this.chatLoading) throw new Error('Chat is busy');
    if (this.extensionBusy) throw new Error('Another extension action is running');
    await this.commitSwipeDelete(index, swipeIndex);
    return this.chatInfo();
  },
  async reloadConflict() {
    if (!this.selectedChat || this.conflictSaving) return;
    const name = this.selectedChat.name;
    this.conflictSaving = true;
    this.chatConflict = null;
    try {
      await this.openChat({ name });
      this.error = '';
    } finally {
      this.conflictSaving = false;
    }
  },
  async overwriteConflict() {
    if (!this.chatConflict || this.conflictSaving) return;
    const pending = this.chatConflict;
    this.conflictSaving = true;
    try {
      await this.persistChat(pending.messages, { force: true, header: pending.header });
      this.messages = cloneMessages(pending.messages);
      if (pending.header !== null && pending.header !== undefined) this.chatHeader = pending.header;
      this.chatConflict = null;
      this.error = '';
      emitExtensionEvent('messagesChanged', {
        source: 'conflict-overwrite',
        messages: cloneMessages(this.messages),
        chat: this.chatInfo()
      });
      if (pending.source === 'user-message' && !this.isGenerating && this.selectedChat) {
        await this.generateReply();
      }
    } catch (error) {
      this.showError(error.message, 'Save failed');
      this.chatConflict = pending;
    } finally {
      this.conflictSaving = false;
    }
  },
};

export const chatComputed = {
  userSpeaker() {
    return { id: this.activePersona?.id || '', name: this.activeUserName, user: true };
  },
  groupParticipants() {
    const group = groupFromHeader(this.chatHeader);
    if (group) {
      return group.characters
        .filter(participant => this.groupCards?.[participant.id]?.missing !== true)
        .map(participant => {
          const card = this.groupCards?.[participant.id]
            || (participant.id === this.selectedCharacter?.id ? this.selectedCharacter : null);
          const name = card?.name || participant.name;
          return {
            ...participant,
            name,
            aliases: name !== participant.name ? [participant.name] : []
          };
        });
    }
    if (!this.selectedCharacter) return [];
    return [{ id: this.selectedCharacter.id, name: this.selectedCharacter.name, aliases: [] }];
  },
  isGroupChat() {
    return Boolean(groupFromHeader(this.chatHeader));
  },
  isArchivedChat() {
    return Boolean(this.selectedChat?.archived);
  },
  streamingDraftVisible() {
    return Boolean((this.isGenerating && !this.streamingSettled || this.streamingText) && this.swipeTargetIndex === null);
  },
  messageLayoutKey() {
    const settings = this.uiSettings;
    if (!settings) return '';
    return [
      settings.chatWidth,
      settings.fontScale,
      settings.allowImages,
      settings.renderChatHtml,
      settings.reasoningMode,
      (settings.fontSubsets || []).join(','),
      JSON.stringify(settings.textStyles || null),
      JSON.stringify(settings.fontOverrides || null)
    ].join('|');
  },
  chatSearchTargetFrame() {
    if (!this.chatSearchTarget || this.chatSearchTarget.seq !== this.chatOpenSeq) return null;
    return this.chatSearchTarget;
  },
  visibleChats() {
    return this.uiSettings.chatSearchMode === 'full'
      ? this.filterChatList(this.chats, false)
      : this.filterChatSearch(this.chats);
  },
  visibleArchivedChats() {
    return this.uiSettings.chatSearchMode === 'full'
      ? this.filterChatList(this.archivedChats, true)
      : this.filterChatSearch(this.archivedChats);
  },
  groupOwnerId() {
    return this.selectedChat?.groupSource?.characterId || this.selectedCharacter?.id || null;
  },
  promptCharacter() {
    if (!this.isGroupChat) return this.selectedCharacter;
    const ownerId = this.groupOwnerId;
    if (!ownerId) return this.selectedCharacter;
    return this.groupCards?.[ownerId] || this.selectedCharacter;
  },
  groupParticipantIds() {
    return new Set(this.groupParticipants.map(participant => participant.id));
  },
  groupMembers() {
    return this.groupParticipants.map(participant => this.speakerInfo(participant));
  },
  messageSpeakerChain() {
    return speakerChain(this.messages, {
      participants: this.groupParticipants,
      initialSpeaker: this.groupParticipants[0] || null,
      userSpeaker: this.userSpeaker,
      skip: message => this.skippedFromSpeakerFlow(message)
    });
  },
  currentSpeaker() {
    return lastSpeakerFromChain(this.messageSpeakerChain, this.groupParticipants[0] || null);
  },
  streamingSpeakerSegments() {
    const initialSpeaker = this.speakerInfo(this.draftStartSpeaker || this.draftSpeaker || this.currentSpeaker);
    let speaker = initialSpeaker;
    const segments = [];
    let segment = { speaker, parts: [] };
    const hasContent = parts => parts.some(part => {
      if (part?.type === 'text') {
        return Boolean(part.blocks?.length)
          || Boolean(String(part.draft ?? '').trim())
          || Boolean(visibleInlineToolText(part.text, this.inlineTools).trim());
      }
      if (part?.type === 'reasoning') return Boolean(String(part.text ?? '').trim());
      if (part?.type === 'tool') return part.hidden !== true || part.pending === true;
      return true;
    });
    const hasSpeakingContent = parts => parts.some(part => {
      if (part?.type === 'text') {
        return Boolean(part.blocks?.length)
          || Boolean(String(part.draft ?? '').trim())
          || Boolean(visibleInlineToolText(part.text, this.inlineTools).trim());
      }
      if (part?.type === 'reasoning') return false;
      return part?.type === 'tool' ? part.hidden !== true : true;
    });
    const finish = () => {
      if (hasContent(segment.parts)) segments.push(segment);
      segment = { speaker, parts: [] };
    };
    const addText = text => {
      if (!text) return;
      const last = segment.parts[segment.parts.length - 1];
      if (last?.type === 'text' && last.raw === true) {
        last.text += text;
        return;
      }
      segment.parts.push({ type: 'text', text, raw: true, blocks: [], draft: '' });
    };
    const switchSpeaker = resolved => {
      const next = this.speakerInfo(resolved);
      if (sameSpeaker(speaker, next)) {
        speaker = next;
        segment.speaker = next;
        return false;
      }
      if (hasSpeakingContent(segment.parts)) {
        finish();
      } else {
        segment = { speaker: next, parts: segment.parts };
      }
      speaker = next;
      segment.speaker = next;
      return true;
    };
    let sourceIndex = -1;
    let skipLeadingWhitespace = false;
    for (const part of this.streamingParts) {
      sourceIndex += 1;
      if (part?.type === 'tool' && part.inline === true) {
        if (part.name === 'speaker') continue;
        if (!this.inlineToolPartShowsContent(part)) continue;
      }
      if (part?.type !== 'text') {
        skipLeadingWhitespace = false;
        segment.parts.push({ ...part, streamingIndex: sourceIndex });
        continue;
      }
      const calls = parseInlineToolCalls(part.text, new Map([['speaker', speakerToolSchema]]));
      if (calls.length === 0) {
        let text = String(part.text ?? '');
        if (skipLeadingWhitespace) {
          text = text.replace(/^\s+/, '');
          if (text) skipLeadingWhitespace = false;
        }
        if (!text) continue;
        segment.parts.push(text === part.text ? part : { ...part, text });
        continue;
      }
      let cursor = 0;
      let pendingBreak = false;
      for (const call of calls) {
        let before = part.text.slice(cursor, call.start);
        if (skipLeadingWhitespace) {
          before = before.replace(/^\s+/, '');
          if (before) skipLeadingWhitespace = false;
        }
        before = before.replace(/\s+$/, '');
        if (pendingBreak && before) {
          before = `\n${before}`;
          pendingBreak = false;
        }
        addText(before);
        const changed = switchSpeaker(this.resolveMessageSpeaker(call.arguments?.name));
        if (changed) pendingBreak = false;
        else if (hasSpeakingContent(segment.parts)) pendingBreak = true;
        skipLeadingWhitespace = true;
        cursor = call.end;
      }
      let rest = part.text.slice(cursor);
      if (skipLeadingWhitespace) {
        rest = rest.replace(/^\s+/, '');
        if (rest) skipLeadingWhitespace = false;
      }
      if (rest) {
        if (pendingBreak) rest = `\n${rest}`;
        addText(rest);
      }
    }
    finish();
    if (segments.length === 0) segments.push({ speaker, parts: [] });
    const renderSettings = streamRenderSettings(this);
    if (
      streamingRenderCache.parts !== this.streamingParts
      || streamingRenderCache.images !== renderSettings.images
      || streamingRenderCache.html !== renderSettings.html
      || streamingRenderCache.imageMetadata !== renderSettings.imageMetadata
    ) {
      streamingRenderCache = {
        parts: this.streamingParts,
        images: renderSettings.images,
        html: renderSettings.html,
        imageMetadata: renderSettings.imageMetadata,
        entries: []
      };
    }
    const renderTextRun = (segmentIndex, runKey, raw) => {
      const visible = visibleInlineToolText(raw, this.inlineTools);
      let entries = streamingRenderCache.entries[segmentIndex];
      if (!Array.isArray(entries)) {
        entries = [];
        streamingRenderCache.entries[segmentIndex] = entries;
      }
      let entry = entries[runKey];
      if (!entry || entry.raw !== raw || entry.visible !== visible) {
        if (entry && entry.visible && visible.startsWith(entry.visible)) {
          const result = entry.parser.feed(visible.slice(entry.emitted));
          entry.blocks = entry.blocks.concat(result.newHtmlLines);
          entry.draft = result.currentLineHtml;
        } else {
          const parser = createStreamingParser(this);
          const result = parser.feed(visible);
          entry = { parser, blocks: result.newHtmlLines, draft: result.currentLineHtml };
        }
        entry.raw = raw;
        entry.visible = visible;
        entry.emitted = visible.length;
        entries[runKey] = entry;
      }
      return entry;
    };
    return segments.map((item, index) => {
      const parts = [];
      let buffer = '';
      let runKey = -1;
      let onlyPart = null;
      const flush = () => {
        if (runKey === -1) return;
        const key = runKey;
        const raw = buffer;
        const only = onlyPart;
        buffer = '';
        runKey = -1;
        onlyPart = null;
        if (only && only.raw !== true) {
          parts.push(only);
          return;
        }
        if (!raw) return;
        const entry = renderTextRun(index, key, raw);
        parts.push({ type: 'text', text: raw, blocks: entry.blocks, draft: entry.draft });
      };
      item.parts.forEach((part, partIndex) => {
        if (part?.type === 'text') {
          if (runKey === -1) {
            runKey = partIndex;
            onlyPart = part;
          } else {
            onlyPart = null;
          }
          buffer += String(part.text ?? '');
          return;
        }
        flush();
        parts.push(part);
      });
      flush();
      return { ...item, parts, isLast: index === segments.length - 1 };
    });
  },
  openChatHasAvatar() {
    if (!this.selectedChat) return false;
    if (this.selectedChat.characterId === this.selectedCharacter?.id) return Boolean(this.selectedCharacter.hasAvatar);
    return Boolean(this.selectedChat.characterAvatarUrl);
  },
  openChatAvatarUrl() {
    if (!this.selectedChat) return null;
    if (this.selectedChat.characterId === this.selectedCharacter?.id) return this.selectedCharacter.avatarUrl || null;
    return this.selectedChat.characterAvatarUrl || null;
  },
  isDraftChat() {
    return Boolean(this.selectedChat && this.selectedChat.draft);
  },
  showScrollToBottom() {
    return Boolean(this.selectedChat) && this.chatScrollDistance > SCROLL_TO_BOTTOM_DISTANCE;
  },
};

export const chatWatch = {
  chatSearch() {
    this.scheduleChatSearch();
  },
  chatsArchiveOpen() {
    this.scheduleChatSearch();
  },
  'uiSettings.chatSearchMode'() {
    this.scheduleChatSearch(0);
  },
};
