import { mergeNumericObjects, mergeTimings } from './chat-messages.js';
import { normalizeToolOutput } from './tool-output.js';
import { InlineToolRunner } from './inline-tools.js';
import { applyPromptProgress, resetPromptProgress } from './prompt-progress.js';

import { coreDefault } from './settings.js';

export function createGenerationState() {
  return {
    model: null,
    usage: null,
    usageTotal: null,
    usageRounds: 0,
    startUsage: null,
    timings: null,
    timingsTotal: null,
    timingRounds: 0,
    startTimings: null,
    finishReason: null,
    logprobs: [],
    images: []
  };
}

export async function runGenerationRounds(options) {
  const {
    conversation,
    requestOptions,
    signal,
    stream,
    getTool,
    chat,
    state,
    inlineTools,
    maxRounds = coreDefault('maxToolRounds'),
    onRoundStart,
    onText,
    onReasoning,
    onReasoningSignature,
    onToolPending,
    onToolPart,
    onToolLimit,
    onAbort,
    consumeText
  } = options;

  let toolCallCounter = 0;
  let rounds = 0;
  let usageTotal = null;
  let usageCount = 0;
  let promptTotal = 0;
  let completionTotal = 0;
  let firstCached = null;
  let hasPrompt = false;
  let hasCompletion = false;
  let hasCached = false;
  let timingsTotal = null;
  let timingCount = 0;
  let timingPromptTotal = 0;
  let timingPredictedTotal = 0;
  let firstTimingCache = null;
  let timingPromptMs = 0;
  let timingPredictedMs = 0;
  let hasTimingPrompt = false;
  let hasTimingPrediction = false;
  let hasTimingCache = false;
  const inlineRunner = options.inlineRunner || (Array.isArray(inlineTools) && inlineTools.length > 0
    ? new InlineToolRunner({
      tools: inlineTools,
      chat,
      signal,
      onPart(part) {
        if (part.pending) onToolPending?.(part);
        else onToolPart?.(part);
      },
      onImages(images) {
        state.images.push(...images);
      }
    })
    : null);

  function currentUsage() {
    if (!hasPrompt) return usageTotal;
    const prompt = promptTotal + (firstCached ?? 0);
    const usage = { prompt_tokens: prompt };
    if (hasCompletion) usage.completion_tokens = completionTotal;
    usage.total_tokens = prompt + (hasCompletion ? completionTotal : 0);
    if (hasCached) usage.prompt_tokens_details = { cached_tokens: firstCached ?? 0 };
    return usage;
  }

  function currentTimings() {
    if (!hasTimingPrompt && !hasTimingPrediction) return timingsTotal;
    const timings = {};
    if (hasTimingPrompt) {
      timings.prompt_n = timingPromptTotal + (firstTimingCache ?? 0);
      if (hasTimingCache) timings.cache_n = firstTimingCache ?? 0;
    }
    if (hasTimingPrediction) timings.predicted_n = timingPredictedTotal;
    if (timingPromptMs > 0) timings.prompt_ms = timingPromptMs;
    if (timingPredictedMs > 0) timings.predicted_ms = timingPredictedMs;
    if (Number.isFinite(timings.prompt_n) && Number.isFinite(timings.prompt_ms) && timings.prompt_ms > 0) {
      timings.prompt_per_second = timings.prompt_n / (timings.prompt_ms / 1000);
    }
    if (Number.isFinite(timings.predicted_n) && Number.isFinite(timings.predicted_ms) && timings.predicted_ms > 0) {
      timings.predicted_per_second = timings.predicted_n / (timings.predicted_ms / 1000);
    }
    return timings;
  }

  let roundIndex = 0;
  let previousRoundHadVisibleTool = false;
  while (true) {
    if (roundIndex === 0 || previousRoundHadVisibleTool) onRoundStart?.(roundIndex);
    roundIndex += 1;
    const pendingCalls = new Map();
    const reasoningBlocks = new Map();
    let roundText = '';
    let roundReasoning = '';
    let roundUsage = null;
    let roundTimings = null;

    resetPromptProgress();
    let roundRequestOptions = requestOptions;
    if (roundIndex > 1 && requestOptions && requestOptions.prefill) {
      roundRequestOptions = { ...requestOptions };
      delete roundRequestOptions.prefill;
    }
    try {
      await stream(conversation, signal, event => {
        if (event.type === 'delta') {
          resetPromptProgress();
          const accepted = typeof consumeText === 'function' ? consumeText(event.text) : event.text;
          if (typeof accepted !== 'string' || !accepted) return;
          roundText += accepted;
          onText?.(accepted);
          inlineRunner?.push(accepted);
          return;
        }
        if (event.type === 'reasoning') {
          resetPromptProgress();
          const blockIndex = Number.isInteger(event.block) ? event.block : null;
          const blockKey = blockIndex ?? 0;
          let block = reasoningBlocks.get(blockKey);
          if (!block) {
            block = { text: '', signature: '' };
            reasoningBlocks.set(blockKey, block);
          }
          block.text += event.text;
          roundReasoning += event.text;
          onReasoning?.(event.text, blockIndex);
          return;
        }
        if (event.type === 'reasoning_signature') {
          const blockIndex = Number.isInteger(event.block) ? event.block : null;
          const blockKey = blockIndex ?? 0;
          let block = reasoningBlocks.get(blockKey);
          if (!block) {
            block = { text: '', signature: '' };
            reasoningBlocks.set(blockKey, block);
          }
          block.signature += event.signature;
          onReasoningSignature?.(event.signature, blockIndex);
          return;
        }
        if (event.type === 'progress') {
          applyPromptProgress(event);
          return;
        }
        if (event.type === 'tool_call') {
          const index = Number.isInteger(event.index) ? event.index : 0;
          let call = pendingCalls.get(index);
          if (!call) {
            call = { index, id: '', name: '', arguments: '' };
            pendingCalls.set(index, call);
          }
          if (typeof event.id === 'string' && event.id) call.id = event.id;
          if (typeof event.name === 'string' && event.name) call.name = event.name;
          if (typeof event.argumentsDelta === 'string') call.arguments += event.argumentsDelta;
          return;
        }
        if (event.type === 'start') {
          if (typeof event.model === 'string' && event.model) state.model = event.model;
          return;
        }
        if (event.type === 'usage') {
          if (event.usage && typeof event.usage === 'object') roundUsage = event.usage;
          if (event.timings && typeof event.timings === 'object') roundTimings = event.timings;
          return;
        }
        if (event.type === 'done') {
          if (typeof event.model === 'string' && event.model) state.model = event.model;
          if (event.usage && typeof event.usage === 'object') roundUsage = event.usage;
          if (event.timings && typeof event.timings === 'object') roundTimings = event.timings;
          if (typeof event.finishReason === 'string') state.finishReason = event.finishReason;
          return;
        }
        if (event.type === 'logprobs') {
          if (Array.isArray(event.tokens) && event.tokens.length > 0) state.logprobs = state.logprobs.concat(event.tokens);
          return;
        }
        if (event.type === 'error') {
          onAbort?.();
          throw new Error(event.error || 'Generation failed');
        }
      }, roundRequestOptions);
    } finally {
      resetPromptProgress();
    }

    if (roundUsage) {
      usageTotal = mergeNumericObjects(usageTotal, roundUsage);
      usageCount += 1;

      const prompt = Number.isFinite(roundUsage.prompt_tokens) ? roundUsage.prompt_tokens : null;
      const cached = Number.isFinite(roundUsage.prompt_tokens_details?.cached_tokens)
        ? Math.max(0, roundUsage.prompt_tokens_details.cached_tokens)
        : 0;
      const completion = Number.isFinite(roundUsage.completion_tokens) ? roundUsage.completion_tokens : null;

      if (prompt !== null) {
        hasPrompt = true;
        promptTotal += Math.max(0, prompt - cached);
        if (firstCached === null) firstCached = cached;
        if (cached > 0) hasCached = true;
      }
      if (completion !== null) {
        hasCompletion = true;
        completionTotal += completion;
      }

      state.usage = currentUsage();
      if (usageCount === 1) state.startUsage = state.usage;
      state.usageTotal = usageTotal;
      state.usageRounds = usageCount;
    }
    if (roundTimings) {
      timingsTotal = mergeTimings(timingsTotal, roundTimings);
      timingCount += 1;

      const promptN = Number.isFinite(roundTimings.prompt_n) ? roundTimings.prompt_n : null;
      const cacheN = Number.isFinite(roundTimings.cache_n) ? Math.max(0, roundTimings.cache_n) : 0;
      const predictedN = Number.isFinite(roundTimings.predicted_n) ? roundTimings.predicted_n : null;

      if (promptN !== null) {
        hasTimingPrompt = true;
        timingPromptTotal += Math.max(0, promptN - cacheN);
        if (firstTimingCache === null) firstTimingCache = cacheN;
        if (cacheN > 0) hasTimingCache = true;
      }
      if (predictedN !== null) {
        hasTimingPrediction = true;
        timingPredictedTotal += predictedN;
      }
      if (Number.isFinite(roundTimings.prompt_ms)) timingPromptMs += roundTimings.prompt_ms;
      if (Number.isFinite(roundTimings.predicted_ms)) timingPredictedMs += roundTimings.predicted_ms;

      state.timings = currentTimings();
      if (timingCount === 1) state.startTimings = state.timings;
      state.timingsTotal = timingsTotal;
      state.timingRounds = timingCount;
    }

    const calls = [...pendingCalls.values()]
      .filter(call => call.name)
      .sort((a, b) => a.index - b.index);
    if (calls.length === 0) break;

    rounds += 1;
    if (rounds > maxRounds) {
      onToolLimit?.();
      break;
    }

    previousRoundHadVisibleTool = false;
    for (const call of calls) {
      if (!call.id) call.id = `call-${Date.now()}-${++toolCallCounter}`;
    }

    const assistantMessage = {
      role: 'assistant',
      content: roundText || null,
      tool_calls: calls.map(call => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments || '{}' }
      }))
    };
    if (roundReasoning.trim()) assistantMessage.reasoning_content = roundReasoning;
    const signedBlocks = [...reasoningBlocks.entries()]
      .filter(([, block]) => block.signature)
      .sort(([left], [right]) => left - right)
      .map(([, block]) => ({ text: block.text, signature: block.signature }));
    if (signedBlocks.length > 0) assistantMessage.reasoning_blocks = signedBlocks;
    conversation.push(assistantMessage);

    for (const call of calls) {
      const tool = getTool(call.name);
      const transparent = tool?.transparent === true;
      let result = '';
      let display = '';
      let error = '';
      let data = null;
      let images = [];
      const pendingLabel = typeof tool?.pendingLabel === 'string' ? tool.pendingLabel.trim() : '';
      if (!transparent) previousRoundHadVisibleTool = true;
      if (!transparent && pendingLabel) {
        onToolPending?.({
          callId: call.id,
          name: call.name,
          arguments: call.arguments,
          pending: true,
          pendingLabel
        });
      }
      if (!tool) {
        error = `Unknown tool: ${call.name}`;
        result = `Error: ${error}`;
        display = result;
      } else {
        try {
          const args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
          const toolContext = { chat, callId: call.id, name: call.name };
          if (signal) toolContext.signal = signal;
          const output = await tool.execute(args, toolContext);
          const normalized = normalizeToolOutput(output);
          result = normalized.content;
          display = normalized.display;
          error = normalized.error;
          data = normalized.data;
          images = normalized.images;
          if (!transparent && images.length > 0) state.images.push(...images.map(image => ({ ...image, callId: call.id })));
        } catch (toolError) {
          error = toolError?.message || 'Tool failed';
          result = `Error: ${error}`;
          display = result;
        }
      }
      conversation.push({ role: 'tool', tool_call_id: call.id, content: result });
      if (transparent) continue;
      const part = {
        callId: call.id,
        name: call.name,
        arguments: call.arguments,
        result,
        display,
        error,
        data,
        hidden: Boolean(tool?.hidden),
        round: rounds
      };
      if (images.length > 0) part.images = images;
      onToolPart?.(part);
    }
    if (previousRoundHadVisibleTool) inlineRunner?.markBoundary();
  }

  await inlineRunner?.drain();
  return rounds;
}
