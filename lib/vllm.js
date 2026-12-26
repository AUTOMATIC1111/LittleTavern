import { fetchJson } from './model-catalog.js';

export function serverRoot(baseUrl) {
  const url = new URL(baseUrl);
  url.pathname = url.pathname.replace(/\/+$/, '').replace(/\/v1$/, '');
  url.search = '';
  url.hash = '';
  return url.toString().replace(/\/+$/, '');
}

export function authHeaders(apiKey, headers = {}) {
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function postHeaders(apiKey) {
  return authHeaders(apiKey, {
    'Content-Type': 'application/json',
    Accept: 'application/json'
  });
}

// /tokenize and /detokenize live at the server root, not under /v1.
export async function tokenize({ config, body, fetchImpl, signal }) {
  return await fetchJson(fetchImpl, `${serverRoot(config.baseUrl)}/tokenize`, {
    method: 'POST',
    headers: postHeaders(config.apiKey),
    body: JSON.stringify(body),
    signal
  });
}

export async function detokenize({ config, body, fetchImpl, signal }) {
  return await fetchJson(fetchImpl, `${serverRoot(config.baseUrl)}/detokenize`, {
    method: 'POST',
    headers: postHeaders(config.apiKey),
    body: JSON.stringify(body),
    signal
  });
}

export function textOnlyMessages(messages) {
  return messages.map(message => {
    if (!Array.isArray(message.content)) return message;
    return {
      ...message,
      content: message.content
        .filter(part => part && part.type === 'text' && typeof part.text === 'string')
        .map(part => part.text)
        .join('\n')
    };
  });
}

export async function countTokens({ config, model, text, messages, addSpecial, fetchImpl, signal }) {
  const body = {};
  if (typeof model === 'string' && model) body.model = model;

  if (Array.isArray(messages)) {
    body.messages = textOnlyMessages(messages);
  } else {
    body.prompt = typeof text === 'string' ? text : '';
    body.add_special_tokens = addSpecial === true;
  }

  const data = await tokenize({ config, body, fetchImpl, signal });
  if (!Number.isFinite(data?.count)) throw new Error('vLLM returned no token count');
  return data.count;
}
