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
    makeDefault: false,
    clearApiKey: false
  };
}

createApp({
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
      generationController: null,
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
    }
  },
  async mounted() {
    window.addEventListener('keydown', this.handleKeydown);
    window.addEventListener('resize', this.handleResize);
    await this.refreshSession();
  },
  beforeUnmount() {
    window.removeEventListener('keydown', this.handleKeydown);
    window.removeEventListener('resize', this.handleResize);
  },
  methods: {
    isSmallScreen() {
      return window.matchMedia('(max-width: 900px)').matches;
    },
    handleResize() {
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
        this.streamingText = '';
        this.streamingReasoning = '';
        if (this.isSmallScreen()) this.chatPanelOpen = false;
        this.$nextTick(() => this.$refs.composerInput?.focus());
      } catch (error) {
        this.error = error.message;
      } finally {
        this.chatLoading = false;
      }
    },
    async reloadChat() {
      if (this.isGenerating || !this.selectedChat) return;
      await this.openChat({ name: this.selectedChat.name });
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
      this.streamingText = '';
      this.streamingReasoning = '';
    },
    scrollMessagesToBottom() {
      this.$nextTick(() => {
        const element = this.$refs.messagesEl;
        if (element) element.scrollTop = element.scrollHeight;
      });
    },
    refreshChatSummary() {
      if (!this.selectedChat) return;
      const summary = this.chats.find(chat => chat.name === this.selectedChat.name);
      if (!summary) return;
      const last = this.messages[this.messages.length - 1];
      summary.messageCount = this.messages.length;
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
    async persistChat() {
      if (!this.selectedChat || !this.selectedCharacter) return;
      const data = await api.saveChat(this.selectedCharacter.id, this.selectedChat.name, {
        header: this.chatHeader,
        messages: this.messages,
        expectedRevision: this.chatRevision
      });
      this.chatRevision = data.revision;
      if (Array.isArray(data.warnings) && data.warnings.length > 0) {
        this.chatWarnings = data.warnings;
      }
      this.refreshChatSummary();
    },
    finalizeAssistantMessage() {
      const text = this.streamingText.trim();
      if (!text || !this.selectedCharacter) return;
      this.messages.push({
        name: this.selectedCharacter.name,
        is_user: false,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: text,
        extra: {}
      });
      this.streamingText = '';
      this.streamingReasoning = '';
      this.scrollMessagesToBottom();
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
      } catch (error) {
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
      this.error = '';
      const controller = new AbortController();
      this.generationController = controller;

      try {
        const card = await this.ensureCharacterCard();
        const prompt = buildPrompt(card, this.user?.name || 'User', this.messages);
        await streamGenerate(prompt, controller.signal, event => {
          if (event.type === 'delta') {
            this.streamingText += event.text;
            this.scrollMessagesToBottom();
          } else if (event.type === 'reasoning') {
            this.streamingReasoning += event.text;
          } else if (event.type === 'error') {
            controller.abort();
            throw new Error(event.error || 'Generation failed');
          }
        });
        this.finalizeAssistantMessage();
        await this.persistChat();
        await this.loadChats(this.selectedCharacter);
      } catch (error) {
        const aborted = error?.name === 'AbortError';
        const partial = this.streamingText.trim();
        this.finalizeAssistantMessage();
        if (partial) {
          try {
            await this.persistChat();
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
}).mount('#app');
