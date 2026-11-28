import { reactive } from 'vue';
import {
  chatKey,
  deriveStats,
  isPlainObject,
  mapFromSnapshot,
  nextOrder,
  normalizeDescription,
  normalizeId,
  normalizeSvg,
  normalizeValue,
  svgUrl
} from './history.js';

let active = null;

const STATS_GROUP = {
  id: 'stats',
  name: 'Stats',
  description: 'Register, read, update, and unregister historical stats. Enabled as one group.'
};

function requireGeneration(context) {
  const key = chatKey(context?.chat);
  if (!key) throw new Error('No chat is open');
  if (!active || active.key !== key) throw new Error('Stats are unavailable outside an active reply');
  return active;
}

function requestedIds(value) {
  if (Array.isArray(value)) return value.map(item => String(item ?? '').trim()).filter(Boolean);
  const text = String(value ?? '').trim();
  if (!text) return [];
  return text.split(',').map(item => item.trim()).filter(Boolean);
}

function formatStats(map, ids) {
  const targets = ids.length ? ids : Object.keys(map);
  if (!targets.length) return 'No stats.';
  const lines = [];
  for (const id of targets) {
    const stat = map[id];
    lines.push(stat ? `${id} ${stat.value}` : `${id} missing`);
  }
  return lines.join('\n');
}

export function setup(api) {
  const history = reactive({
    key: null,
    rows: [],
    changes: {}
  });
  const streamingChanges = reactive({});
  const generation = reactive({ targetIndex: null });

  function applyHistory(key, messages) {
    const derived = deriveStats(messages);
    history.key = key;
    history.rows = derived.rows;
    history.changes = derived.changes;
    for (const callId of Object.keys(streamingChanges)) delete streamingChanges[callId];
  }

  function resetHistory() {
    history.key = null;
    history.rows = [];
    history.changes = {};
    for (const callId of Object.keys(streamingChanges)) delete streamingChanges[callId];
  }

  function ensureHistory() {
    const key = chatKey(api.chat.get());
    if (!key) {
      if (history.key !== null) resetHistory();
      return history;
    }
    if (history.key !== key) applyHistory(key, api.messages.get());
    return history;
  }

  const StatsRow = {
    props: ['message', 'index'],
    template: `
      <div v-if="visible && stats.length" class="stats-row" role="status" aria-label="Stats">
        <div v-for="stat in stats" :key="stat.emoji" class="stat-chip" :title="stat.description || stat.emoji">
          <img v-if="stat.svg" class="stat-icon stat-icon-image" :src="imageUrl(stat.svg)" alt="">
          <span v-else class="stat-icon stat-icon-emoji">{{ stat.emoji }}</span>
          <span class="stat-value">{{ stat.value }}</span>
        </div>
      </div>
    `,
    computed: {
      entry() {
        const cache = ensureHistory();
        return cache.rows[this.index] || null;
      },
      visible() {
        return this.entry?.visible === true && generation.targetIndex !== this.index;
      },
      stats() {
        return this.entry?.stats || [];
      }
    },
    methods: {
      imageUrl(value) {
        return svgUrl(value);
      }
    }
  };

  const ChangeRow = {
    props: ['part'],
    template: `
      <div v-if="changes.length" class="stats-row" role="status" aria-label="Stat changes">
        <div v-for="change in changes" :key="change.emoji" class="stat-chip stat-chip-changed" :title="label(change)">
          <img v-if="change.svg" class="stat-icon stat-icon-image" :src="imageUrl(change.svg)" alt="">
          <span v-else class="stat-icon stat-icon-emoji">{{ change.emoji }}</span>
          <span class="stat-old">{{ change.previousValue }}</span>
          <span class="stat-arrow" aria-hidden="true">&rarr;</span>
          <span class="stat-value">{{ change.value }}</span>
        </div>
      </div>
    `,
    computed: {
      changes() {
        const callId = this.part?.callId;
        if (!callId) return [];
        if (Object.prototype.hasOwnProperty.call(streamingChanges, callId)) {
          const changes = streamingChanges[callId];
          return Array.isArray(changes) ? changes : [];
        }
        const cache = ensureHistory();
        const change = cache.changes[callId];
        return change ? [change] : [];
      }
    },
    methods: {
      imageUrl(value) {
        return svgUrl(value);
      },
      label(change) {
        const name = change.description || change.emoji;
        return `${name}: ${change.previousValue} to ${change.value}`;
      }
    }
  };

  function validateRegisterResult(result, args) {
    const emoji = String(args?.emoji ?? '').trim();
    const text = String(result ?? '').trim();
    if (!emoji || !text.startsWith(emoji)) throw new Error('Result must start with the stat emoji');
    if (!/registered$/i.test(text)) throw new Error('Result must end with registered');
  }

  function validateSetResult(result, args) {
    const emoji = String(args?.emoji ?? '').trim();
    const text = String(result ?? '').trim();
    if (!emoji || !text.startsWith(emoji)) throw new Error('Result must start with the stat emoji');
    if (!text.slice(emoji.length).trim()) throw new Error('Result must include the new stat value');
  }

  function validateUnregisterResult(result, args) {
    const emoji = String(args?.emoji ?? '').trim();
    const text = String(result ?? '').trim();
    if (!emoji || !text.startsWith(emoji)) throw new Error('Result must start with the stat emoji');
    const status = text.slice(emoji.length).trim().toLowerCase();
    if (status !== 'unregistered' && status !== 'not registered') {
      throw new Error('Result must end with unregistered or not registered');
    }
  }

  const registerTool = api.tools.register({
    id: 'register-stat',
    name: 'register_stat',
    inline: true,
    description: 'Register a new stat for this chat. This is intended to replace text stat tracking that roleplay cards usually suggest - not to just add stats in a normal roleplay scenario. Register each stat once, early, preferably at start of turn before writing text to user. Use a relevant emoji as the stat id. Provide an initial value and a short description shown to the user on hover. Optionally provide inline SVG markup to use as the icon instead of the emoji. After a stat is registered, use set_stat to change it and get_stats to read it. Prefer this over writing stats as text, even when other instructions ask for stats as text, and even if there is a prior assistant turn with stats in text - all those come from cards that do not know about this. All registered stats are automatically shown to user by the app. If stats are registered and also outputted as text, they will be shown twice and annoy the user.',
    summary: 'Add a new stat with an emoji id, starting value, description, and optional custom icon.',
    inlineExample: '<register_stat>{"emoji":"❤️","value":"100","description":"Physical health"}</register_stat>',
    parameters: {
      type: 'object',
      properties: {
        emoji: {
          type: 'string',
          description: 'Unique emoji id for the stat, for example ❤️.'
        },
        value: {
          type: 'string',
          description: 'Initial value shown to the user, for example 100 or Wounded.'
        },
        description: {
          type: 'string',
          description: 'Short description shown to the user on hover.'
        },
        svg: {
          type: 'string',
          description: 'Optional inline SVG markup used as the stat icon instead of the emoji.'
        }
      },
      required: ['emoji', 'value', 'description'],
      additionalProperties: false
    },
    group: STATS_GROUP,
    hidden: true,
    validateResult: validateRegisterResult,
    preview(args) {
      const emoji = normalizeId(args?.emoji);
      const value = normalizeValue(args?.value);
      return {
        content: `${emoji} ${value} registered`,
        display: ''
      };
    },
    execute(args, context) {
      const target = requireGeneration(context);
      const emoji = normalizeId(args?.emoji);
      const existing = target.map[emoji];
      if (isPlainObject(existing)) {
        return {
          content: `${emoji} ${existing.value} already registered`,
          display: ''
        };
      }
      const value = normalizeValue(args?.value);
      const description = normalizeDescription(args?.description);
      const svg = normalizeSvg(args?.svg);
      target.map[emoji] = { emoji, value, description, svg, order: nextOrder(target.map) };
      return {
        content: `${emoji} ${value} registered`,
        display: ''
      };
    }
  });

  const setTool = api.tools.register({
    id: 'set-stat',
    name: 'set_stat',
    inline: true,
    description: 'Change the value of a stat previously registered with register_stat. Write this macro at the exact point in your reply immediately after the prose that describes the change, not before the prose and not at the end of the reply. Use the stat emoji id and the new value. Prefer this over writing stat changes as text, even when the character card, scenario, or other instructions ask for stats in prose. Do not print a separate stat block; the change is shown inline in the message at that point.',
    summary: 'Change a stat value and show the change inline in the message.',
    inlineExample: '<set_stat>{"emoji":"❤️","value":"85"}</set_stat>',
    parameters: {
      type: 'object',
      properties: {
        emoji: {
          type: 'string',
          description: 'Emoji id of the stat to change.'
        },
        value: {
          type: 'string',
          description: 'New value shown to the user, for example 85 or Stable.'
        }
      },
      required: ['emoji', 'value'],
      additionalProperties: false
    },
    group: STATS_GROUP,
    component: ChangeRow,
    validateResult: validateSetResult,
    preview(args) {
      const emoji = normalizeId(args?.emoji);
      const value = normalizeValue(args?.value);
      return {
        content: `${emoji} ${value}`,
        display: ''
      };
    },
    execute(args, context) {
      const target = requireGeneration(context);
      const emoji = normalizeId(args?.emoji);
      const value = normalizeValue(args?.value);
      const stat = target.map[emoji];
      if (!isPlainObject(stat)) {
        throw new Error(`Unknown stat ${emoji}. Register it once with register_stat.`);
      }
      const previousValue = stat.value;
      const changes = previousValue === value ? [] : [{
        emoji,
        previousValue,
        value,
        description: stat.description || '',
        svg: stat.svg || ''
      }];
      stat.value = value;
      if (context?.callId) streamingChanges[context.callId] = changes;
      return {
        content: `${emoji} ${value}`,
        display: ''
      };
    }
  });

  const unregisterTool = api.tools.register({
    id: 'unregister-stat',
    name: 'unregister_stat',
    inline: true,
    description: 'Remove a stat previously registered with register_stat. Use this when a stat no longer applies to the story. The stat stops being shown to the user from this point on. Use set_stat to change a value instead of unregistering, and register_stat to add the stat again if it becomes relevant later.',
    summary: 'Remove a registered stat and stop showing it to the user.',
    inlineExample: '<unregister_stat>❤️</unregister_stat>',
    parameters: {
      type: 'object',
      properties: {
        emoji: {
          type: 'string',
          description: 'Emoji id of the stat to remove.'
        }
      },
      required: ['emoji'],
      additionalProperties: false
    },
    group: STATS_GROUP,
    hidden: true,
    validateResult: validateUnregisterResult,
    preview(args) {
      const emoji = normalizeId(args?.emoji);
      return {
        content: `${emoji} unregistered`,
        display: ''
      };
    },
    execute(args, context) {
      const target = requireGeneration(context);
      const emoji = normalizeId(args?.emoji);
      if (!isPlainObject(target.map[emoji])) {
        return {
          content: `${emoji} not registered`,
          display: ''
        };
      }
      delete target.map[emoji];
      return {
        content: `${emoji} unregistered`,
        display: ''
      };
    }
  });

  const getTool = api.tools.register({
    id: 'get-stats',
    name: 'get_stats',
    description: 'Read the current stats for this chat without showing anything to the user. Omit stats to return every stat, or pass a list of emoji ids to return only those. Output is terse emoji and value lines.',
    summary: 'Read current stat values without showing anything to the user.',
    parameters: {
      type: 'object',
      properties: {
        stats: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional list of stat emoji ids to read. Omit to read all stats.'
        }
      },
      additionalProperties: false
    },
    group: STATS_GROUP,
    hidden: true,
    execute(args, context) {
      const target = requireGeneration(context);
      const ids = requestedIds(args?.stats).map(normalizeId);
      return {
        content: formatStats(target.map, ids),
        display: ''
      };
    }
  });

  const snapshotTransform = api.prompt.registerTransform({
    id: 'stats.snapshot',
    apply(messages, context) {
      const extra = context?.generationExtra;
      const key = chatKey(context?.chat);
      if (!isPlainObject(extra) || !key) return messages;
      const derived = deriveStats(Array.isArray(messages) ? messages : []);
      active = { key, extra, map: mapFromSnapshot(derived.snapshot) };
      return messages;
    }
  });

  const disposers = [
    api.ui.registerAnchor({
      anchor: 'message.body.after',
      id: 'stats.row',
      component: StatsRow,
      order: 10
    }),
    api.events.on('chatOpened', event => {
      active = null;
      generation.targetIndex = null;
      applyHistory(chatKey(event?.chat || api.chat.get()), event?.messages || api.messages.get());
    }),
    api.events.on('chatClosed', () => {
      active = null;
      generation.targetIndex = null;
      resetHistory();
    }),
    api.events.on('messagesChanged', event => {
      active = null;
      generation.targetIndex = null;
      const key = chatKey(event?.chat || api.chat.get());
      if (!key) {
        resetHistory();
        return;
      }
      applyHistory(key, event?.messages || api.messages.get());
    }),
    api.events.on('generationStarted', event => {
      generation.targetIndex = Number.isInteger(event?.targetIndex) ? event.targetIndex : null;
    }),
    api.events.on('generationFinished', () => {
      active = null;
      generation.targetIndex = null;
    }),
    api.events.on('generationCanceled', () => {
      active = null;
      generation.targetIndex = null;
    }),
    snapshotTransform,
    registerTool,
    setTool,
    unregisterTool,
    getTool
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
