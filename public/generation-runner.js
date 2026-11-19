import { mergeNumericObjects, mergeTimings, normalizeToolOutput } from './chat-messages.js';

const DEFAULT_MAX_ROUNDS = 8;

export async function runGenerationRounds(options) {
  const {
    conversation,
    requestOptions,
    signal,
    stream,
    getTool,
    chat,
    state,
    maxRounds = DEFAULT_MAX_ROUNDS,
    onText,
    onReasoning,
    onToolPending,
    onToolPart,
    onToolLimit,
    onAbort
  } = options;

  let toolCallCounter = 0;
  let rounds = 0;

  while (true) {
    const pendingCalls = new Map();
    let roundText = '';
    let roundReasoning = '';
    let roundUsage = null;
    let roundTimings = null;

    await stream(conversation, signal, event => {
      if (event.type === 'delta') {
        roundText += event.text;
        onText?.(event.text);
        return;
      }
      if (event.type === 'reasoning') {
        roundReasoning += event.text;
        onReasoning?.(event.text);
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
    }, requestOptions);

    if (roundUsage) state.usage = mergeNumericObjects(state.usage, roundUsage);
    if (roundTimings) state.timings = mergeTimings(state.timings, roundTimings);

    const calls = [...pendingCalls.values()]
      .filter(call => call.name)
      .sort((a, b) => a.index - b.index);
    if (calls.length === 0) break;

    rounds += 1;
    if (rounds > maxRounds) {
      onToolLimit?.();
      break;
    }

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
    conversation.push(assistantMessage);

    for (const call of calls) {
      const tool = getTool(call.name);
      let result = '';
      let display = '';
      let error = '';
      let data = null;
      const pendingLabel = typeof tool?.pendingLabel === 'string' ? tool.pendingLabel.trim() : '';
      if (pendingLabel) {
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
          const output = await tool.execute(args, { chat, callId: call.id, name: call.name });
          const normalized = normalizeToolOutput(output);
          result = normalized.content;
          display = normalized.display;
          error = normalized.error;
          data = normalized.data;
          if (normalized.images.length > 0) state.images.push(...normalized.images);
        } catch (toolError) {
          error = toolError?.message || 'Tool failed';
          result = `Error: ${error}`;
          display = result;
        }
      }
      conversation.push({ role: 'tool', tool_call_id: call.id, content: result });
      onToolPart?.({
        callId: call.id,
        name: call.name,
        arguments: call.arguments,
        result,
        display,
        error,
        data,
        hidden: Boolean(tool?.hidden)
      });
    }
  }

  return rounds;
}
