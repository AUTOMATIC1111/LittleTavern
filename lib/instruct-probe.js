import { randomBytes } from 'node:crypto';
import { normalizeInstructTemplate, renderInstructPrompt } from '../public/instruct-template.js';
import { isPlainObject } from './objects.js';

function sentinel(prefix) {
  return `${prefix}${randomBytes(16).toString('hex').toUpperCase()}`;
}

function singleIndex(prompt, marker) {
  const at = prompt.indexOf(marker);
  if (at < 0) throw new Error('Template probe sentinel was not found');
  if (prompt.indexOf(marker, at + marker.length) >= 0) {
    throw new Error('Template probe sentinel appeared more than once');
  }
  return at;
}

function firstDifference(left, right) {
  const limit = Math.min(left.length, right.length);
  for (let index = 0; index < limit; index += 1) {
    if (left[index] !== right[index]) {
      return {
        index,
        expected: left.slice(Math.max(0, index - 80), index + 120),
        actual: right.slice(Math.max(0, index - 80), index + 120)
      };
    }
  }
  if (left.length === right.length) return null;
  return {
    index: limit,
    expected: left.slice(limit, limit + 200),
    actual: right.slice(limit, limit + 200)
  };
}

function templateNameFromModel(value) {
  const parts = String(value || '').split(/[\\/]/).filter(Boolean);
  let name = parts.length > 0 ? parts[parts.length - 1] : '';
  name = name.replace(/-\d+-of-\d+.*$/i, '');
  name = name.replace(/\.gguf.*$/i, '');
  name = name.replace(/[-\s]+$/g, '').trim();
  return name || 'Server';
}

function commonSuffixLength(left, right) {
  let length = 0;
  while (length < left.length && length < right.length
    && left[left.length - 1 - length] === right[right.length - 1 - length]) {
    length += 1;
  }
  return length;
}

function withoutReasoning(messages) {
  return messages.map(message => {
    if (!message || typeof message !== 'object' || !('reasoning_content' in message)) return message;
    const copy = { ...message };
    delete copy.reasoning_content;
    return copy;
  });
}

function matchingXmlReasoningStart(end) {
  const match = String(end || '').match(/^<\/([a-zA-Z][\w-]*)>$/);
  return match ? `<${match[1]}>` : '';
}

function inferReasoningFromOutput(outputSequence) {
  const source = String(outputSequence || '');
  const closed = source.match(/<([a-zA-Z][\w-]*)>(\s*)<\/\1>(\s*)$/);
  if (closed) {
    const name = closed[1].toLowerCase();
    if (name !== 'think' && name !== 'thought' && name !== 'reasoning') return null;
    return {
      start: `<${closed[1]}>${closed[2]}`,
      end: `</${closed[1]}>${closed[3]}`,
      closed: true
    };
  }
  const open = source.match(/<([a-zA-Z][\w-]*)>(\s*)$/);
  if (open) {
    const name = open[1].toLowerCase();
    if (name !== 'think' && name !== 'thought' && name !== 'reasoning') return null;
    return {
      start: `<${open[1]}>${open[2]}`,
      end: `</${open[1]}>`
    };
  }
  return null;
}

function configWithThinking(config, enabled) {
  const base = isPlainObject(config) ? config : {};
  const params = isPlainObject(base.defaultParams) ? { ...base.defaultParams } : {};
  const kwargs = isPlainObject(params.chat_template_kwargs) ? { ...params.chat_template_kwargs } : {};
  kwargs.enable_thinking = enabled;
  params.chat_template_kwargs = kwargs;
  return { ...base, defaultParams: params };
}

function diffFragment(left, right) {
  let start = 0;
  while (start < left.length && start < right.length && left[start] === right[start]) start += 1;
  let leftEnd = left.length;
  let rightEnd = right.length;
  while (leftEnd > start && rightEnd > start && left[leftEnd - 1] === right[rightEnd - 1]) {
    leftEnd -= 1;
    rightEnd -= 1;
  }
  return { left: left.slice(start, leftEnd), right: right.slice(start, rightEnd) };
}

function inferReasoningFromDiff(disabled, enabled) {
  const diff = diffFragment(disabled, enabled);
  const candidates = [diff.right, diff.left, disabled, enabled];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const closed = candidate.match(/<([a-zA-Z][\w-]*)>(\s*)<\/\1>(\s*)$/);
    if (closed) {
      const name = closed[1].toLowerCase();
      if (name !== 'think' && name !== 'thought' && name !== 'reasoning') continue;
      return {
        start: `<${closed[1]}>${closed[2]}`,
        end: `</${closed[1]}>${closed[3]}`,
        source: 'diff'
      };
    }
  }
  for (const candidate of candidates) {
    if (!candidate) continue;
    const open = candidate.match(/<([a-zA-Z][\w-]*)>(\s*)$/);
    if (open) {
      const name = open[1].toLowerCase();
      if (name !== 'think' && name !== 'thought' && name !== 'reasoning') continue;
      return {
        start: `<${open[1]}>${open[2]}`,
        end: `</${open[1]}>`,
        source: 'diff'
      };
    }
  }
  return null;
}

async function probeReasoningByThinkingToggle({ backend, config, fetchImpl, signal, messages }) {
  let disabled;
  let enabled;
  try {
    [disabled, enabled] = await Promise.all([
      backend.applyChatTemplate({ config: configWithThinking(config, false), messages, addGenerationPrompt: true, fetchImpl, signal }),
      backend.applyChatTemplate({ config: configWithThinking(config, true), messages, addGenerationPrompt: true, fetchImpl, signal })
    ]);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    return null;
  }
  if (typeof disabled !== 'string' || typeof enabled !== 'string' || disabled === enabled) return null;
  return inferReasoningFromDiff(disabled, enabled);
}

function renderedReasoningEnd(withReasoningPrompt, reasoning, assistantText) {
  const reasoningAt = withReasoningPrompt.indexOf(reasoning);
  if (reasoningAt < 0) return '';
  const assistantAt = withReasoningPrompt.indexOf(assistantText, reasoningAt);
  if (assistantAt < 0) return '';
  return withReasoningPrompt.slice(reasoningAt + reasoning.length, assistantAt);
}

function extractReasoningMarkers({ withReasoningPrompt, withoutReasoningPrompt, reasoning, assistantText, outputSequence, generationSequence }) {
  const reasoningAt = withReasoningPrompt.indexOf(reasoning);
  if (reasoningAt < 0) return null;
  const assistantAt = withReasoningPrompt.indexOf(assistantText, reasoningAt);
  if (assistantAt < 0) return null;

  const contentAt = outputSequence
    ? withReasoningPrompt.indexOf(outputSequence, reasoningAt + reasoning.length)
    : -1;
  if (contentAt >= 0 && contentAt + outputSequence.length <= assistantAt) {
    const promptAt = generationSequence ? withReasoningPrompt.lastIndexOf(generationSequence, reasoningAt) : -1;
    if (promptAt < 0) return null;
    const start = withReasoningPrompt.slice(promptAt + generationSequence.length, reasoningAt);
    if (!start || start.includes(assistantText) || start.length > 500) return null;
    return { start, end: outputSequence, separate: true };
  }

  const startAt = outputSequence ? withReasoningPrompt.lastIndexOf(outputSequence, reasoningAt) : -1;
  if (startAt < 0) return null;

  const start = withReasoningPrompt.slice(startAt + outputSequence.length, reasoningAt);
  if (!start || start.includes(assistantText) || start.length > 500) return null;

  const withoutAssistantAt = withoutReasoningPrompt.indexOf(assistantText);
  if (withoutAssistantAt < 0) return null;
  const withBeforeAssistant = withReasoningPrompt.slice(0, assistantAt);
  const withoutBeforeAssistant = withoutReasoningPrompt.slice(0, withoutAssistantAt);
  const insertionEnd = withBeforeAssistant.length - commonSuffixLength(withBeforeAssistant, withoutBeforeAssistant);
  if (insertionEnd < reasoningAt + reasoning.length) return null;

  let end = withBeforeAssistant.slice(reasoningAt + reasoning.length, insertionEnd);
  if (!end) end = withBeforeAssistant.slice(reasoningAt + reasoning.length);
  if (!end) return null;
  return { start, end };
}

async function probeReasoningMarkers({ backend, config, fetchImpl, signal, withSystem, system, user, assistantText, outputSequence, generationSequence }) {
  const reasoning = sentinel('LTRSN');
  const toolResult = sentinel('LTTRS');
  const toolCallId = 'call_probe';
  const toolCalls = [{
    id: toolCallId,
    type: 'function',
    function: { name: 'probe_tool', arguments: '{"value":"probe"}' }
  }];
  const leading = withSystem ? [{ role: 'system', content: system }, { role: 'user', content: user }] : [{ role: 'user', content: user }];
  const attempts = [
    {
      past: false,
      messages: [
        ...leading,
        { role: 'assistant', reasoning_content: reasoning, content: assistantText, tool_calls: toolCalls },
        { role: 'tool', tool_call_id: toolCallId, content: toolResult }
      ]
    },
    {
      past: true,
      messages: [
        ...leading,
        { role: 'assistant', reasoning_content: reasoning, content: assistantText },
        { role: 'user', content: user }
      ]
    }
  ];

  let first = null;
  let past = null;
  for (const attempt of attempts) {
    let withReasoningPrompt;
    let withoutReasoningPrompt;
    try {
      [withReasoningPrompt, withoutReasoningPrompt] = await Promise.all([
        backend.applyChatTemplate({
          config,
          messages: attempt.messages,
          addGenerationPrompt: true,
          fetchImpl,
          signal
        }),
        backend.applyChatTemplate({
          config,
          messages: withoutReasoning(attempt.messages),
          addGenerationPrompt: true,
          fetchImpl,
          signal
        })
      ]);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      continue;
    }
    if (typeof withReasoningPrompt !== 'string' || typeof withoutReasoningPrompt !== 'string') continue;

    let markers = extractReasoningMarkers({
      withReasoningPrompt,
      withoutReasoningPrompt,
      reasoning,
      assistantText,
      outputSequence,
      generationSequence
    });
    if (!markers) {
      const end = renderedReasoningEnd(withReasoningPrompt, reasoning, assistantText);
      const output = typeof outputSequence === 'string' ? outputSequence : '';
      const inferredStart = matchingXmlReasoningStart(end);
      if (inferredStart && output.endsWith(inferredStart + end)) {
        try {
          const generatedPrompt = await backend.applyChatTemplate({
            config,
            messages: leading,
            addGenerationPrompt: true,
            fetchImpl,
            signal
          });
          if (typeof generatedPrompt === 'string' && (generatedPrompt + end).endsWith(output)) {
            markers = { start: inferredStart, end };
          }
        } catch (error) {
          if (error?.name === 'AbortError') throw error;
        }
      }
    }
    if (!markers) continue;
    if (!first) first = markers;
    if (attempt.past && !markers.separate) past = markers;
  }

  const markers = past || first || { start: '', end: '' };
  return { ...markers, pastIncluded: Boolean(past) };
}

function simplifyTemplate(template) {
  if (template.story_string_prefix === template.system_sequence) template.story_string_prefix = '';
  if (template.story_string_suffix === template.system_suffix) template.story_string_suffix = '';
  if (template.last_input_sequence === template.input_sequence) template.last_input_sequence = '';
  if (template.last_output_sequence === template.output_sequence) template.last_output_sequence = '';
  if (template.last_system_sequence === template.system_sequence) template.last_system_sequence = '';
  return template;
}

function semanticTemplate({
  model,
  info,
  storyPrefix,
  userPrefix,
  userSuffix,
  assistantPrefix,
  assistantSuffix,
  systemSequence,
  storySuffix,
  lastOutput,
  stop
}) {
  let lastOutputSequence = lastOutput;
  if (userSuffix && lastOutputSequence.startsWith(userSuffix)) {
    lastOutputSequence = lastOutputSequence.slice(userSuffix.length);
  }
  if (lastOutputSequence === assistantPrefix) lastOutputSequence = '';

  return simplifyTemplate(normalizeInstructTemplate({
    name: templateNameFromModel(model || info.model),
    input_sequence: userPrefix,
    input_suffix: userSuffix,
    output_sequence: assistantPrefix,
    output_suffix: assistantSuffix,
    system_sequence: systemSequence,
    system_suffix: storySuffix,
    last_system_sequence: '',
    first_input_sequence: '',
    last_input_sequence: '',
    first_output_sequence: '',
    last_output_sequence: lastOutputSequence,
    story_string_prefix: storyPrefix,
    story_string_suffix: storySuffix,
    stop_sequence: stop,
    wrap: false,
    macro: false,
    names_behavior: 'none',
    system_same_as_user: false,
    sequences_as_stop_strings: false,
    user_alignment_message: '',
    activation_regex: '',
    skip_examples: false
  }));
}


export async function probeInstructTemplate({ backend, config, model, fetchImpl, signal }) {
  if (!backend || typeof backend.applyChatTemplate !== 'function') {
    throw new Error('This backend does not support prompt template probing');
  }

  let info = { source: '', caps: {}, model: '' };
  if (typeof backend.getChatTemplateInfo === 'function') {
    try {
      info = await backend.getChatTemplateInfo({ config, fetchImpl, signal });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
    }
  }

  const systemSupported = info.caps?.supports_system_role !== false;
  const system = sentinel('LTSYS');
  const userOne = sentinel('LTU1');
  const userTwo = sentinel('LTU2');
  const assistant = sentinel('LTA1');

  const render = (messages, addGenerationPrompt = true) => backend.applyChatTemplate({
    config,
    messages,
    addGenerationPrompt,
    fetchImpl,
    signal
  });

  let withSystem = systemSupported;
  let fullMessages = withSystem
    ? [
      { role: 'system', content: system },
      { role: 'user', content: userOne },
      { role: 'assistant', content: assistant },
      { role: 'user', content: userTwo }
    ]
    : [
      { role: 'user', content: userOne },
      { role: 'assistant', content: assistant },
      { role: 'user', content: userTwo }
    ];

  let fullPrompt;
  try {
    fullPrompt = await render(fullMessages);
    if (withSystem) singleIndex(fullPrompt, system);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
    withSystem = false;
    fullMessages = [
      { role: 'user', content: userOne },
      { role: 'assistant', content: assistant },
      { role: 'user', content: userTwo }
    ];
    fullPrompt = await render(fullMessages);
  }

  const fullNoGenerationPrompt = await render(fullMessages, false);
  const assistantEndMessages = withSystem
    ? [{ role: 'system', content: system }, { role: 'user', content: userOne }, { role: 'assistant', content: assistant }]
    : [{ role: 'user', content: userOne }, { role: 'assistant', content: assistant }];
  let assistantEndSuffix = '';
  try {
    const assistantEndPrompt = await render(assistantEndMessages, false);
    assistantEndSuffix = assistantEndPrompt.slice(singleIndex(assistantEndPrompt, assistant) + assistant.length);
  } catch (error) {
    if (error?.name === 'AbortError') throw error;
  }
  const userOneAt = singleIndex(fullPrompt, userOne);
  const assistantAt = singleIndex(fullPrompt, assistant);
  const userTwoAt = singleIndex(fullPrompt, userTwo);
  if (!(userOneAt < assistantAt && assistantAt < userTwoAt)) {
    throw new Error('Template probe sentinel order was not preserved');
  }

  const systemAt = withSystem ? singleIndex(fullPrompt, system) : -1;
  const storyPrefix = systemAt >= 0 ? fullPrompt.slice(0, systemAt) : '';
  const betweenSystemUser = systemAt >= 0
    ? fullPrompt.slice(systemAt + system.length, userOneAt)
    : fullPrompt.slice(0, userOneAt);
  const userToAssistant = fullPrompt.slice(userOneAt + userOne.length, assistantAt);
  const assistantToUser = fullPrompt.slice(assistantAt + assistant.length, userTwoAt);
  const lastOutput = fullPrompt.slice(userTwoAt + userTwo.length);
  const lastOutputNoGeneration = fullNoGenerationPrompt.slice(userTwoAt + userTwo.length);

  let storySuffix = '';
  let userPrefix = '';
  if (withSystem) {
    let systemSuffix = null;
    try {
      const systemPrompt = await render([{ role: 'system', content: system }], false);
      const systemAtOnly = singleIndex(systemPrompt, system);
      systemSuffix = systemPrompt.slice(systemAtOnly + system.length);
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      systemSuffix = null;
    }
    if (systemSuffix !== null && betweenSystemUser.startsWith(systemSuffix)) {
      storySuffix = systemSuffix;
      userPrefix = betweenSystemUser.slice(systemSuffix.length);
    } else {
      const length = commonSuffixLength(betweenSystemUser, assistantToUser);
      userPrefix = length > 0 ? assistantToUser.slice(-length) : '';
      storySuffix = betweenSystemUser.slice(0, betweenSystemUser.length - length);
    }
  } else {
    userPrefix = betweenSystemUser;
  }
  const assistantSuffix = assistantToUser.slice(0, assistantToUser.length - userPrefix.length);
  const userSuffix = userToAssistant.startsWith(lastOutputNoGeneration) && lastOutput.startsWith(lastOutputNoGeneration)
    ? lastOutputNoGeneration
    : '';
  const assistantPrefix = userSuffix ? userToAssistant.slice(userSuffix.length) : userToAssistant;
  const stopSource = assistantEndSuffix || assistantSuffix;
  const stop = stopSource.replace(/\s+$/, '') || stopSource;

  let systemSequence = '';
  if (withSystem) {
    const systemTwo = sentinel('LTSYS2');
    try {
      const doublePrompt = await render([
        { role: 'system', content: system },
        { role: 'system', content: systemTwo },
        { role: 'user', content: userOne },
        { role: 'assistant', content: assistant },
        { role: 'user', content: userTwo }
      ]);
      const systemOneAt = singleIndex(doublePrompt, system);
      const systemTwoAt = singleIndex(doublePrompt, systemTwo);
      const betweenSystems = doublePrompt.slice(systemOneAt + system.length, systemTwoAt);
      systemSequence = storySuffix && betweenSystems.startsWith(storySuffix)
        ? betweenSystems.slice(storySuffix.length)
        : betweenSystems;
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      systemSequence = storyPrefix;
    }
  }

  const semantic = semanticTemplate({
    model,
    info,
    storyPrefix,
    userPrefix,
    userSuffix,
    assistantPrefix,
    assistantSuffix,
    systemSequence,
    storySuffix,
    lastOutput,
    stop
  });
  let reasoning = await probeReasoningMarkers({
    backend,
    config,
    fetchImpl,
    signal,
    withSystem,
    system,
    user: userOne,
    assistantText: assistant,
    outputSequence: semantic.output_sequence,
    generationSequence: semantic.last_output_sequence || semantic.output_sequence
  });
  let inferred = false;
  if (!reasoning.start && !reasoning.end) {
    const fromLast = inferReasoningFromOutput(semantic.last_output_sequence);
    const fromOutput = fromLast ? null : inferReasoningFromOutput(semantic.output_sequence);
    const found = fromLast || fromOutput;
    if (found) {
      inferred = true;
      reasoning = { ...reasoning, start: found.start, end: found.end };
    }
  }
  if (!reasoning.start && !reasoning.end) {
    const toggleMessages = withSystem
      ? [{ role: 'system', content: system }, { role: 'user', content: userOne }]
      : [{ role: 'user', content: userOne }];
    const toggled = await probeReasoningByThinkingToggle({ backend, config, fetchImpl, signal, messages: toggleMessages });
    if (toggled) {
      inferred = true;
      reasoning = { ...reasoning, start: toggled.start, end: toggled.end };
    }
  }
  semantic.reasoning_start = reasoning.start;
  semantic.reasoning_end = reasoning.end;
  semantic.include_past_reasoning = reasoning.pastIncluded;
  const embeddedReasoning = `${reasoning.start}${reasoning.end}`;
  if (!inferred && reasoning.start && reasoning.end && semantic.output_sequence.endsWith(embeddedReasoning)) {
    semantic.output_sequence = semantic.output_sequence.slice(0, -embeddedReasoning.length);
    if (semantic.last_output_sequence === `${semantic.output_sequence}${reasoning.start}`) {
      semantic.last_output_sequence = '';
    }
  }
  const semanticPrompt = renderInstructPrompt(fullMessages, semantic, {
    charName: 'Character',
    userName: 'User'
  });
  const semanticDifference = firstDifference(fullPrompt, semanticPrompt);

  return {
    template: semantic,
    source: info.source || '',
    caps: isPlainObject(info.caps) ? info.caps : {},
    expected: fullPrompt,
    actual: semanticPrompt,
    match: !semanticDifference,
    difference: semanticDifference
  };
}
