import { reactive } from 'vue';

const CATEGORIES = {
  card: { label: 'Character card', color: '#e0af68' },
  system: { label: 'System text', color: '#7aa2f7' },
  persona: { label: 'Persona', color: '#7dcfff' },
  character: { label: 'Character message', color: '#bb9af7' },
  response: { label: 'Model response', color: '#c7a9ff' },
  user: { label: 'User message', color: '#9ece6a' },
  reasoning: { label: 'Reasoning', color: '#f7768e' },
  'tool-call': { label: 'Tool call', color: '#89ddff' },
  tool: { label: 'Tool result', color: '#2ac3de' },
  tools: { label: 'Tools', color: '#ff9e64' },
  lorebook: { label: 'Lorebook', color: '#b9a3f7' },
  'author-note': { label: 'Author note', color: '#ffc777' },
  overhead: { label: 'Prompt overhead', color: '#565f89' },
  continuation: { label: 'Continuation prompt', color: '#f5c2a0' }
};

const FALLBACK_CATEGORY = { label: 'Other', color: '#565f89' };
const INLINE_NAME = /[A-Za-z0-9_-]/;

function inlineClosingIndex(text, start, closeTag) {
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      continue;
    }
    if (text.startsWith(closeTag, index)) return index;
  }
  return -1;
}

function stripInlineMacros(text, names) {
  const known = new Set(names);
  const source = String(text ?? '');
  if (known.size === 0) return source;
  let output = '';
  let fence = '';
  let index = 0;
  while (index < source.length) {
    if (!fence && (source.startsWith('```', index) || source.startsWith('~~~', index))) {
      fence = source.slice(index, index + 3);
      output += fence;
      index += 3;
      continue;
    }
    if (fence && source.startsWith(fence, index)) {
      const marker = fence;
      fence = '';
      output += marker;
      index += marker.length;
      continue;
    }
    if (!fence && source[index] === '<') {
      let cursor = index + 1;
      const start = cursor;
      while (cursor < source.length && INLINE_NAME.test(source[cursor])) cursor += 1;
      const name = source.slice(start, cursor);
      if (known.has(name)) {
        while (cursor < source.length && /\s/.test(source[cursor])) cursor += 1;
        if (source[cursor] === '>') {
          const closeTag = `</${name}>`;
          const close = inlineClosingIndex(source, cursor + 1, closeTag);
          if (close !== -1) {
            index = close + closeTag.length;
            continue;
          }
        } else if (source[cursor] === '/' && source[cursor + 1] === '>') {
          index = cursor + 2;
          continue;
        }
      }
    }
    output += source[index];
    index += 1;
  }
  return output;
}
const CACHE_COLOR = '#8b93a7';
const CELL_TOKENS = 100;
export const TOKEN_CACHE_LIMIT = 500;
const tokenCountCache = new Map();

export function cachedTokenCount(key) {
  if (!tokenCountCache.has(key)) return undefined;
  const value = tokenCountCache.get(key);
  tokenCountCache.delete(key);
  tokenCountCache.set(key, value);
  return value;
}

export function rememberTokenCount(key, value) {
  tokenCountCache.delete(key);
  tokenCountCache.set(key, value);
  while (tokenCountCache.size > TOKEN_CACHE_LIMIT) {
    tokenCountCache.delete(tokenCountCache.keys().next().value);
  }
}

function categoryInfo(category) {
  return CATEGORIES[category] || FALLBACK_CATEGORY;
}

function countWords(text) {
  const matches = String(text ?? '').match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.length : 0;
}

function formatCount(value) {
  if (!Number.isFinite(value)) return '0';
  if (value > 0 && value < 1) return '<1';
  if (value >= 1000000) return `${(value / 1000000).toFixed(1).replace(/\.0$/, '')}m`;
  if (value >= 1000) return `${(value / 1000).toFixed(value >= 10000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return String(Math.round(value));
}

function imageByteSize(url) {
  if (typeof url !== 'string') return null;
  if (!url.startsWith('data:')) return null;
  const comma = url.indexOf(',');
  if (comma === -1) return null;
  const header = url.slice(0, comma);
  const payload = url.slice(comma + 1);
  if (!header.includes(';base64')) return payload.length;
  const padding = payload.endsWith('==') ? 2 : (payload.endsWith('=') ? 1 : 0);
  return Math.max(0, Math.floor(payload.length * 3 / 4) - padding);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes)} B`;
}

export function statsFor(extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return [];

  const usage = extra.usage && typeof extra.usage === 'object' && !Array.isArray(extra.usage) ? extra.usage : null;
  const usageTotal = extra.usageTotal && typeof extra.usageTotal === 'object' && !Array.isArray(extra.usageTotal) ? extra.usageTotal : null;
  const timings = extra.timings && typeof extra.timings === 'object' && !Array.isArray(extra.timings) ? extra.timings : null;
  const timingsTotal = extra.timingsTotal && typeof extra.timingsTotal === 'object' && !Array.isArray(extra.timingsTotal) ? extra.timingsTotal : null;
  const promptTokens = Number.isFinite(usage?.prompt_tokens)
    ? usage.prompt_tokens
    : (Number.isFinite(timings?.prompt_n) ? timings.prompt_n : null);
  const completionTokens = Number.isFinite(usage?.completion_tokens)
    ? usage.completion_tokens
    : (Number.isFinite(timings?.predicted_n) ? timings.predicted_n : null);
  const totalTokens = Number.isFinite(usage?.total_tokens)
    ? usage.total_tokens
    : (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  const cachedTokens = Number.isFinite(usageTotal?.prompt_tokens_details?.cached_tokens)
    ? usageTotal.prompt_tokens_details.cached_tokens
    : (Number.isFinite(usage?.prompt_tokens_details?.cached_tokens)
      ? usage.prompt_tokens_details.cached_tokens
      : (Number.isFinite(timingsTotal?.cache_n)
        ? timingsTotal.cache_n
        : (Number.isFinite(timings?.cache_n) ? timings.cache_n : null)));
  const hasSeparateCached = Boolean(usageTotal || timingsTotal);
  const promptSpeed = Number.isFinite(timings?.prompt_per_second) ? timings.prompt_per_second : null;
  const predictedSpeed = Number.isFinite(timings?.predicted_per_second) ? timings.predicted_per_second : null;
  const promptMs = Number.isFinite(timings?.prompt_ms) ? timings.prompt_ms : null;
  const predictedMs = Number.isFinite(timings?.predicted_ms) ? timings.predicted_ms : null;

  const stats = [];
  if (promptTokens !== null) {
    stats.push({ key: 'prompt-tokens', kind: 'tokens', label: 'prompt', value: `${promptTokens} tok`, title: 'Prompt tokens' });
  }
  if (completionTokens !== null) {
    stats.push({ key: 'completion-tokens', kind: 'tokens', label: 'gen', value: `${completionTokens} tok`, title: 'Generated tokens' });
  }
  if (totalTokens !== null) {
    stats.push({ key: 'total-tokens', kind: 'tokens', label: 'total', value: `${totalTokens} tok`, title: 'Total tokens' });
  }
  if (cachedTokens !== null && cachedTokens > 0) {
    stats.push({
      key: 'cached-tokens',
      kind: 'tokens',
      label: hasSeparateCached ? 'cache reads' : 'cached',
      value: `${cachedTokens} tok`,
      title: hasSeparateCached ? 'Cached prompt tokens read across all requests' : 'Cached prompt tokens'
    });
  }
  if (promptSpeed !== null) {
    stats.push({
      key: 'prompt-speed',
      kind: 'speed',
      label: 'prompt speed',
      value: `${promptSpeed.toFixed(1)} t/s`,
      title: promptMs !== null ? `Prompt: ${promptMs} ms` : 'Prompt speed'
    });
  }
  if (predictedSpeed !== null) {
    stats.push({
      key: 'gen-speed',
      kind: 'speed',
      label: 'gen speed',
      value: `${predictedSpeed.toFixed(1)} t/s`,
      title: predictedMs !== null ? `Generation: ${predictedMs} ms` : 'Generation speed'
    });
  }
  if (typeof extra.model === 'string' && extra.model) {
    stats.push({ key: 'model', kind: 'model', label: 'model', value: extra.model, title: extra.model });
  }
  if (typeof extra.finish_reason === 'string' && extra.finish_reason) {
    stats.push({ key: 'finish', kind: 'finish', label: 'finish', value: extra.finish_reason, title: 'Generation stop reason' });
  }
  return stats;
}

function fallbackSegments(messages) {
  const segments = [];
  for (const message of messages || []) {
    if (typeof message?.content !== 'string') continue;
    segments.push({
      category: message.role === 'system' ? 'system' : message.role === 'user' ? 'user' : 'character',
      text: message.content
    });
    if (message.reasoning_content) {
      segments.push({ category: 'reasoning', text: message.reasoning_content });
    }
  }
  return segments;
}

function toolsText(tools) {
  if (!Array.isArray(tools)) return '';
  return tools
    .map(tool => {
      try {
        return JSON.stringify(tool);
      } catch {
        return '';
      }
    })
    .filter(Boolean)
    .join('\n');
}

function contextSegments(context) {
  const segments = Array.isArray(context?.segments) ? context.segments : fallbackSegments(context?.messages);
  const tools = toolsText(context?.tools);
  return tools ? [{ category: 'tools', text: tools }, ...segments] : segments;
}

function shouldCountSegment(segment, countReasoning) {
  if (segment.category !== 'reasoning') return true;
  return countReasoning || segment.sent === true;
}

function enrichGroup(counted, known) {
  const totalWords = counted.reduce((sum, segment) => sum + segment.words, 0);
  if (counted.length === 0) {
    return { segments: [], total: 0, unit: 'words', known: false, exactApplied: false };
  }

  const exactCount = counted.filter(segment => segment.exact !== null).length;
  const exactSum = counted.reduce((sum, segment) => sum + (segment.exact ?? 0), 0);

  if (exactCount === counted.length) {
    const segments = counted.map(segment => ({ ...segment, count: segment.exact, approx: false }));
    let total = exactSum;
    if (Number.isFinite(known) && known > exactSum) {
      segments.unshift({
        index: -1,
        group: 'prompt',
        category: 'overhead',
        text: '',
        words: 0,
        exact: null,
        count: known - exactSum,
        approx: false
      });
      total = known;
    }
    return {
      segments,
      total,
      unit: 'tok',
      known: true,
      exactApplied: true
    };
  }

  const useKnown = Number.isFinite(known) && known > 0;
  if (useKnown) {
    const canUseExact = exactCount > 0 && exactSum <= known;
    const estimatedSegments = canUseExact ? counted.filter(segment => segment.exact === null) : counted;
    const estimatedWords = estimatedSegments.reduce((sum, segment) => sum + segment.words, 0);
    const remainingTotal = canUseExact ? Math.max(0, known - exactSum) : known;
    const scale = estimatedWords > 0 ? remainingTotal / estimatedWords : 0;

    return {
      segments: counted.map(segment => {
        if (canUseExact && segment.exact !== null) {
          return { ...segment, count: segment.exact, approx: false };
        }
        return { ...segment, count: segment.words * scale, approx: true };
      }),
      total: known,
      unit: 'tok',
      known: true,
      exactApplied: canUseExact
    };
  }

  return {
    segments: counted.map(segment => ({ ...segment, count: segment.words, approx: false })),
    total: totalWords,
    unit: 'words',
    known: false,
    exactApplied: false
  };
}

function buildMap(counted, knownTokens, cachedCount) {
  if (counted.length === 0) {
    return { matrix: [], legend: [], cache: null, total: 0, unit: 'words', approx: false, known: false, exactApplied: false, cellTokens: CELL_TOKENS };
  }

  const group = enrichGroup(counted, knownTokens);
  const unit = group.unit;
  const enriched = group.segments;
  const total = group.total;
  const cachedPrompt = cachedCount === null || unit !== 'tok'
    ? null
    : Math.min(Math.max(cachedCount, 0), group.total);

  const legendCounter = new Map();
  for (const segment of enriched) {
    const entry = legendCounter.get(segment.category) || { count: 0, approx: false };
    entry.count += segment.count;
    entry.approx = entry.approx || segment.approx;
    legendCounter.set(segment.category, entry);
  }
  const legend = [...legendCounter.entries()]
    .map(([category, entry]) => {
      const info = categoryInfo(category);
      return {
        category,
        label: info.label,
        color: info.color,
        count: entry.count,
        value: `${entry.approx ? '~' : ''}${formatCount(entry.count)} ${unit}`
      };
    })
    .filter(item => item.count > 0)
    .sort((a, b) => b.count - a.count);

  const cellCount = Math.max(1, Math.ceil(total / CELL_TOKENS));
  const matrix = [];
  let segmentIndex = 0;
  let segmentUsed = 0;

  for (let cellIndex = 0; cellIndex < cellCount; cellIndex += 1) {
    const capacity = Math.min(CELL_TOKENS, total - cellIndex * CELL_TOKENS);
    if (capacity <= 0) break;

    let remaining = capacity;
    const parts = [];
    const cellStart = cellIndex * CELL_TOKENS;
    const cellEnd = cellStart + capacity;
    let cache = null;
    if (cachedPrompt !== null && cellStart < group.total) {
      const promptEnd = Math.min(cellEnd, group.total);
      cache = promptEnd > cachedPrompt ? 'uncached' : 'cached';
    }

    while (remaining > 0.0001 && segmentIndex < enriched.length) {
      const segment = enriched[segmentIndex];
      const segmentRemaining = segment.count - segmentUsed;
      if (segmentRemaining <= 0.0001) {
        segmentIndex += 1;
        segmentUsed = 0;
        continue;
      }
      const take = Math.min(remaining, segmentRemaining);
      const info = categoryInfo(segment.category);
      parts.push({
        category: segment.category,
        label: info.label,
        color: info.color,
        amount: take,
        approx: segment.approx
      });
      remaining -= take;
      segmentUsed += take;
      if (segmentUsed >= segment.count - 0.0001) {
        segmentIndex += 1;
        segmentUsed = 0;
      }
    }

    if (remaining > 0.0001) {
      parts.push({ category: null, label: 'Empty', color: 'transparent', amount: remaining, approx: false });
    }

    let dominantColor = CACHE_COLOR;
    let dominantAmount = 0;
    for (const part of parts) {
      if (!part.category || part.amount <= dominantAmount) continue;
      dominantColor = part.color;
      dominantAmount = part.amount;
    }

    const tooltipParts = parts
      .filter(part => part.category)
      .map(part => `${part.label}: ${part.approx ? '~' : ''}${formatCount(part.amount)} ${unit}`);

    matrix.push({
      index: cellIndex,
      parts,
      cache,
      cacheColor: dominantColor,
      tooltip: tooltipParts.length ? tooltipParts.join('\n') : 'No tokens'
    });
  }

  return {
    matrix,
    legend,
    cache: cachedPrompt === null ? null : {
      color: CACHE_COLOR,
      cached: cachedPrompt,
      uncached: Math.max(0, group.total - cachedPrompt),
      cachedLabel: `${formatCount(cachedPrompt)} ${unit}`,
      uncachedLabel: `${formatCount(Math.max(0, group.total - cachedPrompt))} ${unit}`
    },
    total,
    unit,
    approx: enriched.some(segment => segment.approx),
    known: group.known,
    exactApplied: group.exactApplied,
    cellTokens: CELL_TOKENS
  };
}

export function buildContextMap(context, exactCounts = {}, countReasoning = false) {
  const base = contextSegments(context);
  const startUsage = context?.extra?.startUsage;
  const usage = startUsage || context?.extra?.usage;
  const timings = context?.extra?.startTimings || context?.extra?.timings;
  const legacyMultiRequest = !startUsage && Boolean(context?.extra?.usageTotal);
  const knownPromptTokens = legacyMultiRequest
    ? null
    : (Number.isFinite(usage?.prompt_tokens)
      ? usage.prompt_tokens
      : (Number.isFinite(timings?.prompt_n) ? timings.prompt_n : null));
  const cachedTokens = Number.isFinite(usage?.prompt_tokens_details?.cached_tokens)
    ? usage.prompt_tokens_details.cached_tokens
    : (Number.isFinite(timings?.cache_n) ? timings.cache_n : null);

  const promptCounted = [];
  for (let index = 0; index < base.length; index += 1) {
    const segment = base[index];
    if (!shouldCountSegment(segment, countReasoning)) continue;
    const text = String(segment.text ?? '');
    const words = countWords(text);
    const exact = Number.isFinite(exactCounts[index])
      ? exactCounts[index]
      : (Number.isFinite(segment.exact) ? segment.exact : null);
    if (words === 0 && exact === null) continue;
    promptCounted.push({
      index,
      group: 'prompt',
      category: segment.category || 'other',
      text,
      words,
      exact
    });
  }

  return buildMap(promptCounted, knownPromptTokens, cachedTokens);
}

export function buildResponseMap(parts, exactCounts = {}) {
  const counted = [];
  const list = Array.isArray(parts) ? parts : [];

  for (let index = 0; index < list.length; index += 1) {
    const part = list[index];
    if (!part || typeof part !== 'object') continue;

    if (part.type === 'reasoning' || part.type === 'text') {
      const text = String(part.text ?? '');
      const words = countWords(text);
      const exact = Number.isFinite(exactCounts[`${index}:text`]) ? exactCounts[`${index}:text`] : null;
      if (words === 0 && exact === null) continue;
      counted.push({
        index,
        group: 'response',
        category: part.type === 'reasoning' ? 'reasoning' : 'response',
        text,
        words,
        exact
      });
      continue;
    }

    if (part.type === 'tool') {
      if (part.inline === true) continue;
      const callText = `${part.name || ''}(${part.arguments || ''})`;
      const callWords = countWords(callText);
      const callExact = Number.isFinite(exactCounts[`${index}:call`]) ? exactCounts[`${index}:call`] : null;
      if (callWords > 0 || callExact !== null) {
        counted.push({
          index,
          group: 'response',
          category: 'tool-call',
          text: callText,
          words: callWords,
          exact: callExact
        });
      }

      const resultText = String(part.result || part.display || part.error || '');
      const resultWords = countWords(resultText);
      const resultExact = Number.isFinite(exactCounts[`${index}:result`]) ? exactCounts[`${index}:result`] : null;
      if (resultWords > 0 || resultExact !== null) {
        counted.push({
          index,
          group: 'response',
          category: 'tool',
          text: resultText,
          words: resultWords,
          exact: resultExact
        });
      }
    }
  }

  return buildMap(counted, null, null);
}

export async function setup(api, extension) {
  const settings = await api.settings.createDraft({
    id: extension.id,
    defaults: { countReasoning: false },
    normalize: value => ({ countReasoning: value.countReasoning === true })
  });
  const impersonation = reactive({ context: null });

  const ContextTab = {
    props: ['context'],
    template: `
      <div class="context-tab">
        <header class="context-head">
          <h2>{{ targetTitle }}</h2>
          <p>{{ context.characterName }} · {{ context.userName }} · {{ context.messages.length }} prompt messages</p>
        </header>

        <div class="context-overview">
          <section class="context-column">
            <h3>Saved stats</h3>
            <div v-if="stats.length" class="context-stats">
              <div v-for="stat in stats" :key="stat.key" class="context-stat" :class="'context-stat-' + stat.kind" :title="stat.title">
                <span class="context-stat-label">{{ stat.label }}</span>
                <span class="context-stat-value">{{ stat.value }}</span>
              </div>
            </div>
            <p v-else class="context-empty">No stats saved for this message.</p>
          </section>

          <section class="context-column context-matrix-column">
            <div class="context-map-block">
              <div class="context-map-head">
                <h3>Context map</h3>
                <span class="context-token-count">{{ contextMap.total }} {{ contextMap.unit }}</span>
              </div>
              <div v-if="contextMap.matrix.length" class="context-matrix">
                <div v-for="cell in contextMap.matrix" :key="cell.index" class="context-cell" :class="{ 'context-cell-uncached': cell.cache === 'uncached' }" :style="cell.cache === 'uncached' ? { borderColor: cell.cacheColor } : null" :title="cell.tooltip">
                  <span v-for="(part, partIndex) in cell.parts" :key="partIndex" class="context-cell-part" :style="{ flexGrow: part.amount, backgroundColor: part.color }"></span>
                </div>
              </div>
              <p v-else class="context-empty">No context to visualize.</p>
            </div>

            <div class="context-map-block">
              <div class="context-map-head">
                <h3>Response map</h3>
                <span class="context-token-count">{{ responseMap.total }} {{ responseMap.unit }}</span>
              </div>
              <div v-if="responseMap.matrix.length" class="context-matrix">
                <div v-for="cell in responseMap.matrix" :key="cell.index" class="context-cell" :title="cell.tooltip">
                  <span v-for="(part, partIndex) in cell.parts" :key="partIndex" class="context-cell-part" :style="{ flexGrow: part.amount, backgroundColor: part.color }"></span>
                </div>
              </div>
              <p v-else class="context-empty">No response parts to visualize.</p>
            </div>
          </section>

          <section class="context-column">
            <h3>Legend</h3>
            <div v-if="contextMap.legend.length || contextMap.cache || responseMap.legend.length" class="context-legend">
              <template v-if="contextMap.legend.length || contextMap.cache">
                <div class="context-section-title">Context</div>
                <div v-for="item in contextMap.legend" :key="item.category" class="context-legend-item">
                  <span class="context-legend-swatch" :style="{ backgroundColor: item.color }"></span>
                  <span class="context-legend-label">{{ item.label }}</span>
                  <span class="context-legend-value">{{ item.value }}</span>
                </div>
                <template v-if="contextMap.cache">
                  <div class="context-legend-item">
                    <span class="context-legend-swatch" :style="{ backgroundColor: contextMap.cache.color }"></span>
                    <span class="context-legend-label">Cached</span>
                    <span class="context-legend-value">{{ contextMap.cache.cachedLabel }}</span>
                  </div>
                  <div class="context-legend-item">
                    <span class="context-legend-swatch context-legend-swatch-uncached" :style="{ backgroundColor: contextMap.cache.color, borderColor: contextMap.cache.color }"></span>
                    <span class="context-legend-label">Uncached</span>
                    <span class="context-legend-value">{{ contextMap.cache.uncachedLabel }}</span>
                  </div>
                </template>
              </template>
              <template v-if="responseMap.legend.length">
                <div class="context-section-title context-section-title-spaced">Response</div>
                <div v-for="item in responseMap.legend" :key="item.category" class="context-legend-item">
                  <span class="context-legend-swatch" :style="{ backgroundColor: item.color }"></span>
                  <span class="context-legend-label">{{ item.label }}</span>
                  <span class="context-legend-value">{{ item.value }}</span>
                </div>
              </template>
            </div>
            <p v-else class="context-empty">No categories.</p>
          </section>
        </div>

        <details class="context-raw">
          <summary>Request</summary>
          <div class="context-messages">
            <article v-if="toolNames.length" class="context-message tools">
              <span class="context-role">Tools</span>
              <ul class="context-tool-names">
                <li v-for="name in toolNames" :key="name">{{ name }}</li>
              </ul>
            </article>
            <article v-for="(entry, index) in context.messages" :key="index" class="context-message" :class="entry.role">
              <span class="context-role">{{ entry.role }}</span>
              <pre v-if="entry.reasoning_content" class="context-reasoning">{{ entry.reasoning_content }}</pre>
              <template v-if="Array.isArray(entry.content)">
                <template v-for="(part, partIndex) in entry.content" :key="partIndex">
                  <pre v-if="part && part.type === 'text' && part.text" class="context-content">{{ part.text }}</pre>
                  <p v-else-if="part && part.type === 'image_url'" class="context-image-note">{{ imagePartLabel(part) }}</p>
                </template>
              </template>
              <pre v-else-if="entry.content !== null && entry.content !== undefined && entry.content !== ''" class="context-content">{{ entry.content }}</pre>
              <div v-if="entry.tool_calls && entry.tool_calls.length" class="context-tool-calls">
                <div v-for="(call, callIndex) in entry.tool_calls" :key="callIndex" class="context-tool-call">
                  <span class="context-role">tool call {{ call.function && call.function.name }}</span>
                  <pre class="context-content">{{ call.function && call.function.arguments }}</pre>
                </div>
              </div>
            </article>
          </div>
        </details>

        <details v-if="outputParts.length" class="context-raw">
          <summary>Model output <span v-if="outputTotal > 0" class="context-token-count">{{ outputTotal }} tok</span></summary>
          <div class="context-messages">
            <template v-for="(entry, entryIndex) in outputView" :key="entryIndex">
              <template v-if="entry.type === 'tool'">
                <article class="context-message context-part tool-call">
                  <div class="context-part-head">
                    <span class="context-role">tool call {{ entry.part.name }}</span>
                    <span v-if="partCountLabel(entry.index, 'call')" class="context-token-count">{{ partCountLabel(entry.index, 'call') }}</span>
                  </div>
                  <pre v-if="entry.part.arguments" class="context-content">{{ entry.part.arguments }}</pre>
                </article>
                <article class="context-message context-part tool">
                  <div class="context-part-head">
                    <span class="context-role">result</span>
                    <span v-if="partCountLabel(entry.index, 'result')" class="context-token-count">{{ partCountLabel(entry.index, 'result') }}</span>
                  </div>
                  <pre class="context-content">{{ entry.part.display || entry.part.result || entry.part.error }}</pre>
                </article>
              </template>
              <article v-else class="context-message context-part" :class="entry.type === 'text' ? 'response' : entry.type">
                <div class="context-part-head">
                  <span class="context-role">{{ entry.type === 'text' ? 'response' : partLabel(entry.part) }}</span>
                  <span v-if="outputViewCount(entry)" class="context-token-count">{{ outputViewCount(entry) }} tok</span>
                </div>
                <pre class="context-content">{{ entry.type === 'text' ? entry.text : entry.part.text }}</pre>
              </article>
            </template>
          </div>
        </details>

        <details v-if="rawResponse !== null" class="context-raw">
          <summary>Final response text <span v-if="rawTotal > 0" class="context-token-count">{{ rawTotal }} tok</span></summary>
          <div class="context-messages">
            <article class="context-message assistant">
              <div v-if="rawReasoning" class="context-part-head">
                <span class="context-role">reasoning</span>
                <span v-if="rawCounts.reasoning !== null" class="context-token-count">{{ rawCounts.reasoning }} tok</span>
              </div>
              <pre v-if="rawReasoning" class="context-reasoning">{{ rawReasoning }}</pre>
              <div class="context-part-head">
                <span class="context-role">response</span>
                <span v-if="rawCounts.response !== null" class="context-token-count">{{ rawCounts.response }} tok</span>
              </div>
              <pre class="context-content">{{ rawResponse }}</pre>
            </article>
          </div>
        </details>

        <details class="context-raw">
          <summary>Raw prompt JSON</summary>
          <pre>{{ rawJson }}</pre>
        </details>
      </div>
    `,
    data() {
      return {
        exactCounts: {},
        exactStatus: 'pending',
        outputCounts: {},
        outputStatus: 'pending',
        rawCounts: { reasoning: null, response: null },
        disposed: false
      };
    },
    mounted() {
      this.refineCounts();
      this.refineOutputCounts();
      this.refineRawCounts();
    },
    beforeUnmount() {
      this.disposed = true;
    },
    computed: {
      targetTitle() {
        const number = String(this.context.targetIndex + 1).padStart(3, '0');
        if (this.context.stored) return `Saved prompt for message #${number}`;
        return this.context.targetIsUser
          ? `Context including message #${number}`
          : `Context before message #${number}`;
      },
      stats() {
        return statsFor(this.context.extra);
      },
      countReasoning() {
        return settings.applied.countReasoning;
      },
      contextMap() {
        return buildContextMap(this.context, this.exactCounts, this.countReasoning);
      },
      responseMap() {
        return buildResponseMap(this.outputParts, this.outputCounts);
      },
      outputParts() {
        const parts = this.context?.extra?.parts;
        return Array.isArray(parts) ? parts : [];
      },
      inlineToolNames() {
        try {
          return api.tools.list().filter(tool => tool.inline === true).map(tool => tool.name);
        } catch {
          return [];
        }
      },
      outputView() {
        const view = [];
        this.outputParts.forEach((part, index) => {
          if (!part || typeof part !== 'object') return;
          if (part.type === 'tool' && part.inline === true) return;
          if (part.type === 'text') {
            const text = stripInlineMacros(String(part.text ?? ''), this.inlineToolNames);
            const last = view[view.length - 1];
            if (last && last.type === 'text') {
              last.text += text;
              last.indices.push(index);
              return;
            }
            if (text) view.push({ type: 'text', text, indices: [index] });
            return;
          }
          view.push({ type: part.type, part, index, indices: [index] });
        });
        return view;
      },
      outputTotal() {
        let total = 0;
        for (const value of Object.values(this.outputCounts)) {
          if (Number.isFinite(value)) total += value;
        }
        return total;
      },
      rawResponse() {
        const value = this.context?.extra?.rawResponse;
        if (typeof value === 'string') return value;
        if (this.context?.mode === 'impersonate' || this.context?.targetIsUser) return null;
        let message = null;
        try {
          message = api.messages.get()[this.context?.targetIndex];
        } catch {
          return null;
        }
        if (!message || message.is_user || message.is_system) return null;
        return typeof message.mes === 'string' ? message.mes : null;
      },
      rawReasoning() {
        const extra = this.context?.extra;
        if (typeof extra?.reasoning === 'string') return extra.reasoning;
        if (typeof extra?.reasoning_content === 'string') return extra.reasoning_content;
        return '';
      },
      rawJson() {
        return JSON.stringify(this.context.messages, null, 2);
      },
      rawTotal() {
        let total = 0;
        for (const value of Object.values(this.rawCounts)) {
          if (Number.isFinite(value)) total += value;
        }
        return total;
      },
      toolNames() {
        const tools = Array.isArray(this.context.tools) ? this.context.tools : [];
        return tools
          .map(tool => (typeof tool?.function?.name === 'string' ? tool.function.name.trim() : ''))
          .filter(Boolean);
      }
    },
    methods: {
      partLabel(part) {
        if (part.type === 'tool') return `${part.inline ? 'inline macro' : 'tool call'} ${part.name || ''}`.trim();
        if (part.type === 'reasoning') return 'reasoning';
        if (part.type === 'text') return 'response';
        return part.type || 'output';
      },
      partCountLabel(partIndex, key) {
        const value = this.outputCounts[`${partIndex}:${key}`];
        return Number.isFinite(value) ? `${value} tok` : '';
      },
      outputViewCount(entry) {
        let total = 0;
        let count = 0;
        for (const index of entry.indices) {
          const value = this.outputCounts[`${index}:text`];
          if (!Number.isFinite(value)) continue;
          total += value;
          count += 1;
        }
        return count > 0 ? total : '';
      },
      imagePartLabel(part) {
        const size = formatBytes(imageByteSize(part?.image_url?.url));
        return size ? `Attached image, ${size}` : 'Attached image';
      },
      async countExact(text) {
        const model = typeof this.context.extra?.model === 'string' ? this.context.extra.model : '';
        const cacheKey = `${model}
${text}`;
        const cached = cachedTokenCount(cacheKey);
        if (cached !== undefined) return cached;
        try {
          const result = await api.tokens.count(text, { model, addSpecial: false });
          const count = Number.isFinite(result?.count) ? result.count : null;
          if (count !== null) rememberTokenCount(cacheKey, count);
          return count;
        } catch {
          return null;
        }
      },
      async refineRawCounts() {
        const targets = [];
        if (this.rawReasoning) targets.push({ key: 'reasoning', text: this.rawReasoning });
        if (this.rawResponse) targets.push({ key: 'response', text: this.rawResponse });
        if (targets.length === 0) return;
        await Promise.all(targets.map(async ({ key, text }) => {
          const count = await this.countExact(text);
          if (this.disposed || count === null) return;
          this.rawCounts[key] = count;
        }));
      },
      async refineOutputCounts() {
        const parts = Array.isArray(this.context?.extra?.parts) ? this.context.extra.parts : [];
        if (parts.length === 0) {
          this.outputStatus = 'unavailable';
          return;
        }

        const targets = [];
        parts.forEach((part, index) => {
          if (part.type === 'reasoning' || part.type === 'text') {
            const text = String(part.text ?? '');
            if (text.trim()) targets.push({ key: `${index}:text`, text });
            return;
          }
          if (part.type === 'tool') {
            if (part.inline === true) return;
            const callText = `${part.name || ''} ${part.arguments || ''}`.trim();
            if (callText) targets.push({ key: `${index}:call`, text: callText });
            const resultText = String(part.result || part.display || part.error || '');
            if (resultText.trim()) targets.push({ key: `${index}:result`, text: resultText });
          }
        });

        if (targets.length === 0) {
          this.outputStatus = 'unavailable';
          return;
        }

        this.outputStatus = 'loading';
        let success = 0;
        let failure = 0;

        await Promise.all(targets.map(async ({ key, text }) => {
          const count = await this.countExact(text);
          if (this.disposed) return;
          if (count === null) {
            failure += 1;
            return;
          }
          this.outputCounts[key] = count;
          success += 1;
        }));

        if (this.disposed) return;
        this.outputStatus = success > 0 ? (failure > 0 ? 'partial' : 'done') : 'unavailable';
      },
      async refineCounts() {
        const usage = this.context?.extra?.usage;
        const timings = this.context?.extra?.timings;
        const known = Number.isFinite(usage?.prompt_tokens) || Number.isFinite(timings?.prompt_n);
        if (!known) {
          this.exactStatus = 'skipped';
          return;
        }

        const targets = contextSegments(this.context)
          .map((segment, index) => ({ segment, index }))
          .filter(({ segment }) => {
            if (!String(segment.text ?? '').trim()) return false;
            return shouldCountSegment(segment, this.countReasoning);
          });

        if (targets.length === 0) {
          this.exactStatus = 'unavailable';
          return;
        }

        const model = typeof this.context.extra?.model === 'string' ? this.context.extra.model : '';
        let success = 0;
        let failure = 0;

        await Promise.all(targets.map(async ({ segment, index }) => {
          const text = String(segment.text ?? '');
          const cacheKey = `${model}
${text}`;
          const cached = cachedTokenCount(cacheKey);
          if (cached !== undefined) {
            if (!this.disposed) {
              this.exactCounts[index] = cached;
              success += 1;
            }
            return;
          }

          try {
            const result = await api.tokens.count(text, { model, addSpecial: false });
            if (this.disposed) return;
            const count = Number.isFinite(result?.count) ? result.count : null;
            if (count === null) {
              failure += 1;
              return;
            }
            rememberTokenCount(cacheKey, count);
            this.exactCounts[index] = count;
            success += 1;
          } catch {
            failure += 1;
          }
        }));

        if (this.disposed) return;
        this.exactStatus = success > 0 ? (failure > 0 ? 'partial' : 'done') : 'unavailable';
      }
    }
  };

  function openContext(context) {
    api.ui.openTemporaryTab({
      label: 'Context',
      icon: 'icon-context',
      component: ContextTab,
      props: { context }
    });
  }

  const ContextButton = {
    props: ['message', 'index'],
    template: `
      <button
        type="button"
        class="message-action"
        title="Show prompt context"
        aria-label="Show prompt context"
        :disabled="busy"
        @click="show"
      >
        <span class="icon icon-context" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      busy() {
        return api.activity.busy.value;
      }
    },
    methods: {
      async show() {
        if (this.busy) return;
        api.activity.begin('message-context');
        try {
          const context = await api.context.forMessage(this.index);
          openContext(context);
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          api.activity.end('message-context');
        }
      }
    }
  };

  const ImpersonationContextButton = {
    template: `
      <button
        type="button"
        class="message-action"
        title="Show impersonation context"
        aria-label="Show impersonation context"
        @click="show"
      >
        <span class="icon icon-context" aria-hidden="true"></span>
      </button>
    `,
    methods: {
      show() {
        if (impersonation.context) openContext(impersonation.context);
      }
    }
  };

  const ContextSettings = {
    template: `
      <label class="settings-option" :class="{ 'changed-field': changed }">
        <input
          type="checkbox"
          :checked="countReasoning"
          aria-label="Count Reasoning in Context"
          @change="setCountReasoning"
        >
        <span class="settings-option-text">
          <span class="settings-option-title">Count Reasoning in Context</span>
          <span class="settings-option-description">Include reasoning blocks when calculating context token totals and the context map. Reasoning from tool call rounds is always counted because it is sent back to the model. Backends may strip other reasoning from the actual model context. Off by default.</span>
        </span>
      </label>
    `,
    computed: {
      countReasoning() {
        return settings.draft.countReasoning;
      },
      changed() {
        return settings.changed('countReasoning');
      }
    },
    methods: {
      setCountReasoning(event) {
        settings.draft.countReasoning = event.target.checked;
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({
      id: 'message-context.button',
      component: ContextButton,
      scope: 'message',
      menu: false,
      label: 'Context',
      icon: 'icon-context',
      order: 20
    }),
    api.ui.registerAnchor({
      id: 'message-context.impersonation',
      anchor: 'chat.composer.reasoning.actions',
      component: ImpersonationContextButton,
      when: () => Boolean(impersonation.context)
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: ContextSettings,
      category: 'context',
      order: 20
    }),
    settings.dispose,
    api.events.on('impersonateContext', payload => {
      impersonation.context = payload?.context && typeof payload.context === 'object' ? payload.context : null;
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
