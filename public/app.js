import { createApp } from 'vue';
import { api, streamGenerate } from './api.js';
import { parseMarkdown } from './parser.js';
import { buildPrompt } from './prompt.js';

function emptyCharacterForm() {
  return {
    name: '',
    description: '',
    personality: '',
    scenario: '',
    first_mes: '',
    mes_example: ''
  };
}

function emptyProviderForm() {
  return {
    id: 'local',
    baseUrl: '',
    apiKey: '',
    defaultModel: '',
    defaultParams: '{ "temperature": 0.8 }',
    reasoningField: 'reasoning_content',
    makeDefault: false,
    clearApiKey: false
  };
}

function cloneMessages(messages) {
  return JSON.parse(JSON.stringify(messages));
}

const app = createApp({
  data() {
    const wide = window.innerWidth > 900;
    return {
      loading: true,
      error: '',
      user: null,
      users: [],
      newUserName: '',
      characters: [],
      selectedCharacter: null,
      chats: [],
      selectedChat: null,
      chatHeader: null,
      chatRevision: null,
      chatWarnings: [],
      messages: [],
      chatLoading: false,
      characterCard: null,
      draftMessage: '',
      isGenerating: false,
      streamingText: '',
      streamingReasoning: '',
      streamingHasContent: false,
      draftReasoningOpen: false,
      generationStartedAt: null,
      generationController: null,
      editing: null,
      editDraft: '',
      editReasoningDraft: '',
      editSaving: false,
      historyIndex: -1,
      historyLength: 0,
      historySaving: false,
      openReasoning: [],
      chatPanelOpen: wide,
      characterPanelOpen: wide,
      wasSmall: !wide,
      characterModalOpen: false,
      characterSaving: false,
      characterError: '',
      characterForm: emptyCharacterForm(),
      connectionsOpen: false,
      providers: [],
      defaultProviderId: null,
      providerOriginalId: null,
      providerForm: emptyProviderForm(),
      providerSaving: false,
      providerError: '',
      providerNotice: ''
    };
  },
  computed: {
    selectedProviderHasKey() {
      return this.providers.some(provider => provider.id === this.providerOriginalId && provider.hasApiKey);
    },
    canUndo() {
      return this.historyIndex > 0;
    },
    canRedo() {
      return this.historyIndex >= 0 && this.historyIndex < this.historyLength - 1;
    }
  },
  created() {
    this.historyStack = [];
    this.editSavePromise = null;
  },
  async mounted() {
    window.addEventListener('keydown', this.handleKeydown);
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('pointerdown', this.handleOutsideEdit);
    await this.refreshSession();
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.handleKeydown);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('pointerdown', this.handleOutsideEdit);
  },
  methods: {
    isSmallScreen() {
      return window.matchMedia('(max-width: 900px)').matches;
    },
    handleResize() {
      this.$nextTick(() => {
        this.resizeTextarea(this.$el.querySelector('.message-edit-input'));
        this.resizeTextarea(this.$el.querySelector('.reasoning-edit-input'));
      });
      const small = this.isSmallScreen();
      if (small === this.wasSmall) return;
      this.wasSmall = small;
      this.chatPanelOpen = !small;
      this.characterPanelOpen = !small;
    },
    handleKeydown(event) {
      if (event.key !== 'Escape') return;
      if (this.characterModalOpen) this.closeCharacterModal();
      if (this.connectionsOpen) this.closeConnections();
    },
    renderMessage(message) {
      return parseMarkdown(message?.mes ?? '');
    },
    renderStreamingMessage() {
      return parseMarkdown(this.streamingText);
    },
    renderStreamingReasoning() {
      return parseMarkdown(this.streamingReasoning);
    },
    renderReasoning(message) {
      return parseMarkdown(this.messageReasoning(message));
    },
    messageReasoning(message) {
      const extra = message?.extra;
      if (!extra) return '';
      if (typeof extra.reasoning === 'string') return extra.reasoning;
      if (typeof extra.reasoning_content === 'string') return extra.reasoning_content;
      return '';
    },
    messageNumber(index) {
      return String(index + 1).padStart(3, '0');
    },
    messageDuration(message) {
      if (!message?.gen_started || !message?.gen_finished) return '';
      const start = new Date(message.gen_started).getTime();
      const end = new Date(message.gen_finished).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
      return `${((end - start) / 1000).toFixed(1)}s`;
    },
    isReasoningOpen(index) {
      return Boolean(this.openReasoning[index]);
    },
    toggleReasoning(index) {
      this.openReasoning[index] = !this.openReasoning[index];
      if (this.isEditing(index) && this.openReasoning[index]) {
        this.$nextTick(() => {
          const element = this.$el.querySelector('.reasoning-edit-input');
          this.resizeTextarea(element);
          element?.focus();
        });
      }
    },
    resizeTextarea(element) {
      if (!element) return;
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
    },
    isEditing(index) {
      return Boolean(this.editing && this.editing.index === index);
    },
    async toggleEdit(index) {
      if (this.isGenerating) return;
      if (this.isEditing(index)) {
        await this.saveEdit();
        return;
      }
      if (this.editing) {
        const saved = await this.saveEdit();
        if (!saved) return;
      }
      const message = this.messages[index];
      if (!message) return;
      this.editing = { index };
      this.editDraft = message.mes || '';
      this.editReasoningDraft = this.messageReasoning(message);
      this.$nextTick(() => {
        const messageInput = this.$el.querySelector('.message-edit-input');
        this.resizeTextarea(messageInput);
        messageInput?.focus();
        this.resizeTextarea(this.$el.querySelector('.reasoning-edit-input'));
      });
    },
    cancelEdit() {
      this.editing = null;
      this.editDraft = '';
      this.editReasoningDraft = '';
    },
    async saveEdit() {
      if (!this.editing) return true;
      if (this.editSavePromise) return this.editSavePromise;
      this.editSavePromise = this.performSaveEdit();
      try {
        return await this.editSavePromise;
      } finally {
        this.editSavePromise = null;
      }
    },
    async performSaveEdit() {
      if (!this.editing) return true;
      const { index } = this.editing;
      const message = this.messages[index];
      if (!message) {
        this.cancelEdit();
        return true;
      }

      const originalReasoning = this.messageReasoning(message);
      if (this.editDraft === (message.mes || '') && this.editReasoningDraft === originalReasoning) {
        this.cancelEdit();
        return true;
      }

      const updated = { ...message, mes: this.editDraft };
      if (Array.isArray(message.swipes) && typeof message.swipe_id === 'number' && typeof message.swipes[message.swipe_id] === 'string') {
        updated.swipes = [...message.swipes];
        updated.swipes[message.swipe_id] = this.editDraft;
      }
      if (this.editReasoningDraft !== originalReasoning) {
        updated.extra = { ...(message.extra || {}), reasoning: this.editReasoningDraft };
      }
      const updatedMessages = this.messages.map((item, itemIndex) => (itemIndex === index ? updated : item));

      this.editSaving = true;
      try {
        await this.persistChat(updatedMessages);
        this.messages[index] = updated;
        this.recordHistory();
        this.cancelEdit();
        return true;
      } catch (error) {
        this.error = error.message;
        if (error.status === 409) {
          this.cancelEdit();
          await this.openChat({ name: this.selectedChat.name }).catch(() => {});
          this.error = 'This chat changed elsewhere. Reloaded it.';
        }
        return false;
      } finally {
        this.editSaving = false;
      }
    },
    handleOutsideEdit(event) {
      if (!this.editing) return;
      if (event.target.closest?.('[data-message-edit], [data-message-delete]')) return;
      const article = event.target.closest?.('[data-message-index]');
      if (article && Number(article.dataset.messageIndex) === this.editing.index) return;
      this.saveEdit();
    },
    async deleteMessage(index) {
      if (this.isGenerating || this.historySaving) return;
      if (this.editing) {
        if (this.isEditing(index)) {
          this.cancelEdit();
        } else {
          const saved = await this.saveEdit();
          if (!saved) return;
        }
      }
      const message = this.messages[index];
      if (!message) return;
      this.messages.splice(index, 1);
      this.openReasoning = [];
      try {
        await this.persistChat();
        this.recordHistory();
        this.scrollMessagesToBottom();
      } catch (error) {
        this.messages.splice(index, 0, message);
        this.error = error.message;
      }
    },
    resetHistory() {
      this.historyStack = [cloneMessages(this.messages)];
      this.historyIndex = 0;
      this.historyLength = 1;
    },
    clearHistory() {
      this.historyStack = [];
      this.historyIndex = -1;
      this.historyLength = 0;
    },
    recordHistory() {
      const snapshot = cloneMessages(this.messages);
      this.historyStack = this.historyStack.slice(0, this.historyIndex + 1);
      this.historyStack.push(snapshot);
      if (this.historyStack.length > 50) this.historyStack.shift();
      this.historyIndex = this.historyStack.length - 1;
      this.historyLength = this.historyStack.length;
    },
    async undo() {
      if (!this.canUndo || this.isGenerating || this.editing || this.historySaving) return;
      await this.applyHistory(this.historyIndex - 1);
    },
    async redo() {
      if (!this.canRedo || this.isGenerating || this.editing || this.historySaving) return;
      await this.applyHistory(this.historyIndex + 1);
    },
    async applyHistory(index) {
      if (index < 0 || index >= this.historyStack.length) return;
      const previousIndex = this.historyIndex;
      const previousMessages = this.messages;
      this.historyIndex = index;
      this.messages = cloneMessages(this.historyStack[index]);
      this.openReasoning = [];
      this.historySaving = true;
      try {
        await this.persistChat();
        this.scrollMessagesToBottom();
      } catch (error) {
        this.historyIndex = previousIndex;
        this.messages = previousMessages;
        this.error = error.message;
      } finally {
        this.historySaving = false;
      }
    },
    messageName(message) {
      if (message?.name) return message.name;
      if (message?.is_user) return 'You';
      return 'Character';
    },
    initial(name) {
      const text = String(name || '?').trim();
      return (text.charAt(0) || '?').toUpperCase();
    },
    formatDate(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString();
    },
    toggleChats() {
      this.chatPanelOpen = !this.chatPanelOpen;
      if (this.chatPanelOpen && this.isSmallScreen()) this.characterPanelOpen = false;
    },
    toggleCharacters() {
      this.characterPanelOpen = !this.characterPanelOpen;
      if (this.characterPanelOpen && this.isSmallScreen()) this.chatPanelOpen = false;
    },
    async refreshSession() {
      this.loading = true;
      this.error = '';
      try {
        const [me, users] = await Promise.all([api.me(), api.users()]);
        this.user = me.user;
        this.users = users.users;
        if (this.user) {
          await this.loadCharacters();
          if (this.characters.length > 0 && !this.selectedCharacter) {
            await this.selectCharacter(this.characters[0], true);
          }
        }
      } catch (error) {
        this.error = error.message;
      } finally {
        this.loading = false;
      }
    },
    async createUser() {
      if (!this.newUserName) return;
      this.error = '';
      try {
        await api.createUser(this.newUserName);
        this.newUserName = '';
        this.characters = [];
        this.clearSelection();
        await this.refreshSession();
      } catch (error) {
        this.error = error.message;
      }
    },
    async selectUser(profile) {
      this.error = '';
      try {
        await api.selectUser(profile.id);
        this.characters = [];
        this.clearSelection();
        await this.refreshSession();
      } catch (error) {
        this.error = error.message;
      }
    },
    async switchProfile() {
      if (this.isGenerating) return;
      if (this.editing) {
        const saved = await this.saveEdit();
        if (!saved) return;
      }
      try {
        await api.logout();
      } catch {}
      this.user = null;
      this.characters = [];
      this.clearSelection();
      this.characterModalOpen = false;
      this.connectionsOpen = false;
      await this.refreshSession();
    },
    async loadCharacters() {
      const data = await api.characters();
      this.characters = data.characters;
    },
    async reloadCharacters() {
      if (this.isGenerating) return;
      this.error = '';
      const previous = this.selectedCharacter;
      try {
        await this.loadCharacters();
        if (!previous) return;
        const next = this.characters.find(character => character.id === previous.id);
        if (!next) {
          this.clearSelection();
          return;
        }
        this.selectedCharacter = next;
        await this.loadChats(next);
        const stillOpen = this.selectedChat && this.chats.some(chat => chat.name === this.selectedChat.name);
        if (!stillOpen) {
          this.selectedChat = null;
          this.messages = [];
          this.chatHeader = null;
          this.chatRevision = null;
          this.chatWarnings = [];
        }
      } catch (error) {
        this.error = error.message;
      }
    },
    async selectCharacter(character, openFirst = false) {
      if (this.isGenerating) return;
      if (this.editing) {
        const saved = await this.saveEdit();
        if (!saved) return;
      }
      this.error = '';
      this.selectedCharacter = character;
      this.selectedChat = null;
      this.chatHeader = null;
      this.chatRevision = null;
      this.chatWarnings = [];
      this.messages = [];
      this.chats = [];
      this.characterCard = null;
      this.draftMessage = '';
      this.openReasoning = [];
      this.cancelEdit();
      this.clearHistory();
      this.streamingText = '';
      this.streamingReasoning = '';
      this.streamingHasContent = false;
      this.draftReasoningOpen = false;
      this.generationStartedAt = null;
      if (this.isSmallScreen()) {
        this.characterPanelOpen = false;
        this.chatPanelOpen = true;
      }
      try {
        await this.loadChats(character);
        if (openFirst) {
          const firstReadable = this.chats.find(chat => !chat.error);
          if (firstReadable) await this.openChat(firstReadable);
        }
      } catch (error) {
        this.error = error.message;
      }
    },
    async loadChats(character) {
      const data = await api.chats(character.id);
      this.chats = data.chats;
    },
    async reloadChats() {
      if (this.isGenerating || !this.selectedCharacter) return;
      this.error = '';
      try {
        await this.loadChats(this.selectedCharacter);
        const stillOpen = this.selectedChat && this.chats.some(chat => chat.name === this.selectedChat.name);
        if (!stillOpen) {
          this.selectedChat = null;
          this.messages = [];
          this.chatHeader = null;
          this.chatRevision = null;
          this.chatWarnings = [];
        }
      } catch (error) {
        this.error = error.message;
      }
    },
    async createChat() {
      if (this.isGenerating || !this.selectedCharacter) return;
      if (this.editing) {
        const saved = await this.saveEdit();
        if (!saved) return;
      }
      this.error = '';
      try {
        const data = await api.createChat(this.selectedCharacter.id);
        await this.loadChats(this.selectedCharacter);
        const created = this.chats.find(chat => chat.name === data.chat.name) || { name: data.chat.name };
        await this.openChat(created);
      } catch (error) {
        this.error = error.message;
      }
    },
    async openChat(chat) {
      if (this.isGenerating) return;
      if (this.editing) {
        const saved = await this.saveEdit();
        if (!saved) return;
      }
      if (chat.error) {
        this.error = chat.error;
        return;
      }
      if (!this.selectedCharacter) return;
      this.chatLoading = true;
      this.error = '';
      try {
        const data = await api.chat(this.selectedCharacter.id, chat.name);
        this.selectedChat = {
          characterId: this.selectedCharacter.id,
          characterName: this.selectedCharacter.name,
          name: chat.name
        };
        this.chatHeader = data.header;
        this.chatRevision = data.revision;
        this.messages = data.messages;
        this.chatWarnings = data.warnings || [];
        this.openReasoning = [];
        this.cancelEdit();
        this.resetHistory();
        this.streamingText = '';
        this.streamingReasoning = '';
        this.streamingHasContent = false;
        this.draftReasoningOpen = false;
        this.generationStartedAt = null;
        if (this.isSmallScreen()) this.chatPanelOpen = false;
        this.$nextTick(() => this.$refs.composerInput?.focus());
      } catch (error) {
        this.error = error.message;
      } finally {
        this.chatLoading = false;
      }
    },
    clearSelection() {
      this.selectedCharacter = null;
      this.selectedChat = null;
      this.chats = [];
      this.messages = [];
      this.chatHeader = null;
      this.chatRevision = null;
      this.chatWarnings = [];
      this.characterCard = null;
      this.draftMessage = '';
      this.openReasoning = [];
      this.cancelEdit();
      this.clearHistory();
      this.streamingText = '';
      this.streamingReasoning = '';
      this.streamingHasContent = false;
      this.draftReasoningOpen = false;
      this.generationStartedAt = null;
    },
    scrollMessagesToBottom() {
      this.$nextTick(() => {
        const element = this.$refs.messagesEl;
        if (element) element.scrollTop = element.scrollHeight;
      });
    },
    refreshChatSummary(messages = this.messages) {
      if (!this.selectedChat) return;
      const summary = this.chats.find(chat => chat.name === this.selectedChat.name);
      if (!summary) return;
      const last = messages[messages.length - 1];
      summary.messageCount = messages.length;
      summary.lastMessage = typeof last?.mes === 'string' ? last.mes.slice(0, 400) : '';
      summary.lastDate = typeof last?.send_date === 'string' ? last.send_date : null;
      summary.revision = this.chatRevision;
    },
    async ensureCharacterCard() {
      if (this.characterCard && this.characterCard.id === this.selectedCharacter.id) {
        return this.characterCard;
      }
      const data = await api.character(this.selectedCharacter.id);
      this.characterCard = data.character;
      return data.character;
    },
    async persistChat(messages = this.messages) {
      if (!this.selectedChat || !this.selectedCharacter) return;
      const data = await api.saveChat(this.selectedCharacter.id, this.selectedChat.name, {
        header: this.chatHeader,
        messages,
        expectedRevision: this.chatRevision
      });
      this.chatRevision = data.revision;
      if (Array.isArray(data.warnings) && data.warnings.length > 0) {
        this.chatWarnings = data.warnings;
      }
      this.refreshChatSummary(messages);
    },
    finalizeAssistantMessage() {
      const text = this.streamingText.trim();
      const reasoning = this.streamingReasoning.trim();
      if ((!text && !reasoning) || !this.selectedCharacter) return false;
      const finishedAt = new Date().toISOString();
      this.messages.push({
        name: this.selectedCharacter.name,
        is_user: false,
        is_system: false,
        send_date: finishedAt,
        mes: text,
        extra: reasoning ? { reasoning } : {},
        gen_started: this.generationStartedAt || finishedAt,
        gen_finished: finishedAt
      });
      this.streamingText = '';
      this.streamingReasoning = '';
      this.streamingHasContent = false;
      this.draftReasoningOpen = false;
      this.scrollMessagesToBottom();
      return true;
    },
    stopGeneration() {
      if (this.generationController) this.generationController.abort();
    },
    submitComposer() {
      if (this.isGenerating) {
        this.stopGeneration();
        return;
      }
      this.sendMessage();
    },
    async sendMessage() {
      if (this.isGenerating) return;
      if (this.editing) {
        const saved = await this.saveEdit();
        if (!saved) return;
      }
      const text = this.draftMessage.trim();
      if (!text || !this.selectedChat || !this.selectedCharacter) return;
      this.draftMessage = '';
      this.error = '';
      this.messages.push({
        name: this.user?.name || 'You',
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: text,
        extra: {}
      });
      this.scrollMessagesToBottom();
      this.$nextTick(() => this.$refs.composerInput?.focus());
      try {
        await this.persistChat();
        this.recordHistory();
      } catch (error) {
        this.messages.pop();
        this.draftMessage = text;
        this.error = error.message;
        if (error.status === 409) {
          await this.openChat({ name: this.selectedChat.name }).catch(() => {});
          this.error = 'This chat changed elsewhere. Reloaded it.';
        }
        return;
      }
      await this.generateReply();
    },
    async generateReply() {
      if (!this.selectedCharacter || !this.selectedChat) return;
      this.isGenerating = true;
      this.streamingText = '';
      this.streamingReasoning = '';
      this.streamingHasContent = false;
      this.draftReasoningOpen = false;
      this.generationStartedAt = null;
      this.error = '';
      const controller = new AbortController();
      this.generationController = controller;

      try {
        const card = await this.ensureCharacterCard();
        const prompt = buildPrompt(card, this.user?.name || 'User', this.messages);
        this.generationStartedAt = new Date().toISOString();
        await streamGenerate(prompt, controller.signal, event => {
          if (event.type === 'delta') {
            this.streamingText += event.text;
            if (!this.streamingHasContent) {
              this.streamingHasContent = true;
              this.draftReasoningOpen = false;
            }
            this.scrollMessagesToBottom();
          } else if (event.type === 'reasoning') {
            this.streamingReasoning += event.text;
            if (!this.streamingHasContent) this.draftReasoningOpen = true;
          } else if (event.type === 'error') {
            controller.abort();
            throw new Error(event.error || 'Generation failed');
          }
        });
        const added = this.finalizeAssistantMessage();
        await this.persistChat();
        if (added) this.recordHistory();
        await this.loadChats(this.selectedCharacter);
      } catch (error) {
        const aborted = error?.name === 'AbortError';
        const hadPartial = Boolean(this.streamingText.trim() || this.streamingReasoning.trim());
        const added = this.finalizeAssistantMessage();
        if (hadPartial) {
          try {
            await this.persistChat();
            if (added) this.recordHistory();
          } catch (persistError) {
            this.error = persistError.message;
          }
        }
        if (!aborted) this.error = error.message;
        if (this.selectedCharacter) {
          try {
            await this.loadChats(this.selectedCharacter);
          } catch {}
        }
      } finally {
        this.isGenerating = false;
        this.generationController = null;
        this.streamingText = '';
        this.streamingReasoning = '';
        this.streamingHasContent = false;
        this.draftReasoningOpen = false;
        this.generationStartedAt = null;
      }
    },
    openCharacterModal() {
      this.characterForm = emptyCharacterForm();
      this.characterError = '';
      this.characterModalOpen = true;
    },
    closeCharacterModal() {
      if (this.characterSaving) return;
      this.characterModalOpen = false;
    },
    async createCharacter() {
      this.characterError = '';
      if (!this.characterForm.name.trim()) {
        this.characterError = 'Name is required.';
        return;
      }
      this.characterSaving = true;
      try {
        const data = await api.createCharacter(this.characterForm);
        this.characterModalOpen = false;
        this.characterForm = emptyCharacterForm();
        await this.loadCharacters();
        const created = this.characters.find(character => character.id === data.character.id);
        if (created) await this.selectCharacter(created, true);
      } catch (error) {
        this.characterError = error.message;
      } finally {
        this.characterSaving = false;
      }
    },
    async openConnections() {
      this.connectionsOpen = true;
      this.providerError = '';
      this.providerNotice = '';
      this.providerSaving = false;
      try {
        await this.loadProviders();
        if (this.providers.length > 0) {
          const preferred = this.providers.find(provider => provider.id === this.defaultProviderId) || this.providers[0];
          this.editProvider(preferred);
        } else {
          this.startNewProvider();
        }
      } catch (error) {
        this.providerError = error.message;
      }
    },
    closeConnections() {
      if (this.providerSaving) return;
      this.connectionsOpen = false;
    },
    async loadProviders() {
      const data = await api.providers();
      this.providers = data.providers;
      this.defaultProviderId = data.defaultProvider;
    },
    startNewProvider() {
      this.providerOriginalId = null;
      this.providerForm = emptyProviderForm();
      this.providerForm.makeDefault = this.providers.length === 0;
      this.providerError = '';
      this.providerNotice = '';
    },
    editProvider(provider) {
      this.providerOriginalId = provider.id;
      this.providerForm = {
        id: provider.id,
        baseUrl: provider.baseUrl,
        apiKey: '',
        defaultModel: provider.defaultModel,
        defaultParams: JSON.stringify(provider.defaultParams || {}, null, 2),
        reasoningField: provider.reasoningField || 'reasoning_content',
        makeDefault: provider.id === this.defaultProviderId,
        clearApiKey: false
      };
      this.providerError = '';
      this.providerNotice = '';
    },
    applyProviderPreset(name) {
      const presets = {
        openai: { id: 'openai', baseUrl: 'https://api.openai.com/v1' },
        ollama: { id: 'ollama', baseUrl: 'http://localhost:11434/v1' },
        lmstudio: { id: 'lmstudio', baseUrl: 'http://localhost:1234/v1' },
        koboldcpp: { id: 'koboldcpp', baseUrl: 'http://localhost:5001/v1' }
      };
      const preset = presets[name];
      if (!preset) return;
      if (!this.providerOriginalId) this.providerForm.id = preset.id;
      this.providerForm.baseUrl = preset.baseUrl;
    },
    async saveProvider() {
      this.providerError = '';
      this.providerNotice = '';
      const id = this.providerForm.id.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(id)) {
        this.providerError = 'Connection id must use lowercase letters, numbers, and hyphens.';
        return;
      }
      if (!this.providerOriginalId && this.providers.some(provider => provider.id === id)) {
        this.providerError = 'A connection with that id already exists.';
        return;
      }
      if (!this.providerForm.baseUrl.trim()) {
        this.providerError = 'Base URL is required.';
        return;
      }
      let defaultParams;
      try {
        defaultParams = JSON.parse(this.providerForm.defaultParams || '{}');
      } catch {
        this.providerError = 'Default params must be valid JSON.';
        return;
      }
      if (!defaultParams || typeof defaultParams !== 'object' || Array.isArray(defaultParams)) {
        this.providerError = 'Default params must be a JSON object.';
        return;
      }
      const payload = {
        type: 'openai',
        baseUrl: this.providerForm.baseUrl.trim(),
        defaultModel: this.providerForm.defaultModel,
        defaultParams,
        reasoningField: this.providerForm.reasoningField,
        makeDefault: this.providerForm.makeDefault
      };
      const apiKey = this.providerForm.apiKey.trim();
      if (apiKey) payload.apiKey = apiKey;
      else if (this.providerForm.clearApiKey) payload.clearApiKey = true;
      this.providerSaving = true;
      try {
        const data = await api.saveProvider(id, payload);
        await this.loadProviders();
        const saved = this.providers.find(provider => provider.id === data.provider.id);
        if (saved) this.editProvider(saved);
        this.providerNotice = 'Connection saved.';
      } catch (error) {
        this.providerError = error.message;
      } finally {
        this.providerSaving = false;
      }
    },
    async deleteProvider() {
      if (!this.providerOriginalId) return;
      if (!window.confirm(`Delete connection "${this.providerOriginalId}"?`)) return;
      this.providerSaving = true;
      this.providerError = '';
      this.providerNotice = '';
      try {
        const data = await api.deleteProvider(this.providerOriginalId);
        this.providers = data.providers;
        this.defaultProviderId = data.defaultProvider;
        if (this.providers.length > 0) {
          const next = this.providers.find(provider => provider.id === this.defaultProviderId) || this.providers[0];
          this.editProvider(next);
        } else {
          this.startNewProvider();
        }
        this.providerNotice = 'Connection deleted.';
      } catch (error) {
        this.providerError = error.message;
      } finally {
        this.providerSaving = false;
      }
    }
  }
});

app.directive('autosize', {
  mounted(element) {
    const resize = () => {
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
    };
    element.autosize = resize;
    element.addEventListener('input', resize);
    resize();
    requestAnimationFrame(resize);
  },
  updated(element) {
    if (element.autosize) element.autosize();
  },
  unmounted(element) {
    element.removeEventListener('input', element.autosize);
  }
});

app.mount('#app');
