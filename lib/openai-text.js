import { isPlainObject } from './objects.js';
import { normalizeOpenAiLogprobs, normalizeOpenAiTextLogprobs } from './logprobs.js';
import { readSseData } from './sse.js';
import { upstreamErrorMessage } from './net.js';

function choiceLogprobs(choice) {
  const tokens = normalizeOpenAiTextLogprobs(choice);
  if (tokens.length > 0) return tokens;
  // llama.cpp /v1/completions returns content-shaped logprobs even on the text route.
  return normalizeOpenAiLogprobs(choice);
}

function choiceText(choice) {
  if (typeof choice?.text === 'string') return choice.text;
  if (typeof choice?.delta?.content === 'string') return choice.delta.content;
  if (typeof choice?.message?.content === 'string') return choice.message.content;
  return '';
}

function completionEvents(parsed, model, fallbackModel) {
  const events = [];
  const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
  const text = choiceText(choice);
  if (text) events.push({ type: 'delta', text });
  if (isPlainObject(parsed.usage)) events.push({ type: 'usage', usage: parsed.usage });
  const tokens = choiceLogprobs(choice);
  if (tokens.length > 0) events.push({ type: 'logprobs', tokens });
  const done = {
    type: 'done',
    finishReason: choice?.finish_reason ?? null,
    usage: isPlainObject(parsed.usage) ? parsed.usage : null,
    model: typeof parsed.model === 'string' && parsed.model ? parsed.model : (model || fallbackModel || '')
  };
  if (isPlainObject(parsed.timings)) done.timings = parsed.timings;
  events.push(done);
  return events;
}

export async function* streamOpenAiTextCompletion({ upstream, model = '', fallbackModel = '', onActivity }) {
  yield { type: 'start', model: model || fallbackModel || '' };

  const contentType = (upstream.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('application/json')) {
    if (typeof onActivity === 'function') onActivity();
    let parsed;
    try {
      parsed = JSON.parse(await upstream.text());
    } catch {
      throw new Error('Provider returned invalid JSON');
    }
    if (!isPlainObject(parsed)) throw new Error('Provider returned invalid JSON');
    if (parsed.error) throw new Error(upstreamErrorMessage(parsed.error));
    for (const event of completionEvents(parsed, model, fallbackModel)) yield event;
    return;
  }

  let finishReason = null;
  let usage = null;
  let timings = null;
  let responseModel = model || fallbackModel || '';

  for await (const payload of readSseData(upstream.body, onActivity)) {
    if (payload === '[DONE]') break;
    let parsed;
    try {
      parsed = JSON.parse(payload);
    } catch {
      throw new Error('Provider sent malformed stream data');
    }
    if (!isPlainObject(parsed)) throw new Error('Provider sent malformed stream data');
    if (parsed.error) throw new Error(upstreamErrorMessage(parsed.error));

    if (typeof parsed.model === 'string' && parsed.model) responseModel = parsed.model;
    if (isPlainObject(parsed.timings)) timings = parsed.timings;

    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
    if (choice) {
      const text = choiceText(choice);
      if (text) yield { type: 'delta', text };
      if (typeof choice.finish_reason === 'string') finishReason = choice.finish_reason;
      const tokens = choiceLogprobs(choice);
      if (tokens.length > 0) yield { type: 'logprobs', tokens };
    }

    if (isPlainObject(parsed.usage)) {
      usage = parsed.usage;
      yield { type: 'usage', usage };
    }
  }

  const done = { type: 'done', finishReason, usage, model: responseModel };
  if (timings) done.timings = timings;
  yield done;
}
