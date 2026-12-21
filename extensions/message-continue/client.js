import { reactive } from 'vue';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clonePlain(value) {
  return JSON.parse(JSON.stringify(value));
}

function moveTailLine(source, target) {
  if (!source || !target || source === target) return;
  const text = typeof source.text === 'string' ? source.text : '';
  const cut = text.lastIndexOf('\n') + 1;
  const line = text.slice(cut);
  if (!line) return;
  source.text = text.slice(0, cut);
  target.text = `${line}${target.text}`;
}

function continuationParts(message, additions) {
  const priorParts = Array.isArray(message?.extra?.parts) ? clonePlain(message.extra.parts) : [];
  const addedParts = Array.isArray(additions) ? clonePlain(additions) : [];
  const priorHasTool = priorParts.some(part => part.type === 'tool');
  const addedHasBlock = addedParts.some(part => part.type === 'tool' || part.type === 'reasoning');
  const lastContentIndex = priorParts.reduce((last, part, index) => (part.type === 'reasoning' ? last : index), -1);
  const trailingReasoning = priorParts.slice(lastContentIndex + 1).some(part => part.type === 'reasoning');
  if (!priorHasTool && !addedHasBlock && !trailingReasoning) return { parts: [], keepParts: false };

  let parts = priorParts;
  let baseTextPart = null;
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    if (parts[index]?.type === 'text') {
      baseTextPart = parts[index];
      break;
    }
  }
  if (!baseTextPart && typeof message?.mes === 'string' && message.mes) {
    baseTextPart = { type: 'text', text: message.mes };
    parts.push(baseTextPart);
  }
  const storedReasoning = typeof message?.extra?.reasoning === 'string' ? message.extra.reasoning.trim() : '';
  if (storedReasoning && !parts.some(part => part.type === 'reasoning' && String(part.text ?? '').trim())) {
    parts.unshift({ type: 'reasoning', text: storedReasoning });
  }
  const baseIndexBefore = baseTextPart ? parts.indexOf(baseTextPart) : -1;
  const baseWasLast = baseIndexBefore !== -1 && baseIndexBefore === parts.length - 1;
  const absorbsFirstText = baseWasLast && addedParts[0]?.type === 'text';
  const firstAddedTextPart = addedParts.find(part => part.type === 'text') || null;
  for (const part of addedParts) appendPart(parts, part);
  if (baseTextPart && !absorbsFirstText) {
    let target = firstAddedTextPart;
    if (!target) {
      const baseIndex = parts.indexOf(baseTextPart);
      if (baseIndex !== -1 && parts.slice(baseIndex + 1).some(part => part.type !== 'text')) {
        target = { type: 'text', text: '' };
        parts.push(target);
      }
    }
    if (target && target !== baseTextPart && parts.includes(target)) moveTailLine(baseTextPart, target);
  }
  parts = parts.filter(part => !(part.type === 'text' && !part.text));
  return { parts, keepParts: parts.length > 0 };
}

function cleanToolPart(part) {
  const item = {
    type: 'tool',
    callId: typeof part.callId === 'string' ? part.callId : '',
    name: typeof part.name === 'string' ? part.name : '',
    arguments: typeof part.arguments === 'string' ? part.arguments : '',
    result: typeof part.result === 'string' ? part.result : '',
    display: typeof part.display === 'string' ? part.display : '',
    error: typeof part.error === 'string' ? part.error : ''
  };
  if (isPlainObject(part.data)) item.data = clonePlain(part.data);
  if (part.hidden === true) item.hidden = true;
  if (part.inline === true) item.inline = true;
  if (Number.isInteger(part.round)) item.round = part.round;
  return item;
}

function appendPart(parts, part) {
  const last = parts[parts.length - 1];
  if ((part.type === 'reasoning' || part.type === 'text') && last?.type === part.type) {
    last.text += part.text;
    return;
  }
  parts.push(part);
}

function continuationBaseOf(message) {
  const extra = isPlainObject(message?.extra) ? message.extra : {};
  const swipes = Array.isArray(message?.swipes) && message.swipes.length
    ? message.swipes
    : [String(message?.mes ?? '')];
  const current = Number.isInteger(message?.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;
  const text = typeof message?.mes === 'string' ? message.mes : (swipes[current] ?? '');
  const raw = typeof extra.rawResponse === 'string' ? extra.rawResponse : null;
  const matches = base => {
    if (typeof base !== 'string') return false;
    if (raw !== null) return text === `${base}${raw}`;
    return text.length > base.length && text.startsWith(base);
  };
  if (matches(extra.continueBase)) return extra.continueBase;
  const tokens = Array.isArray(extra.logprobs) ? extra.logprobs : [];
  const prefix = tokens.filter(token => token.prefix).map(token => token.token).join('');
  if (prefix && matches(prefix)) return prefix;
  if (raw !== null && current > 0 && matches(swipes[current - 1])) return swipes[current - 1];
  return null;
}

function createContinuationSwipe(message, text, reasoning, meta, newParts, baseOverride) {
  const swipes = Array.isArray(message.swipes) && message.swipes.length
    ? [...message.swipes]
    : [String(message.mes ?? '')];
  const swipeInfo = Array.isArray(message.swipe_info) ? JSON.parse(JSON.stringify(message.swipe_info)) : [];
  const current = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
    ? message.swipe_id
    : 0;
  const baseText = typeof baseOverride === 'string'
    ? baseOverride
    : (typeof message.mes === 'string' ? message.mes : (swipes[current] ?? ''));
  const replacingPrefix = typeof baseOverride === 'string' && baseOverride !== message.mes;

  while (swipeInfo.length < swipes.length) swipeInfo.push({ extra: {} });
  if (!isPlainObject(message.swipe_info?.[current]) && swipeInfo[current]) {
    swipeInfo[current] = {
      send_date: message.send_date,
      gen_started: message.gen_started,
      gen_finished: message.gen_finished,
      extra: JSON.parse(JSON.stringify(message.extra || {}))
    };
  }

  const extra = isPlainObject(message.extra) ? JSON.parse(JSON.stringify(message.extra)) : {};
  const previousReasoning = replacingPrefix
    ? ''
    : (typeof extra.reasoning === 'string'
      ? extra.reasoning.trim()
      : (typeof extra.reasoning_content === 'string' ? extra.reasoning_content.trim() : ''));
  delete extra.reasoning;
  delete extra.reasoning_content;
  delete extra.model;
  delete extra.finish_reason;
  delete extra.usage;
  delete extra.usageTotal;
  delete extra.startUsage;
  delete extra.timings;
  delete extra.timingsTotal;
  delete extra.startTimings;
  delete extra.continuation;
  delete extra.promptContext;
  delete extra.rawResponse;
  delete extra.logprobs;
  extra.continueBase = baseText;

  const nextReasoning = typeof reasoning === 'string' ? reasoning.trim() : '';
  if (previousReasoning && nextReasoning && nextReasoning !== previousReasoning) {
    extra.reasoning = nextReasoning.startsWith(previousReasoning)
      ? nextReasoning
      : `${previousReasoning}\n\n${nextReasoning}`;
  } else if (previousReasoning || nextReasoning) {
    extra.reasoning = previousReasoning || nextReasoning;
  }
  if (typeof meta.model === 'string' && meta.model) extra.model = meta.model;
  if (isPlainObject(meta.usage)) extra.usage = clonePlain(meta.usage);
  if (isPlainObject(meta.usageTotal)) extra.usageTotal = clonePlain(meta.usageTotal);
  if (isPlainObject(meta.startUsage)) extra.startUsage = clonePlain(meta.startUsage);
  if (isPlainObject(meta.timings)) extra.timings = clonePlain(meta.timings);
  if (isPlainObject(meta.timingsTotal)) extra.timingsTotal = clonePlain(meta.timingsTotal);
  if (isPlainObject(meta.startTimings)) extra.startTimings = clonePlain(meta.startTimings);
  if (typeof meta.finishReason === 'string' && meta.finishReason) extra.finish_reason = meta.finishReason;
  if (isPlainObject(meta.promptContext)) extra.promptContext = clonePlain(meta.promptContext);
  if (typeof text === 'string') extra.rawResponse = text;
  if (Array.isArray(meta.logprobs) && meta.logprobs.length > 0) {
    const prefix = baseText;
    const tokens = clonePlain(meta.logprobs);
    extra.logprobs = prefix ? [{ token: prefix, prefix: true }, ...tokens] : tokens;
  }
  if (isPlainObject(meta.generationExtra)) {
    for (const [key, value] of Object.entries(meta.generationExtra)) {
      if (value === undefined) delete extra[key];
      else extra[key] = clonePlain(value);
    }
  }
  const partsSource = replacingPrefix
    ? {
      ...message,
      mes: baseText,
      extra: {
        ...(isPlainObject(message.extra) ? message.extra : {}),
        parts: [],
        reasoning: undefined,
        reasoning_content: undefined
      }
    }
    : message;
  const builtParts = continuationParts(partsSource, newParts);
  if (builtParts.keepParts) extra.parts = builtParts.parts;
  else delete extra.parts;

  const newText = `${baseText}${text}`;
  const newIndex = current + 1;
  swipes.splice(newIndex, 0, newText);
  const infoExtra = JSON.parse(JSON.stringify(extra));
  delete infoExtra.images;
  swipeInfo.splice(newIndex, 0, {
    send_date: meta.finishedAt,
    gen_started: meta.startedAt,
    gen_finished: meta.finishedAt,
    extra: infoExtra
  });

  return {
    ...message,
    mes: newText,
    send_date: meta.finishedAt,
    gen_started: meta.startedAt,
    gen_finished: meta.finishedAt,
    extra,
    swipes,
    swipe_id: newIndex,
    swipe_info: swipeInfo
  };
}

function chatKeyOf(chat) {
  return chat ? `${chat.characterId}\n${chat.name}` : '';
}

export function setup(api) {
  const state = reactive({
    available: false,
    lastIndex: -1,
    running: false,
    index: null,
    text: '',
    reasoning: ''
  });

  let controller = null;
  let discard = false;
  let previewId = null;

  const continueMode = api.context.registerMode({
    mode: 'continue',
    label: 'Continue',
    description: 'Continues the last message from where it stopped.',
    async build({ messages, targetIndex, targetText, generationExtra }) {
      const index = Number.isInteger(targetIndex) ? targetIndex : messages.length - 1;
      const target = messages[index];
      if (!target) return null;
      const lifecycle = api.context.prompt(target.is_user ? 'continue_user' : 'continue_character');
      const unsupportedUserContinuation = target.is_user && api.context.activeInstructTemplate?.()?.user_continuation_unsupported === true;
      const textContinuation = !unsupportedUserContinuation;
      const contextOptions = {
        includeTarget: true,
        mode: 'continue',
        skipStored: true,
        generationExtra: isPlainObject(generationExtra) ? generationExtra : {},
        textContinuation
      };
      if (typeof targetText === 'string' && targetText !== target.mes) contextOptions.targetText = targetText;
      if (lifecycle.text.trim()) {
        contextOptions.appendPrompt = lifecycle.text;
        contextOptions.appendRole = lifecycle.role;
        contextOptions.appendCategory = 'continuation';
      }
      const context = await api.context.forMessage(index, contextOptions);
      return { ...context, requestType: 'continue', textContinuation };
    }
  });

  function currentChatKey() {
    return chatKeyOf(api.chat.get());
  }

  function cancelForChatChange() {
    discard = true;
    if (controller) controller.abort();
  }

  function showPreview(index, base, baseText, parts) {
    if (discard) return;
    try {
      const built = continuationParts(base, parts);
      const extra = isPlainObject(base.extra) ? { ...base.extra } : {};
      if (built.keepParts && built.parts.length > 0) extra.parts = built.parts;
      else delete extra.parts;
      const previousReasoning = typeof extra.reasoning === 'string' ? extra.reasoning.trim() : '';
      const nextReasoning = state.reasoning.trim();
      if (nextReasoning) extra.reasoning = previousReasoning ? `${previousReasoning}\n\n${nextReasoning}` : nextReasoning;
      else if (previousReasoning) extra.reasoning = previousReasoning;
      else delete extra.reasoning;
      previewId = api.messages.preview(index, {
        ...base,
        mes: `${baseText}${state.text}`,
        extra
      }, { openReasoning: true });
    } catch (error) {
      console.error('Failed to show continuation preview', error);
    }
  }

  function clearPreview(index) {
    if (previewId === null) return;
    try {
      api.messages.clearPreview(index, previewId);
    } catch (error) {
      console.error('Failed to clear continuation preview', error);
    }
    previewId = null;
  }

  async function persist(index, text, reasoning, meta, streamError, parts, images, baseText) {
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) {
      if (streamError) api.ui.notify(streamError);
      return false;
    }
    const updated = createContinuationSwipe(message, text, reasoning, meta, parts, baseText);
    let saved = false;
    try {
      await api.messages.replace(messages.map((item, itemIndex) => (itemIndex === index ? updated : item)), {
        source: 'continue'
      });
      saved = true;
    } catch (error) {
      api.ui.notify(error.message);
    }
    if (saved && Array.isArray(images)) {
      for (const image of images) {
        try {
          await api.messages.attachImage(index, image, { source: 'continue' });
        } catch (error) {
          console.error('Failed to attach continuation image', error);
        }
      }
    }
    if (streamError) api.ui.notify(streamError);
    return saved;
  }

  async function runContinue(options = {}) {
    if (state.running || api.activity.isBusy() || api.chat.blocker()) return;
    const chat = api.chat.get();
    const messages = api.messages.get();
    if (!chat || messages.length === 0) return;
    const index = Number.isInteger(options.index) && options.index >= 0 && options.index < messages.length
      ? options.index
      : messages.length - 1;
    const target = messages[index];
    const baseText = typeof options.baseText === 'string'
      ? options.baseText
      : (typeof target.mes === 'string' ? target.mes : '');
    const chatKey = chatKeyOf(chat);

    state.running = true;
    state.index = index;
    state.text = '';
    state.reasoning = '';
    discard = false;
    previewId = null;
    const generationController = new AbortController();
    controller = generationController;
    const removeCancel = api.activity.registerCancel(() => generationController.abort());
    api.activity.begin('message-continue', { slow: true });

    const parts = [];
    let outcome = null;
    let streamError = '';
    let promptContext = null;
    let generationExtra = {};
    let startedAt = new Date().toISOString();
    try {
      const context = await continueMode.build({
        messages,
        targetIndex: index,
        targetText: baseText !== target.mes ? baseText : undefined,
        generationExtra
      });
      if (!context) return;
      if (isPlainObject(context.generationExtra)) generationExtra = context.generationExtra;
      const textMode = context.promptText !== null && context.promptText !== undefined;
      const useTextContinuation = textMode && context.textContinuation === true;
      const inlineTools = Array.isArray(context.inlineTools) ? context.inlineTools : [];
      if (!textMode && !target.is_user && context.tools.length > 0) {
        const hint = 'If you need to use tools in the continuation, use them.';
        const last = context.messages[context.messages.length - 1];
        if (last && typeof last.content === 'string') {
          if (!last.content.toLowerCase().includes('use tools in the continuation')) {
            last.content = `${last.content} ${hint}`.trim();
          }
        } else {
          context.messages.push({ role: 'user', content: hint });
        }
      }
      promptContext = {
        messages: JSON.parse(JSON.stringify(context.messages)),
        segments: Array.isArray(context.segments) ? JSON.parse(JSON.stringify(context.segments)) : undefined,
        tools: Array.isArray(context.tools) ? JSON.parse(JSON.stringify(context.tools)) : [],
        lorebook: context.lorebook ? JSON.parse(JSON.stringify(context.lorebook)) : null,
        userName: context.userName,
        characterName: context.characterName
      };
      if (useTextContinuation) promptContext.textContinuation = true;
      startedAt = new Date().toISOString();
      const runOptions = {
        signal: generationController.signal,
        llmRequestType: context.requestType || 'continue',
        ...(useTextContinuation ? { textContinuation: true } : {}),
        onText(text) {
          state.text += text;
          appendPart(parts, { type: 'text', text });
          showPreview(index, target, baseText, parts);
          api.ui.scrollToBottom();
        },
        onReasoning(text) {
          state.reasoning += text;
          appendPart(parts, { type: 'reasoning', text });
          showPreview(index, target, baseText, parts);
          api.ui.scrollToBottom();
        },
        onToolPart(part) {
          appendPart(parts, cleanToolPart(part));
          showPreview(index, target, baseText, parts);
          api.ui.scrollToBottom();
        },
        onToolLimit() {
          api.ui.notify('Tool call limit reached');
        },
        onAbort() {
          generationController.abort();
        }
      };
      if (context.tools.length > 0) {
        runOptions.tools = context.tools;
        runOptions.toolChoice = target.is_user ? 'none' : 'auto';
      }
      if (inlineTools.length > 0) runOptions.inlineTools = inlineTools;
      outcome = await api.generate.rounds(context.messages, runOptions);
    } catch (error) {
      if (error?.generation) outcome = error.generation;
      if (error?.name !== 'AbortError' && !streamError) streamError = error.message;
    } finally {
      removeCancel();
      api.activity.end('message-continue');
      const text = state.text;
      const reasoning = state.reasoning.trim();
      const hasToolPart = parts.some(part => part.type === 'tool');
      const keep = !discard && chatKey === currentChatKey() && (text || reasoning || hasToolPart);
      const meta = {
        startedAt,
        finishedAt: new Date().toISOString(),
        model: typeof outcome?.model === 'string' ? outcome.model : '',
        usage: isPlainObject(outcome?.usage) ? outcome.usage : null,
        usageTotal: isPlainObject(outcome?.usageTotal) ? outcome.usageTotal : null,
        startUsage: isPlainObject(outcome?.startUsage) ? outcome.startUsage : null,
        timings: isPlainObject(outcome?.timings) ? outcome.timings : null,
        timingsTotal: isPlainObject(outcome?.timingsTotal) ? outcome.timingsTotal : null,
        startTimings: isPlainObject(outcome?.startTimings) ? outcome.startTimings : null,
        finishReason: typeof outcome?.finishReason === 'string' ? outcome.finishReason : '',
        logprobs: Array.isArray(outcome?.logprobs) ? outcome.logprobs : [],
        promptContext,
        generationExtra
      };
      state.running = false;
      state.index = null;
      state.text = '';
      state.reasoning = '';
      controller = null;
      clearPreview(index);
      if (keep) await persist(index, text, reasoning, meta, streamError, parts, outcome?.images, baseText);
      else if (!discard && streamError) api.ui.notify(streamError);
    }
  }

  const ContinueButton = {
    props: ['message', 'index'],
    template: `
      <button type="button" class="message-action message-continue-action" :disabled="disabled" title="Continue" aria-label="Continue" @click="run">
        <span class="icon icon-continue" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return state.running || !state.available || api.activity.busy.value || Boolean(api.chat.blocker());
      }
    },
    methods: {
      run() {
        if (api.chat.blocker()) return;
        api.continuation.run().catch(error => api.ui.notify(error.message));
      }
    }
  };

  async function redoContinueSwipe({ index }) {
    if (!api.continuation.available()) return false;
    const messages = api.messages.get();
    const message = messages[index];
    if (!message) return false;
    const baseText = continuationBaseOf(message);
    if (baseText === null) return false;
    const swipes = Array.isArray(message.swipes) ? message.swipes : [];
    const current = Number.isInteger(message.swipe_id) && message.swipe_id >= 0 && message.swipe_id < swipes.length
      ? message.swipe_id
      : 0;
    let baseIndex = -1;
    for (let cursor = current - 1; cursor >= 0; cursor -= 1) {
      if (swipes[cursor] === baseText) {
        baseIndex = cursor;
        break;
      }
    }
    if (baseIndex !== -1) {
      await api.messages.selectSwipe(index, baseIndex);
      await api.continuation.run({ index, source: 'swipe-redo' });
    } else {
      await api.continuation.run({ index, baseText, source: 'swipe-redo' });
    }
    return true;
  }

  const removeContinuation = api.continuation.register(runContinue);

  const disposers = [
    continueMode.dispose,
    api.messages.registerSwipeHandler(redoContinueSwipe),
    api.messages.registerSwipeExtraKey('promptContext'),
    api.messages.registerSwipeExtraKey('rawResponse'),
    api.messages.registerSwipeExtraKey('continueBase'),
    api.shortcuts.register('message-continue.continue-last', {
      run: () => api.continuation.run(),
      when: () => {
        const chat = api.chat.get();
        return Boolean(chat) && !chat.archived
          && api.messages.get().length > 0
          && !state.running
          && !api.activity.isBusy()
          && !api.chat.blocker();
      }
    }),
    api.ui.registerActionButton({
      id: 'message-continue.button',
      component: ContinueButton,
      scope: 'last',
      menu: false,
      label: 'Continue',
      description: 'Continues the last generated message from where it stopped.',
      icon: 'icon-continue',
      order: 100,
      when: context => state.available && context.index === state.lastIndex
    }),
    api.events.on('chatOpened', payload => {
      if (state.running) cancelForChatChange();
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      state.available = messages.length > 0;
      state.lastIndex = messages.length - 1;
    }),
    api.events.on('chatClosed', () => {
      if (state.running) cancelForChatChange();
      state.available = false;
      state.lastIndex = -1;
    }),
    api.events.on('messagesChanged', payload => {
      const messages = Array.isArray(payload.messages) ? payload.messages : [];
      state.available = messages.length > 0;
      state.lastIndex = messages.length - 1;
    })
  ];

  return () => {
    if (state.running) cancelForChatChange();
    removeContinuation();
    for (const dispose of disposers) dispose();
  };
}
