import { api as httpApi, streamGenerate } from '../http.js';
import { InlineToolRunner, splitTrailingInlineTool } from '../inline-tools.js';
import { createGenerationState, runGenerationRounds } from '../generation-runner.js';
import { createCanonicalAssistantMessage, createCanonicalUserMessage, isPlainObjectValue, nextLocalId } from '../chat-messages.js';
import { createCanonicalGeneration } from '../canonical-generation.js';
import { activeSwipeOf, isCanonicalMessage, messageIsUser } from '../message-view.js';
import { nativeToolPart, projectRoundSegmentParts } from '../message-projections.js';
import { appendSwipeToMessage, applyContinuationToolSeed, buildContinuationPromptContext, continuationPrefillMode, continuationSyncTool, continuationToolFallbackEligible, CONTINUATION_SYNC_TOOL_NAME, materializeContinuationSwipe, materializeTokenRerollSwipe } from '../message-operations.js';
import { createMessage } from '../message-schema.js';
import { lorebookKeywords } from '../lorebook.js';
import { emit as emitExtensionEvent, emitAsync as emitExtensionEventAsync } from '../extension-core/events.js';
import { begin as beginActivity, cancel as cancelExtensionActivity, end as endActivity, registerCancel as registerActivityCancel } from '../extension-core/activity.js';
import { applyMessageFinalizers, collectGenerationOptions, runSwipeHandler, swipeHandlers } from '../extension-core/registry.js';
import { runExclusiveChatAction, sessionReadinessError } from './session-lock.js';

function canonicalGenerationExtensions(generationExtra) {
  if (!isPlainObjectValue(generationExtra)) return undefined;
  const extensions = {};
  for (const [key, value] of Object.entries(generationExtra)) {
    if (value === undefined) continue;
    if (key === 'lorebookKeywords' || key === 'promptContext') continue;
    extensions[key] = JSON.parse(JSON.stringify(value));
  }
  return Object.keys(extensions).length > 0 ? extensions : undefined;
}

function parseInlineArguments(value) {
  if (isPlainObjectValue(value)) return JSON.parse(JSON.stringify(value));
  if (typeof value !== 'string') return {};
  try {
    const parsed = JSON.parse(value.trim() || '{}');
    return isPlainObjectValue(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function runCanonicalSnapshotFinalizers(app, generation, speaker, inlineParts = [], generationExtra = null) {
  const parts = [];
  let text = '';
  let generatedText = '';
  const generatedIds = generation?.generatedSegmentIds instanceof Set ? generation.generatedSegmentIds : null;
  for (const round of Array.isArray(generation?.rounds) ? generation.rounds : []) {
    const projected = projectRoundSegmentParts(round, {
      hidden: null,
      skipEmptyReasoning: false,
      skipEmptyText: false
    });
    parts.push(...projected.parts);
    text += projected.text;
    for (const segment of Array.isArray(round.segments) ? round.segments : []) {
      if (segment?.type !== 'text') continue;
      if (!generatedIds || generatedIds.has(segment.id)) {
        generatedText += typeof segment.raw === 'string' ? segment.raw : '';
      }
    }
    for (const tool of Array.isArray(round.tools) ? round.tools : []) {
      parts.push(nativeToolPart(tool, { imageIds: false, stringifyArguments: false, truthyData: true }));
    }
  }
  for (const part of Array.isArray(inlineParts) ? inlineParts : []) {
    if (!part || part.type !== 'tool' || part.pending === true) continue;
    parts.push({
      ...part,
      arguments: typeof part.arguments === 'string' ? part.arguments : JSON.stringify(part.arguments ?? {}),
      result: typeof part.result === 'string' ? part.result : '',
      display: typeof part.display === 'string' ? part.display : '',
      error: typeof part.error === 'string' ? part.error : ''
    });
  }
  const finalized = applyMessageFinalizers({
    text,
    generatedText,
    parts,
    chat: app.chatInfo(),
    speaker: speaker || null,
    group: Boolean(app.isGroupChat),
    generationExtra: isPlainObjectValue(generationExtra) ? generationExtra : null
  });
  return isPlainObjectValue(finalized.extra) ? finalized.extra : null;
}

function generationMetaFor(generationState, continuation) {
  const meta = {
    model: generationState.model,
    usage: generationState.usage,
    timings: generationState.timings,
    finishReason: generationState.finishReason,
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
}

function emptyReplyError(generationState) {
  const finishReason = generationState.finishReason;
  const error = new Error(finishReason === 'length'
    ? 'The model used its token limit before producing a visible reply.'
    : 'The model returned an empty reply.');
  error.title = finishReason === 'length' ? 'Token limit' : 'Empty reply';
  return error;
}

function buildDiagnosticsPayload({ messages, segments, tools, lorebook, userName, characterName, extra = {} }) {
  return {
    messages: JSON.parse(JSON.stringify(messages)),
    segments: JSON.parse(JSON.stringify(Array.isArray(segments) ? segments : [])),
    tools: JSON.parse(JSON.stringify(tools)),
    lorebook: lorebook ? JSON.parse(JSON.stringify(lorebook)) : null,
    lorebookKeywords: lorebook ? lorebookKeywords(lorebook) : [],
    userName,
    characterName,
    ...extra
  };
}

async function uploadGenerationImages(app, canonical, generationState, uploadedIds, errorLabel) {
  const uploadedImageIdsByCallId = new Map();
  for (const image of generationState.images) {
    try {
      const record = await app.uploadMessageImage(image);
      uploadedIds.push(record.id);
      const callId = typeof image.callId === 'string' && image.callId ? image.callId : '';
      canonical.addImage({ ...record, ...(callId ? { callId } : {}) });
      if (callId) {
        if (!uploadedImageIdsByCallId.has(callId)) uploadedImageIdsByCallId.set(callId, []);
        uploadedImageIdsByCallId.get(callId).push(record.id);
      }
    } catch (error) {
      console.error(errorLabel, error);
    }
  }
  return uploadedImageIdsByCallId;
}

function buildInlineResults(inlineParts, uploadedImageIdsByCallId) {
  const inlineResults = [];
  for (const part of inlineParts.values()) {
    if (!part || part.pending) continue;
    const result = {
      name: part.name,
      arguments: parseInlineArguments(part.arguments),
      status: part.error ? 'error' : 'ok'
    };
    if (typeof part.display === 'string' && part.display) result.display = part.display;
    if (part.error) result.error = part.error;
    if (isPlainObjectValue(part.data)) result.data = JSON.parse(JSON.stringify(part.data));
    if (typeof part.callId === 'string' && uploadedImageIdsByCallId.has(part.callId)) {
      result.imageIds = [...uploadedImageIdsByCallId.get(part.callId)];
    }
    inlineResults.push(result);
  }
  return inlineResults;
}

function applySnapshotFinalizers(app, canonical, speaker, inlineParts, generationExtra) {
  const finalizedExtras = runCanonicalSnapshotFinalizers(app, canonical, speaker, inlineParts, generationExtra);
  if (finalizedExtras) {
    for (const [key, value] of Object.entries(finalizedExtras)) {
      if (value === undefined) delete generationExtra[key];
      else generationExtra[key] = value;
    }
  }
  return canonicalGenerationExtensions(generationExtra);
}

async function deleteUploadedImages(app, ids, errorLabel) {
  for (const id of ids) {
    app.serverImages.delete(id);
    if (!app.selectedCharacter) continue;
    try {
      await httpApi.deleteCharacterImage(app.chatImageCharacterId(), id);
    } catch (error) {
      console.error(errorLabel, error);
    }
  }
}

function createGenerationInlineRunner({ app, canonical, tools, controller, generationState, inlineParts, onPart }) {
  const runner = new InlineToolRunner({
    tools,
    chat: app.chatInfo(),
    signal: controller.signal,
    onPart: part => {
      if (part.callId) inlineParts.set(part.callId, part);
      onPart?.(part);
    },
    onImages: images => generationState.images.push(...images),
    onError: error => {
      if (error?.name !== 'AbortError') app.showError(error.message, 'Inline tool failed');
    }
  });
  const seedText = canonical.inlineSeedText();
  if (seedText) runner.push(seedText);
  return runner;
}

function addPendingDiagnostic(app, entry) {
  app.pendingDiagnostics = [...(app.pendingDiagnostics || []), entry];
}

function removePendingDiagnostic(app, ref) {
  if (!ref) return;
  app.pendingDiagnostics = (app.pendingDiagnostics || []).filter(item => item?.ref !== ref);
}

async function finalizeAndQueueSwipe(app, options) {
  const { diagnosticsPayload, messageId, ...swipeOptions } = options;
  const diagnosticsRef = diagnosticsPayload ? nextLocalId('diag') : undefined;
  const swipe = await finalizeCanonicalSwipe(app, {
    ...swipeOptions,
    ...(diagnosticsRef ? { diagnosticsRef } : {})
  });
  if (diagnosticsRef) {
    addPendingDiagnostic(app, {
      ref: diagnosticsRef,
      messageId,
      swipeId: swipe.id,
      payload: diagnosticsPayload
    });
  }
  return { swipe, diagnosticsRef };
}

function createGenerationSession(app, options) {
  const controller = new AbortController();
  app.generationController = controller;
  if (options.signal instanceof AbortSignal) {
    if (options.signal.aborted) controller.abort();
    else options.signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  const removeCancel = options.registerCancel === true
    ? registerActivityCancel(() => controller.abort())
    : null;
  const generationState = createGenerationState();
  const canonical = createCanonicalGeneration({ baseSwipe: options.baseSwipe || null });
  const inlineParts = new Map();
  const inlineRunner = createGenerationInlineRunner({
    app,
    canonical,
    tools: options.tools,
    controller,
    generationState,
    inlineParts,
    onPart: options.onPart
  });
  return { controller, generationState, canonical, inlineParts, inlineRunner, removeCancel };
}

async function streamGenerationSession(app, session, options) {
  try {
    await runCanonicalGenerationRounds(app, {
      canonical: session.canonical,
      inlineRunner: session.inlineRunner,
      conversation: options.conversation,
      requestOptions: options.requestOptions,
      controller: session.controller,
      generationState: session.generationState,
      getTool: options.getTool,
      maxRounds: options.maxRounds,
      hooks: options.hooks
    });
  } finally {
    await session.inlineRunner.drain();
  }
  if (!session.canonical.hasOutput()) throw emptyReplyError(session.generationState);
}

async function finalizeCanonicalSwipe(app, options) {
  const {
    canonical,
    generationState,
    inlineParts,
    generationExtra,
    uploadedIds,
    uploadErrorLabel,
    meta,
    swipeId,
    speaker,
    createdAt,
    startedAt,
    finishedAt,
    tools,
    diagnosticsRef
  } = options;
  canonical.addLogprobTokens(generationState.logprobs);
  const uploadedImageIdsByCallId = await uploadGenerationImages(
    app,
    canonical,
    generationState,
    uploadedIds,
    uploadErrorLabel
  );
  const inlineResults = buildInlineResults(inlineParts, uploadedImageIdsByCallId);
  canonical.setGeneration(meta);
  const extensions = applySnapshotFinalizers(app, canonical, speaker, [...inlineParts.values()], generationExtra);
  return canonical.finalize({
    swipeId,
    ...(speaker ? { speaker } : {}),
    createdAt,
    startedAt,
    finishedAt,
    tools,
    inlineResults,
    ...(diagnosticsRef ? { diagnosticsRef } : {}),
    ...(extensions ? { extensions } : {})
  });
}

function runCanonicalGenerationRounds(app, options) {
  const {
    canonical,
    inlineRunner,
    conversation,
    requestOptions,
    controller,
    generationState,
    getTool,
    maxRounds,
    hooks = {}
  } = options;
  return runGenerationRounds({
    conversation,
    requestOptions,
    signal: controller.signal,
    stream: streamGenerate,
    getTool,
    chat: app.chatInfo(),
    state: generationState,
    inlineRunner,
    maxRounds,
    consumeText: text => canonical.appendText(text),
    onRoundStart: roundIndex => {
      if (roundIndex > 0) canonical.nextRound();
    },
    onText: text => {
      hooks.onTextPrompt?.(text);
      hooks.onTextPushed?.(text);
      emitExtensionEvent('streamDelta', { text });
      app.scrollMessagesToBottom();
    },
    onReasoning: (text, block) => {
      canonical.appendReasoning(text);
      hooks.onReasoning?.(text, block);
      app.scrollMessagesToBottom();
    },
    onReasoningSignature: (signature, block) => {
      canonical.appendReasoningSignature(signature);
      hooks.onReasoningSignature?.(signature, block);
    },
    onToolPending: part => {
      hooks.onToolPending?.(part);
    },
    onToolPart: part => {
      if (part.inline !== true) {
        canonical.addTool({
          callId: part.callId,
          name: part.name,
          arguments: part.arguments,
          result: part.result,
          display: part.display,
          error: part.error,
          data: part.data,
          hidden: part.hidden === true
        });
      }
      hooks.onToolPart?.(part);
      if (hooks.scrollAfterToolPart === true) app.scrollMessagesToBottom();
    },
    onToolLimit: () => app.showError('Tool call limit reached', 'Generation stopped'),
    onAbort: () => controller.abort()
  });
}

async function performGenerateReply(app, options = {}, outcome = { ran: false, canceled: false }) {
  outcome.ran = true;
  app.dismissChatRequestError();
  const swipeIndex = Number.isInteger(options.swipeIndex) ? options.swipeIndex : null;
  const wantsContinuation = options.continuation === true && swipeIndex === null;
  let continuationTargetIndex = null;
  let continuationBaseSwipe = null;
  if (wantsContinuation) {
    let targetIndex = -1;
    for (let index = app.messages.length - 1; index >= 0; index -= 1) {
      const candidate = app.messages[index];
      if (!candidate || isCanonicalMessage(candidate) === false) continue;
      const role = candidate.role;
      if (role === 'system') continue;
      if (app.skippedFromSpeakerFlow(candidate)) continue;
      targetIndex = index;
      break;
    }
    if (targetIndex >= 0) {
      const target = app.messages[targetIndex];
      const active = activeSwipeOf(target);
      if (active && Array.isArray(active.rounds) && active.rounds.length > 0) {
        const roundIndex = active.rounds.length - 1;
        const segmentCount = Array.isArray(active.rounds[roundIndex].segments) ? active.rounds[roundIndex].segments.length : 0;
        const materialized = materializeContinuationSwipe(active, { round: roundIndex, segment: segmentCount }, {
          swipeId: nextLocalId('sw'),
          createdAt: new Date().toISOString(),
          includeParent: true
        });
        continuationBaseSwipe = materialized.swipe;
        continuationTargetIndex = targetIndex;
      }
    }
  }
  const continuation = continuationBaseSwipe !== null;
  const targetSwipeId = continuationBaseSwipe?.id || nextLocalId('sw');
  const newMessageId = nextLocalId('msg');
  app.isGenerating = true;
  if (swipeIndex === null && continuationTargetIndex === null) app.followChatEnd = true;
  beginActivity('generating', { slow: true });
  app.resetStreamState();
  app.swipeTargetIndex = swipeIndex ?? continuationTargetIndex ?? null;
  app.draftSpeaker = continuationBaseSwipe?.speaker
    ? { ...continuationBaseSwipe.speaker }
    : app.speakerForGeneration(swipeIndex, continuation);
  app.draftStartSpeaker = app.draftSpeaker;
  app.draftStartedAt = swipeIndex === null && continuationTargetIndex === null ? new Date().toISOString() : null;
  app.generationStartedAt = null;
  app.error = '';
  emitExtensionEvent('generationStarted', {
    chat: app.chatInfo(),
    targetIndex: swipeIndex ?? continuationTargetIndex,
    continuation
  });
  const generationExtra = {};
  const session = createGenerationSession(app, {
    baseSwipe: continuationBaseSwipe,
    tools: app.runtimeInlineTools,
    onPart: part => {
      if (part.pending) app.pushStreamingTool(part);
      else app.replaceStreamingTool(part.callId, part);
    }
  });
  const { controller, generationState, canonical, inlineParts, inlineRunner } = session;
  let finalized = false;
  let aborted = false;
  let partialAbort = false;
  let generatedIndex = null;
  let previousSwipeMessage = null;
  let imagesBeforeGeneration = null;
  let uploadedImageIds = [];
  let promptDiagnosticsPayload = null;
  let pendingDiagnosticRef = null;
  const notifyMessagesChanged = () => {
    emitExtensionEvent('messagesChanged', {
      source: 'assistant-message',
      messages: app.messages.slice(),
      chat: app.chatInfo()
    });
  };
  const discardGeneratedResponse = async () => {
    if (generatedIndex === null) return;
    if (previousSwipeMessage) app.messages.splice(generatedIndex, 1, previousSwipeMessage);
    else if (app.messages.length > generatedIndex) app.messages.splice(generatedIndex);
    const known = imagesBeforeGeneration instanceof Set ? imagesBeforeGeneration : new Set();
    const addedImages = [...(app.serverImages instanceof Set ? app.serverImages : [])]
      .filter(id => !known.has(id));
    await deleteUploadedImages(app, addedImages, 'Failed to remove unsaved generated image');
    generatedIndex = null;
    previousSwipeMessage = null;
    imagesBeforeGeneration = null;
    if (pendingDiagnosticRef) {
      removePendingDiagnostic(app, pendingDiagnosticRef);
      pendingDiagnosticRef = null;
    }
    app.refreshChatSummary();
  };
  const handlePersistFailure = async persistError => {
    if (persistError?.status === 409) {
      app.showError(persistError.message, 'Save failed');
      return;
    }
    await discardGeneratedResponse();
    app.chatRequestFailed(persistError.message, 'Save failed');
  };
  const finalizeCanonical = async meta => {
    if (finalized) return false;
    if (!canonical.hasOutput()) return false;
    const finishedAt = new Date().toISOString();
    const startedAt = app.generationStartedAt || finishedAt;
    imagesBeforeGeneration = new Set(app.serverImages instanceof Set ? app.serverImages : []);
    uploadedImageIds = [];
    const firstSegment = app.streamingSpeakerSegments.find(segment => segment.parts.length > 0);
    const finalSpeaker = app.isGroupChat
      ? (firstSegment?.speaker || app.draftStartSpeaker || app.draftSpeaker)
      : app.draftSpeaker;
    const messageId = continuationTargetIndex !== null
      ? app.messages[continuationTargetIndex].id
      : (swipeIndex !== null ? app.messages[swipeIndex].id : newMessageId);
    const { swipe, diagnosticsRef } = await finalizeAndQueueSwipe(app, {
      canonical,
      generationState,
      inlineParts,
      generationExtra,
      uploadedIds: uploadedImageIds,
      uploadErrorLabel: 'Failed to attach generated image',
      meta,
      swipeId: targetSwipeId,
      speaker: finalSpeaker,
      createdAt: continuationBaseSwipe?.createdAt || startedAt,
      startedAt,
      finishedAt,
      tools: app.availableTools.filter(tool => tool.inline === true),
      messageId,
      diagnosticsPayload: promptDiagnosticsPayload
    });
    finalized = true;
    pendingDiagnosticRef = diagnosticsRef || null;
    app.dismissChatRequestError();
    if (continuationTargetIndex !== null) {
      generatedIndex = continuationTargetIndex;
      previousSwipeMessage = app.messages[continuationTargetIndex];
      const next = appendSwipeToMessage(app.messages[continuationTargetIndex], swipe);
      app.messages.splice(continuationTargetIndex, 1, next);
    } else if (swipeIndex !== null) {
      generatedIndex = swipeIndex;
      previousSwipeMessage = app.messages[swipeIndex];
      const next = appendSwipeToMessage(app.messages[swipeIndex], swipe);
      app.messages.splice(swipeIndex, 1, next);
    } else {
      generatedIndex = app.messages.length;
      const message = createCanonicalAssistantMessage(swipe, { id: newMessageId });
      app.messages.push(message);
    }
    if (app.draftReasoningOverride) app.openReasoning[generatedIndex] = app.draftReasoningOpen;
    else delete app.openReasoning[generatedIndex];
    app.resetStreamState();
    app.streamingSettled = true;
    app.scrollMessagesToBottom();
    return true;
  };

  if (swipeIndex !== null) {
    if (swipeIndex === app.messages.length - 1) {
      app.followChatEnd = true;
      app.scrollMessagesToBottom();
    } else {
      app.scrollMessageIntoView(swipeIndex);
    }
  }

  try {
    await app.ensureToolsLoaded();
    let promptToolDefinitions = app.enabledToolDefinitions({
      mode: 'generation',
      chat: app.chatInfo(),
      characterName: app.promptCharacter?.name || app.selectedCharacter?.name || '',
      userName: app.activeUserName
    });
    const toolMap = app.enabledToolMap();
    const end = swipeIndex === null ? app.messages.length : swipeIndex;
    const continuationTarget = continuation && continuationTargetIndex !== null
      ? app.messages[continuationTargetIndex]
      : null;
    const continuationPrefill = continuation
      ? continuationPrefillMode(continuationTarget, app.activeProviderPrefillSupport)
      : '';
    const continuationToolWanted = Boolean(continuation && continuationTarget && !continuationPrefill
      && continuationToolFallbackEligible(continuationTarget, {
        uiSettings: app.uiSettings,
        toolsSupported: app.activeProviderSupportsTools
      }));
    const promptOptions = {
      end,
      mode: 'generation',
      targetIndex: swipeIndex,
      targetMessage: swipeIndex === null ? null : app.messages[swipeIndex],
      continuation,
      generationExtra,
      inputIndexMode: swipeIndex === null ? 'last-user' : 'none',
      ...(continuationPrefill ? { prefill: continuationPrefill } : {})
    };
    let built = await app.assemblePrompt({
      ...promptOptions,
      ...(continuationToolWanted ? { skipContinuationPrompt: true } : {})
    });
    let continuationTool = null;
    if (continuationToolWanted) {
      const lifecycle = app.resolveLifecyclePrompt('continue_empty');
      const seeded = applyContinuationToolSeed({
        messages: built.messages,
        segments: built.segments,
        tools: promptToolDefinitions,
        lifecycle,
        reservedToolNames: Array.isArray(app.availableTools) ? app.availableTools.map(tool => tool.name) : []
      });
      if (seeded) {
        built = { ...built, messages: seeded.messages, segments: seeded.segments };
        promptToolDefinitions = seeded.tools;
        continuationTool = seeded;
      } else if (app.effectiveContextDoc && lifecycle.text.trim()) {
        built.appendPrompt([{ role: lifecycle.role, text: lifecycle.text, category: 'continuation' }]);
      }
    }
    if (continuationTool) toolMap.set(CONTINUATION_SYNC_TOOL_NAME, continuationSyncTool(continuationTool.toolResult));
    generationExtra.lorebookKeywords = lorebookKeywords(built.lorebook);
    const prompt = built.messages;
    promptDiagnosticsPayload = buildDiagnosticsPayload({
      messages: built.messages,
      segments: built.segments,
      tools: promptToolDefinitions,
      lorebook: built.lorebook,
      userName: app.activeUserName,
      characterName: app.promptCharacter?.name || app.selectedCharacter?.name || '',
      extra: {
        ...(continuationPrefill ? { prefill: continuationPrefill } : {}),
        ...(continuationTool ? { toolContinuation: true } : {})
      }
    });
    const requestOptions = collectGenerationOptions({
      chat: app.chatInfo(),
      mode: 'generation',
      targetIndex: swipeIndex
    });
    requestOptions.llmRequestType = 'chat';
    if (continuationPrefill) requestOptions.prefill = continuationPrefill;
    if (app.isGroupChat) requestOptions.group = true;
    if (promptToolDefinitions.length > 0) requestOptions.tools = promptToolDefinitions;
    app.generationStartedAt = new Date().toISOString();

    try {
      await streamGenerationSession(app, session, {
        conversation: [...prompt],
        requestOptions,
        getTool: name => toolMap.get(name),
        maxRounds: app.uiSettings.maxToolRounds,
        hooks: {
          onTextPrompt: text => app.appendStreamingText(text),
          onReasoning: (text, block) => app.appendStreamingReasoning(text, block),
          onReasoningSignature: (signature, block) => app.appendStreamingReasoningSignature(signature, block),
          onToolPending: part => app.pushStreamingTool(part),
          onToolPart: part => app.replaceStreamingTool(part.callId, part)
        }
      });
    } catch (error) {
      if (error?.name !== 'AbortError' || !canonical.hasOutput()) throw error;
      partialAbort = true;
    }
    const added = await finalizeCanonical(generationMetaFor(generationState, continuation));
    try {
      await app.persistChat();
    } catch (persistError) {
      await handlePersistFailure(persistError);
      return;
    }
    if (added) notifyMessagesChanged();
    await app.loadChats(app.selectedCharacter);
  } catch (error) {
    aborted = error?.name === 'AbortError';
    const errorTitle = error?.title || 'Backend error';
    await inlineRunner.drain();
    if (!finalized && uploadedImageIds.length > 0) {
      await deleteUploadedImages(app, uploadedImageIds, 'Failed to remove unsaved generated image');
      uploadedImageIds = [];
    }
    if (!aborted) {
      const message = error?.serverMessage || error?.message || '';
      app.chatRequestFailed(message, errorTitle);
    }
    if (app.selectedCharacter) {
      try {
        await app.loadChats(app.selectedCharacter);
      } catch {}
    }
  } finally {
    app.isGenerating = false;
    endActivity('generating');
    app.generationController = null;
    app.resetStreamState();
    app.generationStartedAt = null;
    outcome.canceled = partialAbort || aborted || controller.signal.aborted;
  }
}

async function performContinueMessage(app, index, options = {}, outcome = { ran: true, canceled: false }) {
  if (!Number.isInteger(index) || index < 0 || index >= app.messages.length) {
    throw new Error('Message not found');
  }
  const message = app.messages[index];
  if (!isCanonicalMessage(message)) throw new Error('Message is not in the canonical format');
  const active = activeSwipeOf(message);
  if (!active || !Array.isArray(active.rounds) || active.rounds.length === 0) {
    throw new Error('Message has no swipes to continue');
  }
  const createdAt = new Date().toISOString();
  const swipeId = nextLocalId('sw');
  let childSwipe;
  if (options.tokenReroll) {
    const reroll = options.tokenReroll;
    childSwipe = materializeTokenRerollSwipe(active, {
      roundIndex: reroll.roundIndex,
      segmentIndex: reroll.segmentIndex,
      tokenIndex: reroll.tokenIndex,
      replacementToken: reroll.replacementToken,
      swipeId,
      createdAt,
      includeParent: true
    }).swipe;
  } else {
    const cut = options.cut && typeof options.cut === 'object'
      ? options.cut
      : {
        round: active.rounds.length - 1,
        segment: Array.isArray(active.rounds[active.rounds.length - 1].segments)
          ? active.rounds[active.rounds.length - 1].segments.length
          : 0
      };
    childSwipe = materializeContinuationSwipe(active, cut, {
      swipeId,
      createdAt,
      includeParent: true,
      ...(options.cut && typeof options.cut === 'object' ? { dropCutTools: true } : {})
    }).swipe;
  }
  const targetIsUser = messageIsUser(message);
  const childMessage = createMessage({
    ...message,
    activeSwipeId: childSwipe.id,
    swipes: [...message.swipes, childSwipe]
  });
  const historyMessages = app.messages.map((item, itemIndex) => (itemIndex === index ? childMessage : item));
  const generationExtra = {};
  const context = await buildContinuationPromptContext({
    messages: app.messages,
    targetIndex: index,
    targetMessage: childMessage,
    historyMessages,
    generationExtra,
    prefillSupport: app.activeProviderPrefillSupport,
    uiSettings: app.uiSettings,
    toolsSupported: app.activeProviderSupportsTools,
    reservedToolNames: Array.isArray(app.availableTools) ? app.availableTools.map(tool => tool.name) : [],
    buildMessageContext: (targetIndex, contextOptions) => app.extensionBuildMessageContext(targetIndex, contextOptions),
    resolveLifecyclePrompt: key => app.resolveLifecyclePrompt(key),
    activeInstructTemplate: () => app.extensionActiveInstructTemplate()
  });
  if (!context) throw new Error('Could not build continuation prompt');
  if (isPlainObjectValue(context.generationExtra)) {
    for (const [key, value] of Object.entries(context.generationExtra)) generationExtra[key] = value;
  }
  const textMode = context.promptText !== null && context.promptText !== undefined;
  const useTextContinuation = textMode && context.textContinuation === true;
  const inlineTools = Array.isArray(context.inlineTools) && context.inlineTools.length > 0
    ? context.inlineTools
    : app.runtimeInlineTools;
  const promptMessages = Array.isArray(context.messages) ? context.messages : [];
  const tools = Array.isArray(context.tools) ? context.tools : [];
  const requestOptions = collectGenerationOptions({
    chat: app.chatInfo(),
    mode: 'extension'
  });
  requestOptions.llmRequestType = context.requestType || 'continue';
  if (useTextContinuation) requestOptions.textContinuation = true;
  if (context.prefill) requestOptions.prefill = context.prefill;
  if (tools.length > 0) {
    requestOptions.tools = tools;
    requestOptions.tool_choice = targetIsUser ? 'none' : 'auto';
  }
  let previewId = null;
  let previewCanonical = null;
  const preview = () => {
    if (!previewCanonical) return;
    try {
      const partial = previewCanonical.finalize({
        swipeId: childSwipe.id,
        ...(childSwipe.speaker ? { speaker: childSwipe.speaker } : {}),
        createdAt: childSwipe.createdAt || createdAt,
        startedAt: createdAt,
        finishedAt: new Date().toISOString(),
        tools: inlineTools,
        generation: false
      });
      previewId = app.previewSwipeMessage(index, partial, { openReasoning: true });
    } catch (error) {
      console.error('Failed to show continuation preview', error);
    }
  };
  const clearPreview = () => {
    if (previewId === null) return;
    try {
      app.extensionClearMessagePreview(index, previewId);
    } catch (error) {
      console.error('Failed to clear continuation preview', error);
    }
    previewId = null;
  };
  const session = createGenerationSession(app, {
    baseSwipe: childSwipe,
    tools: inlineTools,
    signal: options.signal,
    registerCancel: true,
    onPart: () => {
      preview();
      app.scrollMessagesToBottom();
    }
  });
  previewCanonical = session.canonical;
  const { controller, generationState, canonical, inlineParts, removeCancel } = session;
  beginActivity('continuation', { slow: true });
  app.isGenerating = true;
  app.streamingSettled = true;
  app.dismissChatRequestError();
  emitExtensionEvent('generationStarted', {
    chat: app.chatInfo(),
    targetIndex: index,
    continuation: true
  });
  let uploadedIds = [];
  let pendingDiagnosticRef = null;
  let partialAbort = false;
  try {
    await app.ensureToolsLoaded();
    const toolMap = app.enabledToolMap();
    const conversation = [...promptMessages];
    const diagnosticsPayload = buildDiagnosticsPayload({
      messages: promptMessages,
      segments: context.segments,
      tools,
      lorebook: context.lorebook,
      userName: typeof context.userName === 'string' ? context.userName : app.activeUserName,
      characterName: typeof context.characterName === 'string'
        ? context.characterName
        : (app.promptCharacter?.name || app.selectedCharacter?.name || ''),
      extra: {
        ...(useTextContinuation ? { textContinuation: true } : {}),
        ...(context.prefill ? { prefill: context.prefill } : {}),
        ...(context.toolContinuation ? { toolContinuation: true } : {})
      }
    });
    if (context.toolContinuation) {
      toolMap.set(CONTINUATION_SYNC_TOOL_NAME, continuationSyncTool(context.toolResult));
    }
    try {
      await streamGenerationSession(app, session, {
        conversation,
        requestOptions,
        getTool: name => toolMap.get(name),
        maxRounds: app.uiSettings.maxToolRounds,
        hooks: {
          onTextPushed: () => preview(),
          onReasoning: () => preview(),
          onToolPart: () => preview(),
          scrollAfterToolPart: true
        }
      });
    } catch (error) {
      if (error?.name !== 'AbortError' || !canonical.hasOutput()) throw error;
      partialAbort = true;
    }
    const finishedAt = new Date().toISOString();
    generationExtra.lorebookKeywords = context.lorebook ? lorebookKeywords(context.lorebook) : [];
    const { swipe, diagnosticsRef } = await finalizeAndQueueSwipe(app, {
      canonical,
      generationState,
      inlineParts,
      generationExtra,
      uploadedIds,
      uploadErrorLabel: 'Failed to attach continuation image',
      meta: generationMetaFor(generationState, true),
      swipeId: childSwipe.id,
      speaker: childSwipe.speaker || null,
      createdAt: childSwipe.createdAt || createdAt,
      startedAt: createdAt,
      finishedAt,
      tools: inlineTools,
      messageId: message.id,
      diagnosticsPayload
    });
    pendingDiagnosticRef = diagnosticsRef || null;
    clearPreview();
    const nextMessage = appendSwipeToMessage(message, swipe);
    const nextMessages = app.messages.map((item, itemIndex) => (itemIndex === index ? nextMessage : item));
    await app.commitChatMessages(nextMessages, {
      source: options.source || 'continue',
      resetReasoning: true,
      scroll: options.scroll !== false,
      onRollback: async () => {
        if (pendingDiagnosticRef) {
          removePendingDiagnostic(app, pendingDiagnosticRef);
          pendingDiagnosticRef = null;
        }
        await deleteUploadedImages(app, uploadedIds, 'Failed to remove unused continuation image');
        uploadedIds = [];
      }
    });
    app.scrollMessagesToBottom();
    outcome.canceled = partialAbort;
    return swipe;
  } catch (error) {
    clearPreview();
    outcome.canceled = error?.name === 'AbortError' || controller.signal.aborted;
    if (error?.status !== 409) {
      if (pendingDiagnosticRef) {
        removePendingDiagnostic(app, pendingDiagnosticRef);
        pendingDiagnosticRef = null;
      }
      await deleteUploadedImages(app, uploadedIds, 'Failed to remove unused continuation image');
      uploadedIds = [];
    }
    if (!outcome.canceled) throw error;
    return null;
  } finally {
    removeCancel?.();
    endActivity('continuation');
    app.generationController = null;
    app.isGenerating = false;
    app.streamingSettled = false;
  }
}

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
      part = { type: 'text', text: carried };
      this.streamingParts.push(part);
    }
    part.text += text;
    this.streamingText += text;
    if (!this.streamingHasContent) {
      this.streamingHasContent = true;
      if (!this.draftReasoningOverride && this.uiSettings.reasoningMode !== 'always') this.draftReasoningOpen = false;
    }
  },
  startStreamingReasoningPart(block = null) {
    const part = { type: 'reasoning', text: '', block };
    this.streamingParts.push(part);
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
    if (sessionReadinessError(this, { allowArchived: false, writable: true })) return;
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
  async sendMessage(options = {}) {
    const overrideText = typeof options.text === 'string' ? options.text : null;
    const throwBusy = options.throwBusy === true;
    let replyOptions = null;
    await runExclusiveChatAction(this, { scope: throwBusy ? 'writeThrow' : 'write' }, async () => {
      if (this.chatBlockedToast()) return;
      if (!this.selectedChat || !this.selectedCharacter) return;
      const text = (overrideText ?? this.draftMessage).trim();
      const hasImages = this.draftImages.length > 0;
      this.error = '';
      if (!text && !hasImages) {
        if (overrideText === null) this.draftMessage = '';
        replyOptions = { continuation: this.replyContinuation() };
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
        if (overrideText === null) this.draftMessage = '';
        this.followChatEnd = true;
        const message = createCanonicalUserMessage(text, {
          name: this.activeUserName,
          images
        });
        this.messages.push(message);
        this.dismissChatRequestError();
        this.scrollMessagesToBottom();
        this.$nextTick(() => this.$refs.composerInput?.focus());
        try {
          await this.persistChat(this.messages, { source: 'user-message' });
          this.discardDraftImages();
          emitExtensionEvent('messagesChanged', {
            source: 'user-message',
            messages: this.messages.slice(),
            chat: this.chatInfo()
          });
        } catch (error) {
          if (error.status === 409) {
            this.discardDraftImages();
            return;
          }
          this.messages.pop();
          if (overrideText === null) this.draftMessage = text;
          this.chatRequestFailed(error.message, 'Save failed');
          return;
        }
      } finally {
        this.sendingMessage = false;
      }
      replyOptions = {};
    });
    if (!replyOptions) return;
    await this.generateReply(replyOptions);
  },
  async generateReply(options = {}) {
    const outcome = { ran: false, canceled: false };
    await runExclusiveChatAction(this, { scope: 'generate' }, async () => {
      await performGenerateReply(this, options, outcome);
    });
    if (!outcome.ran) return;
    await emitExtensionEventAsync(outcome.canceled ? 'generationCanceled' : 'generationFinished', {
      chat: this.chatInfo()
    });
  },
  async continueMessage(index, options = {}) {
    const outcome = { ran: false, canceled: false };
    let failure = null;
    try {
      await runExclusiveChatAction(this, { scope: 'writeThrow' }, async () => {
        outcome.ran = true;
        await performContinueMessage(this, index, options, outcome);
      });
    } catch (error) {
      failure = error;
    }
    if (outcome.ran) {
      await emitExtensionEventAsync(outcome.canceled ? 'generationCanceled' : 'generationFinished', {
        chat: this.chatInfo()
      });
    }
    if (failure) throw failure;
  },
};
