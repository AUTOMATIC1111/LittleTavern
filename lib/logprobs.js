function probabilityOf(logprob) {
  return Number.isFinite(logprob) ? Math.exp(logprob) : null;
}

function normalizeToken(token) {
  if (!token || typeof token !== 'object') return null;
  const text = typeof token.token === 'string' ? token.token : '';
  if (!text) return null;
  const logprob = Number.isFinite(token.logprob) ? token.logprob : null;
  const alternatives = Array.isArray(token.top_logprobs)
    ? token.top_logprobs
      .map(alternative => {
        if (!alternative || typeof alternative !== 'object') return null;
        const alternativeText = typeof alternative.token === 'string' ? alternative.token : '';
        if (!alternativeText) return null;
        const alternativeLogprob = Number.isFinite(alternative.logprob) ? alternative.logprob : null;
        return {
          token: alternativeText,
          logprob: alternativeLogprob,
          probability: probabilityOf(alternativeLogprob)
        };
      })
      .filter(Boolean)
    : [];
  return { token: text, logprob, probability: probabilityOf(logprob), alternatives };
}

export function openAiLogprobsRequest(count) {
  return { logprobs: true, top_logprobs: count };
}

export function normalizeOpenAiLogprobs(choice) {
  const content = choice?.logprobs?.content;
  if (!Array.isArray(content)) return [];
  return content.map(normalizeToken).filter(Boolean);
}
