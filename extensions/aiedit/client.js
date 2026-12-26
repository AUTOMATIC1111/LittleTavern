import { timelineFromConversation, requestMessages, storedConversation } from './conversation.js';
import { buildCharacterSource, buildSource, buildTextSource, chatParticipants, nextChatFile, normalizeSources, sourceKey, sourcePathForCharacter } from './references.js';
import { executeTool, systemPrompt, toolDefinitions } from './prompts.js';
import { DEFAULT_SETTINGS, createSettings } from './settings.js';

const ACTIVITY = 'aiedit';

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(blob);
  });
}

async function imageDataUrl(url) {
  const value = String(url ?? '').trim();
  if (!value) return '';
  if (/^data:image\//i.test(value)) return value;
  try {
    const response = await fetch(value, { cache: 'no-store' });
    if (!response.ok) return '';
    const blob = await response.blob();
    if (!String(blob?.type || '').startsWith('image/')) return '';
    return await blobToDataUrl(blob);
  } catch {
    return '';
  }
}

function withInitialImage(messages, dataUrl) {
  if (!dataUrl) return messages;
  const index = messages.findIndex(message => message?.role === 'user');
  if (index === -1) return messages;
  const message = messages[index];
  const parts = Array.isArray(message.content)
    ? message.content
    : [{ type: 'text', text: String(message.content ?? '') }];
  if (parts.some(part => part?.type === 'image_url')) return messages;
  const next = messages.slice();
  next[index] = {
    ...message,
    content: [...parts.filter(part => part?.type === 'text'), { type: 'image_url', image_url: { url: dataUrl } }]
  };
  return next;
}

export function createComponent(api, settings = null) {
  return {
    name: 'AiEditTab',
    props: {
      form: { type: Object, required: true },
      original: { type: Object, default: null },
      characterId: { type: String, default: '' },
      lorebook: { type: Object, default: null },
      setLorebook: { type: Function, default: null },
      reasoningMode: { type: String, default: 'streaming' },
      avatarUrl: { type: String, default: '' }
    },
    data() {
      return {
        loading: true,
        running: false,
        sending: false,
        error: '',
        conversation: [],
        timeline: [],
        sources: [],
        prompt: '',
        promptSettings: '',
        input: '',
        showAvatar: true,
        vision: false,
        bookOverride: undefined,
        picking: false,
        referencesOpen: false,
        pastingText: false,
        pastedLabel: '',
        pastedText: '',
        controller: null,
        saveQueue: Promise.resolve(),
        loadedCharacterId: null,
        loadToken: 0,
      };
    },
    computed: {
      canSend() {
        return !this.running && !this.sending && !this.loading && !this.picking && String(this.input ?? '').trim().length > 0;
      },
      canResume() {
        if (this.running || this.sending || this.loading || this.picking || this.conversation.length === 0) return false;
        const last = this.conversation[this.conversation.length - 1];
        return last?.role !== 'assistant';
      },
      canSubmit() {
        return this.running || this.canSend || this.canResume;
      },
      canAddPastedText() {
        return !this.running && !this.loading && !this.picking && String(this.pastedText ?? '').trim().length > 0;
      },
      currentChat() {
        try {
          const chat = api.chat.get();
          if (!chat || chat.draft || !chat.name) return null;
          return chat;
        } catch {
          return null;
        }
      },
      canIncludeCurrentChat() {
        const chat = this.currentChat;
        return Boolean(chat && String(chat.characterId) === String(this.characterId));
      },
      sourceCount() {
        return this.sources.length;
      },
      settingsValues() {
        return settings?.applied ?? DEFAULT_SETTINGS;
      },
      promptSettingsKey() {
        const values = this.settingsValues;
        return JSON.stringify({
          extraInstructions: String(values.extraInstructions ?? ''),
          writable: values.writable ?? null
        });
      }
    },
    watch: {
      promptSettingsKey() {
        if (this.running) return;
        this.prompt = '';
      },
      characterId(value) {
        const next = String(value || '');
        if (next && next !== this.loadedCharacterId) this.loadState();
      },
      lorebook() {
        this.bookOverride = undefined;
      },
      error() {
        this.scrollChat(true);
      },
      'timeline.length'() {
        this.scrollChat();
      }
    },
    mounted() {
      this.loadState();
    },
    beforeUnmount() {
      this.stopEdit();
      if (this.loadedCharacterId) this.saveState();
    },
    methods: {
      currentBook() {
        return this.bookOverride !== undefined ? this.bookOverride : this.lorebook;
      },
      isEditedCharacter(id) {
        return String(id ?? '') === String(this.characterId ?? '');
      },
      setBook(value) {
        this.bookOverride = value;
        if (typeof this.setLorebook === 'function') this.setLorebook(value);
      },
      workspace() {
        return {
          form: this.form,
          getLorebook: () => this.currentBook(),
          setLorebook: value => this.setBook(value),
          sources: this.sources,
          writable: this.settingsValues.writable
        };
      },
      async loadState() {
        const token = ++this.loadToken;
        this.stopEdit();
        this.loading = true;
        this.error = '';
        this.conversation = [];
        this.timeline = [];
        this.sources = [];
        this.prompt = '';
        this.promptSettings = '';
        this.input = '';
        this.bookOverride = undefined;
        this.referencesOpen = false;
        this.pastingText = false;
        this.pastedLabel = '';
        this.pastedText = '';
        this.loadedCharacterId = null;
        const characterId = String(this.characterId || '');
        if (!characterId) {
          this.loading = false;
          return;
        }
        try {
          const stored = await api.storage.getCharacter(characterId);
          if (token !== this.loadToken) return;
          const saved = stored?.aiedit;
          this.showAvatar = this.settingsValues.avatarDefault !== 'off';
          if (isObject(saved)) {
            this.sources = normalizeSources(saved.sources)
              .filter(source => source.kind === 'plaintext' || source.chatName || !this.isEditedCharacter(source.characterId));
            this.conversation = Array.isArray(saved.conversation) ? saved.conversation.filter(isObject) : [];
            if (typeof saved.showAvatar === 'boolean') this.showAvatar = saved.showAvatar;
            this.prompt = this.conversation.length > 0 && typeof saved.prompt === 'string' ? saved.prompt : '';
            this.promptSettings = this.prompt ? String(saved.promptSettings ?? '') : '';
            if (this.prompt && this.promptSettings !== this.promptSettingsKey) {
              this.prompt = '';
              this.promptSettings = '';
            }
          }
          this.loadedCharacterId = characterId;
          this.timeline = timelineFromConversation(this.conversation);
          this.scrollChat(true);
        } catch (error) {
          if (token === this.loadToken) this.error = error.message;
        } finally {
          if (token === this.loadToken) this.loading = false;
        }
      },
      saveState(characterId = this.loadedCharacterId, options = {}) {
        const target = String(characterId || '');
        if (!target) return Promise.resolve();
        const value = {
          version: 1,
          conversation: storedConversation(options.conversation ?? this.conversation, this.settingsValues.toolResultChars),
          sources: options.sources ?? this.sources,
          showAvatar: options.showAvatar ?? this.showAvatar,
          prompt: options.prompt ?? this.prompt,
          promptSettings: options.promptSettings ?? this.promptSettings
        };
        const run = this.saveQueue
          .catch(() => {})
          .then(async () => {
            const settings = await api.storage.getCharacter(target);
            await api.storage.setCharacter(target, { ...settings, aiedit: value });
          })
          .catch(error => {
            this.error = error.message;
          });
        this.saveQueue = run;
        return run;
      },
      async loadVision() {
        try {
          const support = await api.providers.visionSupport('aiedit');
          this.vision = support?.vision === true;
        } catch {
          this.vision = false;
        }
      },
      scrollChat(force = false) {
        const element = this.$refs?.chatLog;
        if (!element) return;
        const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
        if (!force && !nearBottom) return;
        this.$nextTick(() => {
          element.scrollTop = element.scrollHeight;
        });
      },
      renderMarkdown(text) {
        return api.ui.renderMarkdown(text);
      },
      argumentsPreview(value) {
        const raw = String(value ?? '').trim();
        if (!raw) return '';
        let values;
        try {
          const parsed = JSON.parse(raw);
          values = isObject(parsed) ? Object.values(parsed) : [parsed];
        } catch {
          values = [raw];
        }
        const text = values
          .filter(item => item !== undefined && item !== null)
          .map(item => (typeof item === 'string' ? item : JSON.stringify(item)).replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .join(', ');
        if (!text) return '';
        return text.length > 50 ? `${text.slice(0, 50)}...` : text;
      },
      appendLive(type, text) {
        if (!text) return;
        const list = this.timeline;
        const last = list[list.length - 1];
        if (last && last.type === type) {
          last.text += text;
          return;
        }
        const item = { type, text };
        if (type === 'reasoning') item.open = true;
        list.push(item);
      },
      reasoningExpanded(item) {
        return this.reasoningMode === 'always' || item?.open === true;
      },
      async userContent(text) {
        if (this.conversation.length > 0 || !this.showAvatar || !this.avatarUrl || !this.vision) return text;
        const dataUrl = await imageDataUrl(this.avatarUrl);
        if (!dataUrl) return text;
        return [
          { type: 'text', text },
          { type: 'image_url', image_url: { url: dataUrl } }
        ];
      },
      async send() {
        if (!this.canSend) return;
        if (api.activity.isBusy() && !this.running) {
          this.error = 'Another action is running.';
          return;
        }
        const text = String(this.input ?? '').trim();
        if (!text) return;
        const token = this.loadToken;
        const history = this.conversation;
        this.error = '';
        this.input = '';
        this.sending = true;
        const start = history.length;
        try {
          if (this.showAvatar && this.avatarUrl) await this.loadVision();
          if (token !== this.loadToken || this.conversation !== history) return;
          const content = await this.userContent(text);
          if (token !== this.loadToken || this.conversation !== history) return;
          history.push({ role: 'user', content });
          this.timeline = timelineFromConversation(this.conversation);
          this.scrollChat(true);
          await this.saveState();
          if (token !== this.loadToken || this.conversation !== history) return;
          const outcome = await this.runTurn();
          if (outcome?.failed && !outcome.aborted && this.conversation === history && history.length === start + 1) {
            history.splice(start);
            this.timeline = timelineFromConversation(this.conversation);
            const current = String(this.input ?? '');
            this.input = current.trim() ? `${text}\n\n${current}` : text;
            await this.saveState();
            this.scrollChat(true);
          }
        } finally {
          this.sending = false;
        }
      },
      submit() {
        if (this.running || this.sending) return;
        if (this.canSend) return this.send();
        if (this.canResume) return this.runTurn();
      },
      composerEnter(event) {
        event.preventDefault();
        this.submit();
      },
      async clearConversation() {
        if (this.running || this.picking || this.conversation.length === 0) return;
        if (!window.confirm('Clear this AI edit conversation?')) return;
        this.conversation = [];
        this.timeline = [];
        this.prompt = '';
        this.promptSettings = '';
        this.input = '';
        this.error = '';
        this.showAvatar = this.settingsValues.avatarDefault !== 'off';
        await this.saveState();
      },
      stopEdit() {
        this.controller?.abort();
      },
      async runTurn() {
        if (this.running || this.conversation.length === 0) return { failed: false, aborted: false };
        if (api.activity.isBusy()) {
          this.error = 'Another action is running.';
          return { failed: false, aborted: false };
        }
        this.running = true;
        this.error = '';
        const runCharacterId = this.loadedCharacterId || String(this.characterId || '');
        const runConversation = this.conversation;
        const runSources = this.sources;
        const runShowAvatar = this.showAvatar;
        const values = this.settingsValues;
        const maxRounds = Math.max(1, Math.floor(Number(values.maxToolRounds) || 1));
        const promptKey = this.promptSettingsKey;
        // Settings changed, so discard the cached system prompt; the next request rebuilds it and later requests reuse the new prefix.
        if (this.prompt && this.promptSettings !== promptKey) {
          this.prompt = '';
          this.promptSettings = '';
        }
        let runPrompt = this.prompt;
        let runPromptSettings = this.promptSettings;
        const controller = new AbortController();
        this.controller = controller;
        let callCounter = 0;
        let failed = false;
        const avatar = Boolean(runShowAvatar && this.avatarUrl && this.vision);
        const initialImage = avatar ? await imageDataUrl(this.avatarUrl) : '';
        api.activity.begin(ACTIVITY, { slow: true });
        const removeCancel = api.activity.registerCancel(() => controller.abort());
        const tools = toolDefinitions();
        const runTool = call => {
          if (call.executed) return;
          call.executed = true;
          let result = '';
          try {
            const args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
            result = executeTool(call.name, args, this.workspace()).result;
          } catch (error) {
            result = `Error: ${error?.message || 'Tool failed'}`;
          }
          call.result = result;
          if (call.itemIndex >= 0) {
            const item = this.timeline[call.itemIndex];
            if (item) {
              item.result = result;
              item.status = result.startsWith('Error:') ? 'Failed' : 'Done';
            }
          }
        };
        const runReadyTool = call => {
          // Run the tool mid-stream once its arguments parse, instead of waiting for the response to finish.
          if (call.executed || !call.name) return;
          const raw = call.arguments.trim();
          if (!raw) return;
          try {
            JSON.parse(raw);
          } catch {
            return;
          }
          runTool(call);
        };
        try {
          let rounds = 0;
          while (!controller.signal.aborted) {
            rounds += 1;
            if (rounds > maxRounds) {
              this.error = 'Tool call limit reached.';
              break;
            }
            if (String(this.loadedCharacterId || this.characterId || '') !== runCharacterId) break;
            const pending = new Map();
            let roundText = '';
            let roundReasoning = '';
            if (!this.prompt) {
              // Freeze the system prompt for the whole conversation so the request prefix stays byte identical across rounds and turns.
              this.prompt = systemPrompt(this.workspace(), { avatar, extraInstructions: values.extraInstructions });
              this.promptSettings = promptKey;
            }
            runPrompt = this.prompt;
            runPromptSettings = this.promptSettings;
            const messages = withInitialImage([
              { role: 'system', content: this.prompt },
              ...requestMessages(this.conversation, values.toolResultChars)
            ], initialImage);
            const commitExecuted = () => {
              if (this.conversation !== runConversation) return;
              const calls = [...pending.values()]
                .filter(call => call.name && call.executed)
                .sort((left, right) => left.index - right.index);
              if (calls.length === 0) return;
              for (const call of calls) {
                if (!call.id) call.id = `call-${Date.now()}-${++callCounter}`;
              }
              const assistant = { role: 'assistant', content: roundText || null };
              if (roundReasoning.trim()) assistant.reasoning_content = roundReasoning;
              assistant.tool_calls = calls.map(call => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments || '{}' }
              }));
              this.conversation.push(assistant);
              for (const call of calls) {
                this.conversation.push({ role: 'tool', tool_call_id: call.id, content: call.result });
              }
              this.timeline = timelineFromConversation(this.conversation);
            };
            try {
              await api.generate.stream(messages, {
                signal: controller.signal,
                tools,
                llmRequestType: 'aiedit',
                onEvent: event => {
                  if (controller.signal.aborted || this.conversation !== runConversation) return;
                  if (event.type === 'delta') {
                    roundText += event.text;
                    this.appendLive('text', event.text);
                    this.scrollChat();
                    return;
                  }
                  if (event.type === 'reasoning') {
                    roundReasoning += event.text;
                    this.appendLive('reasoning', event.text);
                    this.scrollChat();
                    return;
                  }
                  if (event.type === 'tool_call') {
                    const index = Number.isInteger(event.index) ? event.index : 0;
                    let call = pending.get(index);
                    if (!call) {
                      call = { index, id: '', name: '', arguments: '', executed: false, result: '', itemIndex: -1 };
                      pending.set(index, call);
                    }
                    if (typeof event.id === 'string' && event.id) call.id = event.id;
                    if (typeof event.name === 'string' && event.name) call.name = event.name;
                    if (typeof event.argumentsDelta === 'string') call.arguments += event.argumentsDelta;
                    if (call.itemIndex < 0) {
                      call.itemIndex = this.timeline.length;
                      this.timeline.push({ type: 'tool', callId: call.id, name: call.name, arguments: call.arguments, result: '', status: 'Running' });
                    } else {
                      const item = this.timeline[call.itemIndex];
                      if (item) {
                        item.callId = call.id;
                        item.name = call.name;
                        item.arguments = call.arguments;
                      }
                    }
                    runReadyTool(call);
                    this.scrollChat();
                    return;
                  }
                  if (event.type === 'error') throw new Error(event.error || 'Generation failed');
                }
              });
            } catch (error) {
              // Commit already executed calls on abort or error so the turn still explains its edits; unexecuted calls are dropped.
              commitExecuted();
              throw error;
            }
            if (controller.signal.aborted) {
              commitExecuted();
              break;
            }
            if (String(this.loadedCharacterId || this.characterId || '') !== runCharacterId) break;

            const calls = [...pending.values()]
              .filter(call => call.name)
              .sort((left, right) => left.index - right.index);
            for (const call of calls) {
              if (!call.id) call.id = `call-${Date.now()}-${++callCounter}`;
              runTool(call);
            }
            const assistant = { role: 'assistant', content: roundText || (calls.length ? null : '') };
            if (roundReasoning.trim()) assistant.reasoning_content = roundReasoning;
            if (calls.length) {
              assistant.tool_calls = calls.map(call => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments || '{}' }
              }));
            }
            if (roundText || roundReasoning || calls.length) this.conversation.push(assistant);
            for (const call of calls) {
              this.conversation.push({ role: 'tool', tool_call_id: call.id, content: call.result });
            }
            this.timeline = timelineFromConversation(this.conversation);
            if (calls.length === 0) break;
            this.scrollChat();
          }
        } catch (error) {
          if (!controller.signal.aborted && error?.name !== 'AbortError') {
            this.error = error?.message || 'AI edit failed';
            failed = true;
          }
        } finally {
          removeCancel();
          api.activity.end(ACTIVITY);
          this.running = false;
          this.controller = null;
          if (this.conversation === runConversation) this.timeline = timelineFromConversation(this.conversation);
          await this.saveState(runCharacterId, {
            conversation: runConversation,
            sources: runSources,
            showAvatar: runShowAvatar,
            prompt: runPrompt,
            promptSettings: runPromptSettings
          });
          this.scrollChat();
        }
        return { failed, aborted: controller.signal.aborted };
      },
      async openPicker(includeCharacters = true) {
        if (this.running || this.loading || this.picking) return;
        const token = this.loadToken;
        this.picking = true;
        this.error = '';
        try {
          const selection = await api.characters.pickChat();
          if (token !== this.loadToken) return;
          if (!selection?.character || !selection?.chat) return;
          const target = this.chatTarget(selection.chat, selection.character.id);
          if (!includeCharacters) {
            const source = await this.buildSourceFromChat({
              chatCharacterId: target.chatCharacterId,
              chatName: target.chatName,
              character: selection.character,
              owner: target.owner,
              includeCharacters: false
            });
            if (!source) return;
          } else {
            await this.addChatWithCharacters({
              chatCharacterId: target.chatCharacterId,
              chatName: target.chatName,
              character: selection.character,
              owner: target.owner
            });
            if (token !== this.loadToken) return;
          }
          await this.saveState();
        } catch (error) {
          this.error = error.message;
        } finally {
          this.picking = false;
        }
      },
      chatTarget(chat, fallbackCharacterId = '') {
        const source = chat?.groupRef || chat?.groupSource;
        if (source?.characterId && source?.chatName) {
          return {
            chatCharacterId: source.characterId,
            chatName: source.chatName,
            owner: {
              id: source.characterId,
              name: source.characterName || source.characterId
            }
          };
        }
        return {
          chatCharacterId: chat?.characterId || fallbackCharacterId || '',
          chatName: chat?.name || '',
          owner: null
        };
      },
      async addChatWithCharacters(options) {
        const token = this.loadToken;
        const owner = options.owner || {
          id: options.character?.id || options.chatCharacterId,
          name: options.character?.name || options.chatCharacterId
        };
        const data = options.chatData ?? await api.characters.chat(options.chatCharacterId, options.chatName);
        if (token !== this.loadToken) return;
        const participants = options.participants ?? chatParticipants(data, owner);
        const source = await this.buildSourceFromChat({
          chatCharacterId: options.chatCharacterId,
          chatName: options.chatName,
          character: options.character,
          chatData: data,
          owner,
          participants,
          includeCharacters: false
        });
        if (!source) return;
        const cards = await Promise.all(participants
          .filter(participant => !this.isEditedCharacter(participant.id))
          .map(async participant => {
            try {
              const result = await api.characters.get(participant.id);
              return result?.character ?? null;
            } catch {
              return null;
            }
          }));
        if (token !== this.loadToken) return;
        for (const card of cards) {
          if (card) this.upsertCharacterSource(card);
        }
      },
      upsertCharacterSource(character) {
        if (this.isEditedCharacter(character?.id)) return null;
        const key = sourceKey(character.id, '');
        const existing = this.sources.find(source => source.key === key);
        const source = buildCharacterSource({
          character,
          path: existing?.path || '',
          label: existing?.label || ''
        });
        this.sources = existing
          ? this.sources.map(item => item === existing ? source : item)
          : [...this.sources, source];
        this.prompt = '';
        return source;
      },
      async attachAnotherCharacter() {
        if (this.running || this.loading || this.picking) return;
        const token = this.loadToken;
        this.picking = true;
        this.error = '';
        try {
          const selection = await api.characters.pickCharacter({ excludeCharacterId: this.characterId });
          if (token !== this.loadToken) return;
          if (!selection?.character) return;
          if (this.isEditedCharacter(selection.character.id)) return;
          const data = await api.characters.get(selection.character.id);
          if (token !== this.loadToken) return;
          if (!data?.character) throw new Error('Character not found');
          this.upsertCharacterSource(data.character);
          await this.saveState();
        } catch (error) {
          this.error = error.message;
        } finally {
          this.picking = false;
        }
      },
      async attachCurrentChat() {
        if (this.running || this.picking || this.loading || !this.canIncludeCurrentChat) return;
        const chat = this.currentChat;
        if (!chat) return;
        const token = this.loadToken;
        this.error = '';
        try {
          const target = this.chatTarget(chat);
          await this.addChatWithCharacters({
            chatCharacterId: target.chatCharacterId,
            chatName: target.chatName,
            character: { id: chat.characterId, name: chat.characterName || this.form.name || '' },
            owner: target.owner
          });
          if (token !== this.loadToken) return;
          await this.saveState();
        } catch (error) {
          this.error = error.message;
        }
      },
      chooseTextFile() {
        if (this.running || this.loading || this.picking) return;
        this.$refs?.textFileInput?.click();
      },
      async attachTextFiles(event) {
        const input = event?.target;
        const files = Array.from(input?.files || []);
        if (input) input.value = '';
        if (!files.length || this.running || this.loading || this.picking) return;
        const token = this.loadToken;
        this.picking = true;
        this.error = '';
        try {
          const contents = [];
          for (const file of files) {
            contents.push({ fileName: file.name, content: await file.text() });
            if (token !== this.loadToken) return;
          }
          const next = [...this.sources];
          for (const item of contents) {
            try {
              next.push(buildTextSource({
                content: item.content,
                fileName: item.fileName,
                maxChars: this.settingsValues.sourceChars,
                sources: next
              }));
            } catch (error) {
              throw new Error(`${item.fileName || 'Text'}: ${error.message}`);
            }
          }
          this.sources = next;
          this.prompt = '';
          await this.saveState();
        } catch (error) {
          this.error = error.message;
        } finally {
          this.picking = false;
        }
      },
      openPasteText() {
        if (this.running || this.loading || this.picking) return;
        this.error = '';
        this.pastingText = true;
        if (typeof this.$nextTick === 'function') {
          this.$nextTick(() => this.$refs?.pasteTextInput?.focus());
        }
      },
      cancelPastedText() {
        this.pastingText = false;
        this.pastedLabel = '';
        this.pastedText = '';
      },
      async addPastedText() {
        if (!this.canAddPastedText) return;
        this.error = '';
        try {
          const source = buildTextSource({
            content: this.pastedText,
            label: String(this.pastedLabel ?? '').trim() || 'Pasted text',
            fileName: 'text.txt',
            maxChars: this.settingsValues.sourceChars,
            sources: this.sources
          });
          this.sources = [...this.sources, source];
          this.prompt = '';
          this.cancelPastedText();
          await this.saveState();
        } catch (error) {
          this.error = error.message;
        }
      },
      stripText(value) {
        try {
          return api.tools.stripInline(String(value ?? ''));
        } catch {
          return String(value ?? '');
        }
      },
      async buildSourceFromChat(options) {
        const token = this.loadToken;
        const includeCharacters = options.includeCharacters !== false;
        const data = options.chatData ?? await api.characters.chat(options.chatCharacterId, options.chatName);
        if (token !== this.loadToken) return null;
        const owner = options.owner || {
          id: options.character?.id || options.chatCharacterId || '',
          name: options.character?.name || ''
        };
        const participants = options.participants ?? chatParticipants(data, owner);
        const cards = new Map();
        if (includeCharacters) {
          await Promise.all(participants.map(async participant => {
            try {
              const result = await api.characters.get(participant.id);
              if (result?.character) cards.set(String(participant.id), result.character);
            } catch {}
          }));
          if (token !== this.loadToken) return null;
        }
        const key = sourceKey(String(owner.id || options.chatCharacterId || ''), options.chatName);
        const existing = this.sources.find(source => source.key === key);
        const path = existing?.path || sourcePathForCharacter(owner.id, owner.name);
        const chatFile = existing?.chatFile || nextChatFile(path, this.sources);
        const source = buildSource({
          chat: data,
          chatName: options.chatName,
          chatCharacterId: options.chatCharacterId,
          owner,
          cards,
          includeCharacters,
          path,
          chatFile,
          maxChars: this.settingsValues.sourceChars,
          label: existing?.label || '',
          userName: api.chat.get()?.userName || '',
          strip: value => this.stripText(value)
        });
        this.sources = existing
          ? this.sources.map(item => item === existing ? source : item)
          : [...this.sources, source];
        this.prompt = '';
        return source;
      },
      sourceMeta(source) {
        if (source.kind === 'plaintext') {
          const keys = Object.keys(source.files ?? {});
          const file = source.fileName || keys[0] || 'text.txt';
          const content = String(source.files?.[file] ?? '');
          const omitted = source.omittedChars ? `, ${source.omittedChars} characters omitted` : '';
          return `${file} · ${content.length} characters${omitted}`;
        }
        if (!source.chatName) return 'Character card';
        const omitted = source.omitted ? `, ${source.omitted} older lines omitted` : '';
        return `${source.chatFile || 'chat.txt'} · ${source.chatName} · ${source.messageCount} messages${omitted}`;
      },
      async refreshSource(source) {
        if (this.running) return;
        const token = this.loadToken;
        this.error = '';
        try {
          if (!source.chatName) {
            const data = await api.characters.get(source.characterId);
            if (token !== this.loadToken) return;
            if (!data?.character) throw new Error('Character not found');
            this.upsertCharacterSource(data.character);
          } else {
            await this.buildSourceFromChat({
              chatCharacterId: source.chatCharacterId || source.characterId,
              chatName: source.chatName,
              character: { id: source.chatCharacterId || source.characterId, name: source.characterName },
              includeCharacters: source.includeCharacters !== false
            });
            if (token !== this.loadToken) return;
          }
          await this.saveState();
        } catch (error) {
          this.error = error.message;
        }
      },
      async removeSource(source) {
        if (this.running) return;
        this.sources = this.sources.filter(item => item !== source);
        this.prompt = '';
        await this.saveState();
      }
    },
    template: `
      <div class="ai-edit">
        <section class="ai-edit-main">
          <icon-button
            :label="referencesOpen ? 'Close references' : 'References'"
            class="is-bordered ai-edit-references-button"
            :class="{ active: referencesOpen }"
            :aria-expanded="referencesOpen"
            @click="referencesOpen = !referencesOpen"
          >
            <span v-if="referencesOpen" class="icon icon-close" aria-hidden="true"></span>
            <span v-else class="icon icon-ai-references" aria-hidden="true"></span>
          </icon-button>
          <div ref="chatLog" class="ai-edit-messages">
            <p v-if="loading" class="muted ai-edit-welcome">Loading conversation...</p>
            <p v-else-if="!timeline.length" class="muted ai-edit-welcome">Ask the model to fill the card. It can read attached chats and edit the card directly.</p>
            <template v-for="(item, index) in timeline" :key="index">
              <article v-if="item.type === 'user'" class="ai-edit-message ai-edit-user">
                <div class="ai-edit-role">You</div>
                <pre class="ai-edit-user-text">{{ item.text }}</pre>
              </article>
              <article v-else-if="item.type === 'text'" class="ai-edit-message ai-edit-assistant">
                <div class="ai-edit-role">Model</div>
                <div class="markdown-content" v-html="renderMarkdown(item.text)"></div>
              </article>
              <template v-else-if="item.type === 'reasoning'">
                <details v-if="reasoningMode !== 'hidden'" :open="reasoningExpanded(item)" class="ai-edit-message ai-edit-reasoning">
                  <summary>Reasoning</summary>
                  <div class="markdown-content reasoning-body" v-html="renderMarkdown(item.text)"></div>
                </details>
              </template>
              <details v-else class="ai-tool" :class="{ 'tool-error': item.status === 'Failed' }">
                <summary>
                  <span class="ai-tool-name">{{ item.name || 'Tool' }}</span>
                  <span v-if="argumentsPreview(item.arguments)" class="ai-tool-preview">{{ argumentsPreview(item.arguments) }}</span>
                  <span class="ai-tool-status">{{ item.status }}</span>
                </summary>
                <div class="ai-tool-body">
                  <div class="ai-tool-label">Arguments</div>
                  <pre class="ai-tool-code">{{ item.arguments || '{}' }}</pre>
                  <div class="ai-tool-label">Result</div>
                  <pre class="ai-tool-code">{{ item.result || '' }}</pre>
                </div>
              </details>
            </template>
            <p v-if="error" class="error ai-edit-error">{{ error }}</p>
          </div>
          <aside v-if="referencesOpen" class="ui-card ai-edit-references" aria-label="References">
            <header class="ai-edit-sources-head">
              <span class="ai-edit-title">References</span>
              <span class="muted">{{ sourceCount }}</span>
            </header>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="running || loading || picking || !canIncludeCurrentChat" :title="canIncludeCurrentChat ? 'Attach the open chat of this character' : 'Open a saved chat for this character first'" @click="attachCurrentChat">Attach current chat</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="running || loading || picking" @click="attachAnotherCharacter">Attach another character...</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="running || loading || picking" @click="openPicker(false)">Attach another chat...</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="running || loading || picking" @click="openPicker(true)">Attach another chat with characters...</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="running || loading || picking" @click="chooseTextFile">Attach text file...</button>
            <button type="button" class="btn btn-secondary btn-sm" :disabled="running || loading || picking" @click="openPasteText">Paste text...</button>
            <input ref="textFileInput" class="hidden" type="file" accept=".txt,.md,.markdown,.text,.log,.csv,.json,text/*" multiple @change="attachTextFiles">
            <form v-if="pastingText" class="ai-edit-paste" @submit.prevent="addPastedText">
              <input v-model="pastedLabel" type="text" placeholder="Label (optional)" aria-label="Plain text label">
              <textarea ref="pasteTextInput" v-model="pastedText" rows="5" placeholder="Paste plain text here..." aria-label="Plain text"></textarea>
              <div class="ai-edit-paste-actions">
                <button type="button" class="btn btn-ghost btn-sm" @click="cancelPastedText">Cancel</button>
                <button type="submit" class="btn btn-primary btn-sm" :disabled="!canAddPastedText">Add</button>
              </div>
            </form>
            <ul v-if="sources.length" class="ai-edit-source-list">
              <li v-for="source in sources" :key="source.key" class="ai-edit-source">
                <span class="ai-edit-source-text">
                  <span class="ai-edit-source-label">{{ source.label }}</span>
                  <span class="muted ai-edit-source-meta">{{ sourceMeta(source) }}</span>
                </span>
                <icon-button
                  v-if="source.kind !== 'plaintext'"
                  icon="icon-refresh"
                  label="Refresh source"
                  class="is-sm"
                  :disabled="running"
                  @click="refreshSource(source)"
                ></icon-button>
                <icon-button label="Remove source" class="is-sm" :disabled="running" @click="removeSource(source)">&times;</icon-button>
              </li>
            </ul>
            <p v-else class="muted ai-edit-empty-side">Attach a character or chat to let the model read it.</p>
            <label v-if="avatarUrl" class="checkbox ai-edit-option" :title="conversation.length > 0 ? 'Start a new chat to change this' : ''">
              <input v-model="showAvatar" type="checkbox" :disabled="running || conversation.length > 0" @change="saveState()">
              <span>Show the avatar to the model</span>
            </label>
          </aside>
          <form class="composer ai-edit-composer" @submit.prevent="submit">
            <action-input
              v-model="input"
              :disabled="loading || picking"
              placeholder="Describe what should change..."
              aria-label="AI edit message"
              max-height="25dvh"
              @enter="composerEnter"
            >
              <button type="button" class="ai-edit-clear" title="Clear chat" aria-label="Clear chat" :disabled="running || picking || !conversation.length" @click="clearConversation">
                <span class="icon icon-delete" aria-hidden="true"></span>
              </button>
              <button :type="running ? 'button' : 'submit'" class="composer-button" :class="{ stop: running }" :disabled="!canSubmit" :title="running ? 'Stop' : (canResume ? 'Continue' : 'Send')" :aria-label="running ? 'Stop' : (canResume ? 'Continue' : 'Send')" @click="running ? stopEdit() : null">
                <span class="icon icon-send composer-icon" aria-hidden="true"></span>
                <span class="icon icon-stop" aria-hidden="true"></span>
              </button>
            </action-input>
          </form>
        </section>
      </div>
    `
  };
}

export async function setup(api, extension) {
  const { settings, dispose } = await createSettings(api, extension);
  const disposeTab = api.ui.registerCharacterEditTab({
    id: 'aiedit',
    label: 'AI edit',
    shortLabel: 'AI',
    description: 'Revise this card with an AI assistant.',
    icon: 'icon-char-ai',
    component: createComponent(api, settings),
    fill: true,
    order: 100
  });
  return () => {
    disposeTab();
    dispose();
  };
}
