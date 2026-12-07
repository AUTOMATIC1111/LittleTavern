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

export function normalizeOpenAiTextLogprobs(choice) {
  const logprobs = choice?.logprobs;
  if (!logprobs || !Array.isArray(logprobs.tokens)) return [];
  const tokenLogprobs = Array.isArray(logprobs.token_logprobs) ? logprobs.token_logprobs : [];
  const topLogprobs = Array.isArray(logprobs.top_logprobs) ? logprobs.top_logprobs : [];
  return logprobs.tokens.map((token, index) => {
    if (typeof token !== 'string' || !token) return null;
    const logprob = Number.isFinite(tokenLogprobs[index]) ? tokenLogprobs[index] : null;
    const top = topLogprobs[index];
    const alternatives = top && typeof top === 'object' && !Array.isArray(top)
      ? Object.entries(top)
        .map(([alternativeText, alternativeLogprob]) => {
          if (!alternativeText) return null;
          const value = Number.isFinite(alternativeLogprob) ? alternativeLogprob : null;
          return {
            token: alternativeText,
            logprob: value,
            probability: probabilityOf(value)
          };
        })
        .filter(Boolean)
      : [];
    return {
      token,
      logprob,
      probability: probabilityOf(logprob),
      alternatives
    };
  }).filter(Boolean);
}
