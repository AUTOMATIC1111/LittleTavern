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
  continuation: { label: 'Continuation prompt', color: '#f5c2a0' }
};

const FALLBACK_CATEGORY = { label: 'Other', color: '#565f89' };
const CACHE_COLOR = '#8b93a7';
const CELL_TOKENS = 100;
const tokenCountCache = new Map();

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

function statsFor(extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) return [];

  const usage = extra.usage && typeof extra.usage === 'object' && !Array.isArray(extra.usage) ? extra.usage : null;
  const timings = extra.timings && typeof extra.timings === 'object' && !Array.isArray(extra.timings) ? extra.timings : null;
  const promptTokens = Number.isFinite(usage?.prompt_tokens)
    ? usage.prompt_tokens
    : (Number.isFinite(timings?.prompt_n) ? timings.prompt_n : null);
  const completionTokens = Number.isFinite(usage?.completion_tokens)
    ? usage.completion_tokens
    : (Number.isFinite(timings?.predicted_n) ? timings.predicted_n : null);
  const totalTokens = Number.isFinite(usage?.total_tokens)
    ? usage.total_tokens
    : (promptTokens !== null && completionTokens !== null ? promptTokens + completionTokens : null);
  const cachedTokens = Number.isFinite(usage?.prompt_tokens_details?.cached_tokens)
    ? usage.prompt_tokens_details.cached_tokens
    : (Number.isFinite(timings?.cache_n) ? timings.cache_n : null);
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
    stats.push({ key: 'cached-tokens', kind: 'tokens', label: 'cached', value: `${cachedTokens} tok`, title: 'Cached prompt tokens' });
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

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function schemaType(schema) {
  if (!isPlainObject(schema)) return '';
  if (typeof schema.type === 'string') {
    if (schema.type === 'array' && isPlainObject(schema.items) && typeof schema.items.type === 'string') {
      return `array<${schema.items.type}>`;
    }
    return schema.type;
  }
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  return '';
}

function schemaValues(schema) {
  return Array.isArray(schema?.enum)
    ? schema.enum.map(value => (typeof value === 'string' ? value : JSON.stringify(value)))
    : [];
}

function schemaDefault(schema) {
  return schema?.default === undefined ? '' : JSON.stringify(schema.default);
}

function toolParameterRows(schema, prefix = '', depth = 0, rows = []) {
  if (!isPlainObject(schema) || !isPlainObject(schema.properties)) return rows;
  const required = new Set(Array.isArray(schema.required) ? schema.required : []);
  for (const [key, value] of Object.entries(schema.properties)) {
    if (!isPlainObject(value)) continue;
    const name = prefix ? `${prefix}.${key}` : key;
    rows.push({
      key: `${name}:${depth}`,
      name,
      depth,
      type: schemaType(value),
      required: required.has(key),
      description: typeof value.description === 'string' ? value.description : '',
      values: schemaValues(value),
      fallback: schemaDefault(value)
    });
    toolParameterRows(value, name, depth + 1, rows);
    if (isPlainObject(value.items)) toolParameterRows(value.items, `${name}[]`, depth + 1, rows);
  }
  return rows;
}

function toolViews(tools) {
  return (Array.isArray(tools) ? tools : []).map(tool => {
    const fn = isPlainObject(tool?.function) ? tool.function : {};
    return {
      name: typeof fn.name === 'string' ? fn.name : '',
      type: typeof tool?.type === 'string' ? tool.type : '',
      description: typeof fn.description === 'string' ? fn.description : '',
      parameters: toolParameterRows(fn.parameters)
    };
  });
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

const ESTIMATE_TOKENS_PER_WORD = 1.35;

function enrichGroup(counted, known) {
  const totalWords = counted.reduce((sum, segment) => sum + segment.words, 0);
  if (counted.length === 0) {
    return { segments: [], total: 0, unit: 'words', known: false, exactApplied: false };
  }

  const exactCount = counted.filter(segment => segment.exact !== null).length;
  const exactSum = counted.reduce((sum, segment) => sum + (segment.exact ?? 0), 0);

  if (exactCount === counted.length) {
    return {
      segments: counted.map(segment => ({ ...segment, count: segment.exact, approx: false })),
      total: exactSum,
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

function convertGroup(group, unit) {
  if (group.unit === unit) return group;
  if (unit === 'tok') {
    return {
      ...group,
      segments: group.segments.map(segment => ({
        ...segment,
        count: segment.count * ESTIMATE_TOKENS_PER_WORD,
        approx: true
      })),
      total: group.total * ESTIMATE_TOKENS_PER_WORD,
      unit: 'tok'
    };
  }
  return group;
}

function buildContextMap(context, exactCounts = {}, countReasoning = false, extraSegments = []) {
  const base = Array.isArray(context?.segments) ? context.segments : fallbackSegments(context?.messages);
  const promptSource = countReasoning ? base : base.filter(segment => segment.category !== 'reasoning');
  const outputSource = countReasoning ? extraSegments : extraSegments.filter(segment => segment.category !== 'reasoning');
  const usage = context?.extra?.usage;
  const timings = context?.extra?.timings;
  const knownPromptTokens = Number.isFinite(usage?.prompt_tokens)
    ? usage.prompt_tokens
    : (Number.isFinite(timings?.prompt_n) ? timings.prompt_n : null);
  const knownOutputTokens = Number.isFinite(usage?.completion_tokens)
    ? usage.completion_tokens
    : (Number.isFinite(timings?.predicted_n) ? timings.predicted_n : null);
  const cachedTokens = Number.isFinite(usage?.prompt_tokens_details?.cached_tokens)
    ? usage.prompt_tokens_details.cached_tokens
    : (Number.isFinite(timings?.cache_n) ? timings.cache_n : null);

  const promptCounted = [];
  promptSource.forEach((segment, index) => {
    const text = String(segment.text ?? '');
    const words = countWords(text);
    const exact = Number.isFinite(exactCounts[index])
      ? exactCounts[index]
      : (Number.isFinite(segment.exact) ? segment.exact : null);
    if (words === 0 && exact === null) return;
    promptCounted.push({
      index,
      group: 'prompt',
      category: segment.category || 'other',
      text,
      words,
      exact
    });
  });

  const outputCounted = [];
  outputSource.forEach((segment, index) => {
    const text = String(segment.text ?? '');
    const words = countWords(text);
    const exact = Number.isFinite(segment.exact) ? segment.exact : null;
    if (words === 0 && exact === null) return;
    outputCounted.push({
      index: promptSource.length + index,
      group: 'output',
      category: segment.category || 'other',
      text,
      words,
      exact
    });
  });

  if (promptCounted.length === 0 && outputCounted.length === 0) {
    return { matrix: [], legend: [], cache: null, total: 0, unit: 'words', approx: false, known: false, exactApplied: false, cellTokens: CELL_TOKENS };
  }

  const promptGroup = enrichGroup(promptCounted, knownPromptTokens);
  const outputGroup = enrichGroup(outputCounted, knownOutputTokens);
  const unit = promptGroup.unit === 'tok' || outputGroup.unit === 'tok' ? 'tok' : 'words';
  const promptConverted = convertGroup(promptGroup, unit);
  const outputConverted = convertGroup(outputGroup, unit);
  const enriched = [...promptConverted.segments, ...outputConverted.segments];
  const total = promptConverted.total + outputConverted.total;
  const cachedPrompt = cachedTokens === null || unit !== 'tok'
    ? null
    : Math.min(Math.max(cachedTokens, 0), promptConverted.total);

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
    if (cachedPrompt !== null && cellStart < promptConverted.total) {
      const promptEnd = Math.min(cellEnd, promptConverted.total);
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
      uncached: Math.max(0, promptConverted.total - cachedPrompt),
      cachedLabel: `${formatCount(cachedPrompt)} ${unit}`,
      uncachedLabel: `${formatCount(Math.max(0, promptConverted.total - cachedPrompt))} ${unit}`
    },
    total,
    unit,
    approx: enriched.some(segment => segment.approx),
    known: promptConverted.known || outputConverted.known,
    exactApplied: promptConverted.exactApplied || outputConverted.exactApplied,
    cellTokens: CELL_TOKENS
  };
}

export async function setup(api, extension) {
  const settings = reactive({ countReasoning: false });
  try {
    const stored = await api.storage.get(extension.id);
    settings.countReasoning = stored.countReasoning === true;
  } catch (error) {
    console.error('Failed to load message context settings', error);
  }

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
            <h3>Context map</h3>
            <div v-if="contextMap.matrix.length" class="context-matrix">
              <div v-for="cell in contextMap.matrix" :key="cell.index" class="context-cell" :class="{ 'context-cell-uncached': cell.cache === 'uncached' }" :style="cell.cache === 'uncached' ? { borderColor: cell.cacheColor } : null" :title="cell.tooltip">
                <span v-for="(part, partIndex) in cell.parts" :key="partIndex" class="context-cell-part" :style="{ flexGrow: part.amount, backgroundColor: part.color }"></span>
              </div>
            </div>
            <p v-else class="context-empty">No context to visualize.</p>
          </section>

          <section class="context-column">
            <h3>Legend</h3>
            <div v-if="contextMap.legend.length || contextMap.cache" class="context-legend">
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
            </div>
            <p v-else class="context-empty">No categories.</p>
          </section>
        </div>

        <details class="context-raw">
          <summary>Request</summary>
          <div class="context-messages">
            <article v-for="(entry, index) in context.messages" :key="index" class="context-message" :class="entry.role">
              <span class="context-role">{{ entry.role }}</span>
              <pre v-if="entry.reasoning_content" class="context-reasoning">{{ entry.reasoning_content }}</pre>
              <pre v-if="entry.content !== null && entry.content !== undefined && entry.content !== ''" class="context-content">{{ entry.content }}</pre>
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
            <template v-for="(part, partIndex) in outputParts" :key="partIndex">
              <template v-if="part.type === 'tool'">
                <article class="context-message context-part tool-call">
                  <div class="context-part-head">
                    <span class="context-role">tool call {{ part.name }}</span>
                    <span v-if="partCountLabel(partIndex, 'call')" class="context-token-count">{{ partCountLabel(partIndex, 'call') }}</span>
                  </div>
                  <pre v-if="part.arguments" class="context-content">{{ part.arguments }}</pre>
                </article>
                <article class="context-message context-part tool">
                  <div class="context-part-head">
                    <span class="context-role">result</span>
                    <span v-if="partCountLabel(partIndex, 'result')" class="context-token-count">{{ partCountLabel(partIndex, 'result') }}</span>
                  </div>
                  <pre class="context-content">{{ part.display || part.result || part.error }}</pre>
                </article>
              </template>
              <article v-else class="context-message context-part" :class="part.type === 'text' ? 'response' : part.type">
                <div class="context-part-head">
                  <span class="context-role">{{ partLabel(part) }}</span>
                  <span v-if="partCountLabel(partIndex, 'text')" class="context-token-count">{{ partCountLabel(partIndex, 'text') }}</span>
                </div>
                <pre class="context-content">{{ part.text }}</pre>
              </article>
            </template>
          </div>
        </details>

        <details v-if="rawResponse !== null" class="context-raw">
          <summary>Model response</summary>
          <div class="context-messages">
            <article class="context-message assistant">
              <span class="context-role">assistant</span>
              <pre v-if="rawReasoning" class="context-reasoning">{{ rawReasoning }}</pre>
              <pre class="context-content">{{ rawResponse }}</pre>
            </article>
          </div>
        </details>

        <details class="context-raw">
          <summary>Raw prompt JSON</summary>
          <pre>{{ rawJson }}</pre>
        </details>

        <details v-if="tools.length" class="context-raw">
          <summary>Tool definitions <span class="context-token-count">{{ tools.length }}</span></summary>
          <div class="context-tools">
            <article v-for="tool in tools" :key="tool.name" class="context-tool">
              <header class="context-tool-head">
                <span class="context-tool-name">{{ tool.name }}</span>
                <span v-if="tool.type" class="context-tool-type">{{ tool.type }}</span>
              </header>
              <p v-if="tool.description" class="context-tool-description">{{ tool.description }}</p>
              <div v-if="tool.parameters.length" class="context-tool-params">
                <div v-for="param in tool.parameters" :key="param.key" class="context-tool-param" :style="{ paddingLeft: (0.45 + param.depth * 0.9) + 'rem' }">
                  <div class="context-tool-param-head">
                    <code class="context-tool-param-name">{{ param.name }}</code>
                    <span v-if="param.type" class="context-tool-param-type">{{ param.type }}</span>
                    <span v-if="param.required" class="context-tool-param-required">required</span>
                  </div>
                  <p v-if="param.description" class="context-tool-param-description">{{ param.description }}</p>
                  <p v-if="param.values.length" class="context-tool-param-meta">values: {{ param.values.join(', ') }}</p>
                  <p v-if="param.fallback" class="context-tool-param-meta">default: {{ param.fallback }}</p>
                </div>
              </div>
              <p v-else class="context-tool-empty">No parameters.</p>
            </article>
          </div>
        </details>

        <details v-if="tools.length" class="context-raw">
          <summary>Tool definitions JSON</summary>
          <pre>{{ toolJson }}</pre>
        </details>
      </div>
    `,
    data() {
      return {
        exactCounts: {},
        exactStatus: 'pending',
        outputCounts: {},
        outputStatus: 'pending',
        disposed: false
      };
    },
    mounted() {
      this.refineCounts();
      this.refineOutputCounts();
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
        return settings.countReasoning;
      },
      outputSegments() {
        const parts = this.context?.extra?.parts;
        if (!Array.isArray(parts)) return [];
        const segments = [];
        parts.forEach((part, index) => {
          if (part.type === 'reasoning') {
            if (String(part.text ?? '').trim()) {
              segments.push({ category: 'reasoning', text: part.text, exact: this.outputCounts[`${index}:text`] });
            }
            return;
          }
          if (part.type === 'text') {
            if (String(part.text ?? '').trim()) {
              segments.push({ category: 'response', text: part.text, exact: this.outputCounts[`${index}:text`] });
            }
            return;
          }
          if (part.type === 'tool') {
            const callText = `${part.name || ''} ${part.arguments || ''}`.trim();
            if (callText) {
              segments.push({ category: 'tool-call', text: callText, exact: this.outputCounts[`${index}:call`] });
            }
            const resultText = part.result || part.display || part.error || '';
            if (String(resultText).trim()) {
              segments.push({ category: 'tool', text: resultText, exact: this.outputCounts[`${index}:result`] });
            }
          }
        });
        return segments;
      },
      contextMap() {
        return buildContextMap(this.context, this.exactCounts, this.countReasoning, this.outputSegments);
      },
      outputParts() {
        const parts = this.context?.extra?.parts;
        return Array.isArray(parts) ? parts : [];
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
        if (this.context?.targetIsUser) return null;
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
      tools() {
        return toolViews(this.context.tools);
      },
      toolJson() {
        return JSON.stringify(Array.isArray(this.context.tools) ? this.context.tools : [], null, 2);
      }
    },
    methods: {
      partLabel(part) {
        if (part.type === 'tool') return `tool call ${part.name || ''}`.trim();
        if (part.type === 'reasoning') return 'reasoning';
        if (part.type === 'text') return 'response';
        return part.type || 'output';
      },
      partCountLabel(partIndex, key) {
        const value = this.outputCounts[`${partIndex}:${key}`];
        return Number.isFinite(value) ? `${value} tok` : '';
      },
      async countExact(text) {
        const model = typeof this.context.extra?.model === 'string' ? this.context.extra.model : '';
        const cacheKey = `${model}
${text}`;
        if (tokenCountCache.has(cacheKey)) return tokenCountCache.get(cacheKey);
        try {
          const result = await api.tokens.count(text, { model, addSpecial: false });
          const count = Number.isFinite(result?.count) ? result.count : null;
          if (count !== null) tokenCountCache.set(cacheKey, count);
          return count;
        } catch {
          return null;
        }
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

        const targets = (this.context.segments || [])
          .map((segment, index) => ({ segment, index }))
          .filter(({ segment }) => (segment.category === 'card' || segment.category === 'system') && String(segment.text ?? '').trim());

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
          if (tokenCountCache.has(cacheKey)) {
            if (!this.disposed) {
              this.exactCounts[index] = tokenCountCache.get(cacheKey);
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
            tokenCountCache.set(cacheKey, count);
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
          api.ui.openTemporaryTab({
            label: 'Context',
            icon: 'icon-context',
            component: ContextTab,
            props: { context }
          });
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          api.activity.end('message-context');
        }
      }
    }
  };

  const ContextSettings = {
    template: `
      <label class="settings-option">
        <input
          type="checkbox"
          :checked="countReasoning"
          aria-label="Count Reasoning in Context"
          :disabled="saving"
          @change="save"
        >
        <span class="settings-option-text">
          <span class="settings-option-title">Count Reasoning in Context</span>
          <span class="settings-option-description">Include reasoning blocks when calculating context token totals and the context map. Backends may strip reasoning from the actual model context. Off by default.</span>
        </span>
      </label>
    `,
    data() {
      return {
        saving: false
      };
    },
    computed: {
      countReasoning() {
        return settings.countReasoning;
      }
    },
    methods: {
      async save(event) {
        if (this.saving) return;
        const next = event.target.checked;
        const previous = settings.countReasoning;
        if (next === previous) return;
        settings.countReasoning = next;
        this.saving = true;
        try {
          const stored = await api.storage.get(extension.id);
          await api.storage.set(extension.id, { ...stored, countReasoning: next });
        } catch (error) {
          settings.countReasoning = previous;
          event.target.checked = previous;
          api.ui.notify(error.message);
        } finally {
          this.saving = false;
        }
      }
    }
  };

  const disposers = [
    api.ui.registerAnchor({
      anchor: 'message.actions',
      id: 'message-context.button',
      component: ContextButton,
      order: 20
    }),
    api.ui.registerSettingsPanel({
      extension,
      component: ContextSettings,
      order: 20
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
