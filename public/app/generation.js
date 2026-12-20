import { api as httpApi, streamGenerate } from '../http.js';
import { MarkdownStreamParser } from '../parser.js';
import { InlineToolRunner, splitTrailingInlineTool, visibleInlineToolText } from '../inline-tools.js';
import { createGenerationState, runGenerationRounds } from '../generation-runner.js';
import { buildGenerationExtra, cleanParts, cloneMessages, isPlainObjectValue, needsStoredParts, withSwipeMessage, applySnapshotExtra } from '../chat-messages.js';
import { lorebookKeywords } from '../lorebook.js';
import { emit as emitExtensionEvent, emitAsync as emitExtensionEventAsync } from '../extension-core/events.js';
import { begin as beginActivity, cancel as cancelExtensionActivity, end as endActivity } from '../extension-core/activity.js';
import { applyMessageFinalizers, collectGenerationOptions, runSwipeHandler, swipeHandlers } from '../extension-core/registry.js';

let streamParser = null;
let streamDisplayRaw = '';
let streamDisplayVisible = '';
let streamDisplayEmitted = 0;
let reasoningParser = null;
let reasoningDisplayRaw = '';
let reasoningDisplayVisible = '';
let reasoningDisplayEmitted = 0;

export const generationMethods = {
  resetStreamState() {
    this.streamingText = '';
    this.streamingReasoning = '';
    this.streamingParts = [];
    this.streamingHasContent = false;
    this.streamingSettled = false;
    this.draftReasoningOpen = false;
    this.draftReasoningOverride = false;
    this.swipeTargetIndex = null;
    this.draftSpeaker = null;
    this.draftStartSpeaker = null;
    streamParser = null;
    streamDisplayRaw = '';
    streamDisplayVisible = '';
    streamDisplayEmitted = 0;
    reasoningParser = null;
    reasoningDisplayRaw = '';
    reasoningDisplayVisible = '';
    reasoningDisplayEmitted = 0;
    this.resetStreamingRenderCache();
  },
  appendStreamingText(text) {
    let part = this.streamingParts[this.streamingParts.length - 1];
    if (part && part.type === 'tool' && !this.inlineToolPartShowsContent(part)) {
      for (let index = this.streamingParts.length - 2; index >= 0; index -= 1) {
        const candidate = this.streamingParts[index];
        if (candidate?.type === 'text') {
          part = candidate;
          break;
        }
        if (candidate?.type === 'tool' && !this.inlineToolPartShowsContent(candidate)) continue;
        break;
      }
    }
    if (!part || part.type !== 'text') {
      let carried = '';
      for (let index = this.streamingParts.length - 1; index >= 0; index -= 1) {
        const candidate = this.streamingParts[index];
        if (candidate?.type !== 'text') continue;
        const split = splitTrailingInlineTool(candidate.text, this.inlineTools);
        if (split.tail) {
          candidate.text = split.text;
          carried = split.tail;
        }
        break;
      }
      part = { type: 'text', text: carried, blocks: [], draft: '' };
      this.streamingParts.push(part);
      streamParser = new MarkdownStreamParser({
        images: this.uiSettings.allowImages,
        html: this.uiSettings.renderChatHtml,
        imageMetadata: this.remoteImageMetadata
      });
      streamDisplayRaw = carried;
      streamDisplayVisible = '';
      streamDisplayEmitted = 0;
    }
    part.text += text;
    streamDisplayRaw += text;
    const visible = visibleInlineToolText(streamDisplayRaw, this.inlineTools);
    if (visible.startsWith(streamDisplayVisible)) {
      const result = streamParser.feed(visible.slice(streamDisplayEmitted));
      if (result.newHtmlLines.length) part.blocks.push(...result.newHtmlLines);
      part.draft = result.currentLineHtml;
    } else {
      streamParser = new MarkdownStreamParser({
        images: this.uiSettings.allowImages,
        html: this.uiSettings.renderChatHtml,
        imageMetadata: this.remoteImageMetadata
      });
      const result = streamParser.feed(visible);
      part.blocks = result.newHtmlLines;
      part.draft = result.currentLineHtml;
    }
    streamDisplayVisible = visible;
    streamDisplayEmitted = visible.length;
    this.streamingText += text;
    if (!this.streamingHasContent) {
      this.streamingHasContent = true;
      if (!this.draftReasoningOverride && this.uiSettings.reasoningMode !== 'always') this.draftReasoningOpen = false;
    }
  },
  startStreamingReasoningPart(block = null) {
    const part = { type: 'reasoning', text: '', blocks: [], draft: '', block };
    this.streamingParts.push(part);
    reasoningParser = new MarkdownStreamParser({
      images: this.uiSettings.allowImages,
      html: this.uiSettings.renderChatHtml,
      imageMetadata: this.remoteImageMetadata
    });
    reasoningDisplayRaw = '';
    reasoningDisplayVisible = '';
    reasoningDisplayEmitted = 0;
    if (!this.draftReasoningOverride) this.draftReasoningOpen = this.uiSettings.reasoningMode !== 'hidden';
    return part;
  },
  appendStreamingReasoning(text, block = null) {
    let part = this.streamingParts[this.streamingParts.length - 1];
    const nextBlock = Number.isInteger(block) ? block : null;
    if (!part || part.type !== 'reasoning' || (nextBlock !== null && part.block !== nextBlock)) {
      part = this.startStreamingReasoningPart(nextBlock);
    }
    part.text += text;
    reasoningDisplayRaw += text;
    const visible = visibleInlineToolText(this.substituteNames(reasoningDisplayRaw), this.inlineTools);
    if (visible.startsWith(reasoningDisplayVisible)) {
      const result = reasoningParser.feed(visible.slice(reasoningDisplayEmitted));
      if (result.newHtmlLines.length) part.blocks.push(...result.newHtmlLines);
      part.draft = result.currentLineHtml;
    } else {
      reasoningParser = new MarkdownStreamParser({
        images: this.uiSettings.allowImages,
        html: this.uiSettings.renderChatHtml,
        imageMetadata: this.remoteImageMetadata
      });
      const result = reasoningParser.feed(visible);
      part.blocks = result.newHtmlLines;
      part.draft = result.currentLineHtml;
    }
    reasoningDisplayVisible = visible;
    reasoningDisplayEmitted = visible.length;
    this.streamingReasoning += text;
  },
  appendStreamingReasoningSignature(signature, block = null) {
    const text = typeof signature === 'string' ? signature : '';
    if (!text) return;
    const nextBlock = Number.isInteger(block) ? block : null;
    const last = this.streamingParts[this.streamingParts.length - 1];
    const part = last && last.type === 'reasoning' && (nextBlock === null || last.block === nextBlock)
      ? last
      : this.startStreamingReasoningPart(nextBlock);
    part.signature = (typeof part.signature === 'string' ? part.signature : '') + text;
  },
  streamingToolPart(part) {
    const item = {
      type: 'tool',
      callId: part.callId || '',
      name: part.name || '',
      arguments: part.arguments || '',
      result: part.result || '',
      display: part.display || '',
      error: part.error || ''
    };
    if (isPlainObjectValue(part.data)) item.data = JSON.parse(JSON.stringify(part.data));
    if (Array.isArray(part.images) && part.images.length > 0) item.images = part.images;
    if (part.hidden === true) item.hidden = true;
    if (part.inline === true) item.inline = true;
    if (part.pending === true) {
      item.pending = true;
      if (typeof part.pendingLabel === 'string') item.pendingLabel = part.pendingLabel;
    }
    return item;
  },
  pushStreamingTool(part) {
    this.streamingParts.push(this.streamingToolPart(part));
    this.scrollMessagesToBottom();
  },
  replaceStreamingTool(callId, part) {
    const item = this.streamingToolPart(part);
    const index = this.streamingParts.findIndex(current => current.type === 'tool' && current.callId === callId);
    if (index === -1) {
      this.streamingParts.push(item);
    } else {
      this.streamingParts.splice(index, 1, item);
    }
    this.scrollMessagesToBottom();
  },
  chatBlockedToast() {
    const blocker = this.chatBlocker;
    if (!blocker) return false;
    this.showToast({ type: 'info', title: blocker.title, message: blocker.message });
    return true;
  },
  chatRequestFailed(message, title = 'Request failed') {
    const text = String(message ?? '').trim();
    if (!text) return;
    this.chatRequestError = { title: String(title || ''), message: text };
    this.scrollMessagesToBottom();
  },
  dismissChatRequestError() {
    this.chatRequestError = null;
  },
  async generateSwipe(index) {
    if (this.isArchivedChat || this.chatConflict || this.isGenerating || this.extensionBusy || this.chatLoading) return;
    if (this.chatBlockedToast()) return;
    if (swipeHandlers.length > 0) {
      const message = this.messages[index];
      if (message) {
        try {
          if (await runSwipeHandler({ index, message })) return;
        } catch (error) {
          this.showError(error.message, 'Swipe failed');
          return;
        }
      }
    }
    this.generateReply({ swipeIndex: index });
  },
  finalizeAssistantMessage(snapshot = this.generationSnapshot(), meta = null, generationExtra = null) {
    if (!snapshot) return false;
    this.dismissChatRequestError();
    const { text, reasoning, startedAt, finishedAt, speaker } = snapshot;
    const extra = buildGenerationExtra(reasoning, meta, generationExtra);
    applySnapshotExtra(extra, snapshot.extra);
    if (Array.isArray(snapshot.parts) && snapshot.parts.length > 0) extra.parts = JSON.parse(JSON.stringify(snapshot.parts));
    else delete extra.parts;
    const info = { send_date: finishedAt, gen_started: startedAt, gen_finished: finishedAt, extra: { ...extra } };
    if (speaker && (speaker.id || speaker.name)) {
      info.extra.speaker = { id: speaker.id || '', name: speaker.name || '' };
    }
    this.messages.push({
      name: speaker?.name || this.selectedCharacter.name,
      is_user: false,
      is_system: false,
      send_date: finishedAt,
      mes: text,
      extra,
      gen_started: startedAt,
      gen_finished: finishedAt,
      swipes: [text],
      swipe_id: 0,
      swipe_info: [info]
    });
    if (this.draftReasoningOverride) this.openReasoning[this.messages.length - 1] = this.draftReasoningOpen;
    else delete this.openReasoning[this.messages.length - 1];
    this.scrollMessagesToBottom();
    return true;
  },
  finalizeSwipeMessage(index, snapshot = this.generationSnapshot(), meta = null, generationExtra = null) {
    if (!snapshot) return false;
    const message = this.messages[index];
    if (!message) return false;
    this.dismissChatRequestError();
    this.messages.splice(index, 1, withSwipeMessage(message, snapshot, meta, generationExtra));
    if (this.draftReasoningOverride) this.openReasoning[index] = this.draftReasoningOpen;
    else delete this.openReasoning[index];
    this.scrollMessagesToBottom();
    return true;
  },
  generationSnapshot() {
    const parts = cleanParts(this.streamingParts);
    const reasoning = parts.filter(part => part.type === 'reasoning').map(part => part.text).join('\n\n').trim();
    const firstSegment = this.streamingSpeakerSegments.find(segment => segment.parts.length > 0);
    const speaker = this.isGroupChat
      ? (firstSegment?.speaker || this.draftStartSpeaker || this.draftSpeaker)
      : (this.draftStartSpeaker || this.draftSpeaker);
    const finalized = applyMessageFinalizers({
      text: parts.filter(part => part.type === 'text').map(part => part.text).join('').trim(),
      parts,
      chat: this.chatInfo(),
      speaker,
      group: this.isGroupChat
    });
    const text = finalized.text;
    const hasTool = finalized.parts.some(part => part.type === 'tool');
    if ((!text && !reasoning && !hasTool) || !this.selectedCharacter) return null;
    const finishedAt = new Date().toISOString();
    return {
      text,
      reasoning,
      parts: needsStoredParts(finalized.parts) ? finalized.parts : [],
      extra: finalized.extra,
      startedAt: this.generationStartedAt || finishedAt,
      finishedAt,
      speaker
    };
  },
  stopGeneration() {
    if (this.generationController) this.generationController.abort();
  },
  submitComposer() {
    if (this.isGenerating) {
      this.stopGeneration();
      return;
    }
    if (this.extensionCanCancel) {
      cancelExtensionActivity();
      return;
    }
    this.sendMessage();
  },
  composerEnter(event) {
    if (window.matchMedia?.('(pointer: coarse)').matches) return;
    event.preventDefault();
    this.sendMessage();
  },
  composerCoreDisabled(item) {
    if (item?.id === 'core.attach-image') return !this.composerCanAttach();
    return this.isGenerating || this.extensionBusy || this.chatLoading || this.chatConflict || this.chatBlocked;
  },
  composerCoreAction(item) {
    if (item?.id === 'core.attach-image') {
      this.pickComposerImages();
      return;
    }
    this.generateSwipe(this.composerActionContext.index);
  },
  async sendMessage() {
    if (this.isArchivedChat || this.isGenerating || this.sendingMessage || this.extensionBusy || this.chatLoading || this.chatConflict) return;
    await this.runExtensionFlushes();
    if (this.isGenerating || this.sendingMessage || this.extensionBusy || this.chatLoading || this.chatConflict) return;
    if (this.chatBlockedToast()) return;
    if (!this.selectedChat || !this.selectedCharacter) return;
    const text = this.draftMessage.trim();
    const hasImages = this.draftImages.length > 0;
    this.error = '';
    if (!text && !hasImages) {
      this.draftMessage = '';
      await this.generateReply({ continuation: this.replyContinuation() });
      return;
    }
    this.sendingMessage = true;
    try {
      let images = [];
      if (hasImages) {
        try {
          images = await this.uploadComposerImages();
        } catch (error) {
          this.chatRequestFailed(error.message, 'Image upload failed');
          return;
        }
      }
      this.draftMessage = '';
      this.followChatEnd = true;
      const message = {
        name: this.activeUserName,
        is_user: true,
        is_system: false,
        send_date: new Date().toISOString(),
        mes: text,
        extra: {}
      };
      if (images.length > 0) message.extra.images = images;
      this.messages.push(message);
      this.dismissChatRequestError();
      this.scrollMessagesToBottom();
      this.$nextTick(() => this.$refs.composerInput?.focus());
      try {
        await this.persistChat(this.messages, { source: 'user-message' });
        this.discardDraftImages();
        emitExtensionEvent('messagesChanged', {
          source: 'user-message',
          messages: cloneMessages(this.messages),
          chat: this.chatInfo()
        });
      } catch (error) {
        if (error.status === 409) {
          this.discardDraftImages();
          return;
        }
        this.messages.pop();
        this.draftMessage = text;
        this.chatRequestFailed(error.message, 'Save failed');
        return;
      }
    } finally {
      this.sendingMessage = false;
    }
    await this.generateReply();
  },
  async generateReply(options = {}) {
    if (!this.selectedCharacter || !this.selectedChat || this.isArchivedChat) return;
    await this.runExtensionFlushes();
    if (!this.selectedCharacter || !this.selectedChat) return;
    this.dismissChatRequestError();
    const swipeIndex = Number.isInteger(options.swipeIndex) ? options.swipeIndex : null;
    const continuation = options.continuation === true && swipeIndex === null;
    this.isGenerating = true;
    if (swipeIndex === null) this.followChatEnd = true;
    beginActivity('generating', { slow: true });
    this.resetStreamState();
    streamParser = null;
    this.draftSpeaker = this.speakerForGeneration(swipeIndex, continuation);
    this.draftStartSpeaker = this.draftSpeaker;
    this.swipeTargetIndex = swipeIndex;
    this.draftStartedAt = swipeIndex === null ? new Date().toISOString() : null;
    this.generationStartedAt = null;
    this.error = '';
    emitExtensionEvent('generationStarted', {
      chat: this.chatInfo(),
      targetIndex: swipeIndex,
      continuation
    });
    const controller = new AbortController();
    this.generationController = controller;
    const generationExtra = {};
    const generationState = createGenerationState();
    let finalized = false;
    let aborted = false;
    let generatedIndex = null;
    let previousSwipeMessage = null;
    let imagesBeforeGeneration = null;
    const inlineRunner = new InlineToolRunner({
      tools: this.runtimeInlineTools,
      chat: this.chatInfo(),
      signal: controller.signal,
      onPart: part => {
        if (part.pending) this.pushStreamingTool(part);
        else this.replaceStreamingTool(part.callId, part);
      },
      onImages: images => generationState.images.push(...images),
      onError: error => {
        if (error?.name !== 'AbortError') this.showError(error.message, 'Inline tool failed');
      }
    });
    const generationMeta = () => {
      const meta = {
        model: generationState.model,
        usage: generationState.usage,
        timings: generationState.timings,
        finishReason: generationState.finishReason,
        logprobs: generationState.logprobs,
        continuation
      };
      if (generationState.usageRounds > 1) {
        meta.usageTotal = generationState.usageTotal;
        meta.startUsage = generationState.startUsage;
      }
      if (generationState.timingRounds > 1) {
        meta.timingsTotal = generationState.timingsTotal;
        meta.startTimings = generationState.startTimings;
      }
      return meta;
    };
    const notifyMessagesChanged = () => {
      emitExtensionEvent('messagesChanged', {
        source: 'assistant-message',
        messages: cloneMessages(this.messages),
        chat: this.chatInfo()
      });
    };
    const finalize = async (snapshot, meta) => {
      if (snapshot) {
        generatedIndex = swipeIndex === null ? this.messages.length : swipeIndex;
        previousSwipeMessage = swipeIndex === null ? null : (cloneMessages([this.messages[swipeIndex]])[0] || null);
        imagesBeforeGeneration = new Set(this.serverImages instanceof Set ? this.serverImages : []);
      }
      const added = snapshot
        ? (swipeIndex === null
          ? this.finalizeAssistantMessage(snapshot, meta, generationExtra)
          : this.finalizeSwipeMessage(swipeIndex, snapshot, meta, generationExtra))
        : false;
      if (snapshot) finalized = true;
      this.resetStreamState();
      this.streamingSettled = true;
      if (added) await this.attachGeneratedImages(swipeIndex === null ? this.messages.length - 1 : swipeIndex, generationState.images);
      return added;
    };
    const discardGeneratedResponse = async () => {
      if (generatedIndex === null) return;
      if (swipeIndex === null) {
        if (this.messages.length > generatedIndex) this.messages.splice(generatedIndex);
      } else if (previousSwipeMessage) {
        this.messages.splice(generatedIndex, 1, previousSwipeMessage);
      }
      const known = imagesBeforeGeneration instanceof Set ? imagesBeforeGeneration : new Set();
      const addedImages = [...(this.serverImages instanceof Set ? this.serverImages : [])]
        .filter(id => !known.has(id));
      for (const id of addedImages) {
        this.serverImages.delete(id);
        if (!this.selectedCharacter) continue;
        try {
          await httpApi.deleteCharacterImage(this.chatImageCharacterId(), id);
        } catch (error) {
          console.error('Failed to remove unsaved generated image', error);
        }
      }
      generatedIndex = null;
      previousSwipeMessage = null;
      imagesBeforeGeneration = null;
      this.refreshChatSummary();
    };
    const handlePersistFailure = async persistError => {
      if (persistError?.status === 409) {
        this.showError(persistError.message, 'Save failed');
        return;
      }
      await discardGeneratedResponse();
      this.chatRequestFailed(persistError.message, 'Save failed');
    };

    if (swipeIndex !== null) {
      if (swipeIndex === this.messages.length - 1) {
        this.followChatEnd = true;
        this.scrollMessagesToBottom();
      } else {
        this.scrollMessageIntoView(swipeIndex);
      }
    }

    try {
      await this.ensureToolsLoaded();
      const toolDefinitions = this.enabledToolDefinitions({
        mode: 'generation',
        chat: this.chatInfo(),
        characterName: this.promptCharacter?.name || this.selectedCharacter?.name || '',
        userName: this.activeUserName
      });
      const toolMap = this.enabledToolMap();
      const end = swipeIndex === null ? this.messages.length : swipeIndex;
      const built = await this.assemblePrompt({
        end,
        mode: 'generation',
        targetIndex: swipeIndex,
        targetMessage: swipeIndex === null ? null : this.messages[swipeIndex],
        continuation,
        generationExtra,
        inputIndexMode: swipeIndex === null ? 'last-user' : 'none'
      });
      generationExtra.lorebookKeywords = lorebookKeywords(built.lorebook);
      const prompt = built.messages;
      const requestOptions = collectGenerationOptions({
        chat: this.chatInfo(),
        mode: 'generation',
        targetIndex: swipeIndex
      });
      requestOptions.llmRequestType = 'chat';
      if (this.isGroupChat) requestOptions.group = true;
      if (toolDefinitions.length > 0) requestOptions.tools = toolDefinitions;
      this.generationStartedAt = new Date().toISOString();

      const conversation = [...prompt];
      await runGenerationRounds({
        conversation,
        requestOptions,
        signal: controller.signal,
        stream: streamGenerate,
        getTool: name => toolMap.get(name),
        chat: this.chatInfo(),
        state: generationState,
        maxRounds: this.uiSettings.maxToolRounds,
        onText: text => {
          this.appendStreamingText(text);
          inlineRunner.push(text);
          emitExtensionEvent('streamDelta', { text });
          this.scrollMessagesToBottom();
        },
        onReasoning: (text, block) => {
          this.appendStreamingReasoning(text, block);
          this.scrollMessagesToBottom();
        },
        onReasoningSignature: (signature, block) => {
          this.appendStreamingReasoningSignature(signature, block);
        },
        onToolPending: part => {
          this.pushStreamingTool(part);
          inlineRunner.markBoundary();
        },
        onToolPart: part => {
          this.replaceStreamingTool(part.callId, part);
          inlineRunner.markBoundary();
        },
        onToolLimit: () => this.showError('Tool call limit reached', 'Generation stopped'),
        onAbort: () => controller.abort()
      });

      await inlineRunner.drain();
      const snapshot = this.generationSnapshot();
      if (!snapshot) {
        const finishReason = generationState.finishReason;
        const empty = new Error(finishReason === 'length'
          ? 'The model used its token limit before producing a visible reply.'
          : 'The model returned an empty reply.');
        empty.title = finishReason === 'length' ? 'Token limit' : 'Empty reply';
        throw empty;
      }
      const added = await finalize(snapshot, generationMeta());
      try {
        await this.persistChat();
      } catch (persistError) {
        await handlePersistFailure(persistError);
        return;
      }
      if (added) notifyMessagesChanged();
      await this.loadChats(this.selectedCharacter);
    } catch (error) {
      aborted = error?.name === 'AbortError';
      const errorTitle = error?.title || 'Backend error';
      await inlineRunner.drain();
      const added = await finalize(finalized ? null : this.generationSnapshot(), generationMeta());
      if (added) {
        try {
          await this.persistChat();
          notifyMessagesChanged();
        } catch (persistError) {
          await handlePersistFailure(persistError);
        }
      }
      if (!aborted) {
        const message = error?.serverMessage || error?.message || '';
        if (added) this.showError(message, errorTitle);
        else this.chatRequestFailed(message, errorTitle);
      }
      if (this.selectedCharacter) {
        try {
          await this.loadChats(this.selectedCharacter);
        } catch {}
      }
    } finally {
      this.isGenerating = false;
      endActivity('generating');
      this.generationController = null;
      this.resetStreamState();
      this.generationStartedAt = null;
      const canceled = aborted || controller.signal.aborted;
      await emitExtensionEventAsync(canceled ? 'generationCanceled' : 'generationFinished', {
        chat: this.chatInfo()
      });
    }
  },
};
