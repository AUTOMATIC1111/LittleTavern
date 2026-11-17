const MAX_ID_LENGTH = 32;
const MAX_VALUE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 240;
const MAX_SVG_LENGTH = 20000;

let active = null;

const STATS_GROUP = {
  id: 'stats',
  name: 'Stats',
  description: 'Register, read, and update historical stats. Enabled as one group.'
};

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function chatKey(chat) {
  if (!chat) return '';
  const character = typeof chat.characterId === 'string' && chat.characterId
    ? chat.characterId
    : String(chat.characterName || '');
  const name = String(chat.name || '');
  if (!character && !name) return '';
  return `${character}::${name}`;
}

function normalizeId(emoji) {
  const id = String(emoji ?? '').trim();
  if (!id) throw new Error('Stat emoji id is required');
  if (id.length > MAX_ID_LENGTH) throw new Error('Stat emoji id is too long');
  if (/[\u0000-\u001f]/.test(id)) throw new Error('Stat emoji id contains control characters');
  return id;
}

function normalizeValue(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('Stat value must be a finite number');
    return String(value);
  }
  const text = String(value ?? '').trim();
  if (!text) throw new Error('Stat value is required');
  return text.slice(0, MAX_VALUE_LENGTH);
}

function normalizeDescription(description) {
  return String(description ?? '').trim().slice(0, MAX_DESCRIPTION_LENGTH);
}

function normalizeSvg(svg) {
  if (svg === undefined || svg === null) return '';
  const text = String(svg).trim();
  if (!text) return '';
  if (text.length > MAX_SVG_LENGTH) throw new Error('Stat SVG is too large');
  const opening = text.match(/^<svg\b[^>]*>/i);
  if (!opening) throw new Error('Stat SVG must start with an <svg> element');
  if (!/\bxmlns\s*=/.test(opening[0])) {
    return text.replace(/^<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
  }
  return text;
}

function svgUrl(svg) {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function statFrom(value) {
  if (!isPlainObject(value) || typeof value.emoji !== 'string' || !value.emoji) return null;
  return {
    emoji: value.emoji,
    value: typeof value.value === 'string' ? value.value : String(value.value ?? ''),
    description: typeof value.description === 'string' ? value.description : '',
    svg: typeof value.svg === 'string' ? value.svg : '',
    order: Number(value.order) || 0
  };
}

function readSnapshot(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map(statFrom)
    .filter(Boolean)
    .sort((a, b) => a.order - b.order);
}

function mapFromSnapshot(snapshot) {
  const map = {};
  for (const stat of snapshot) map[stat.emoji] = { ...stat };
  return map;
}

function latestSnapshot(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const snapshot = readSnapshot(messages[index]?.extra?.stats);
    if (snapshot.length) return snapshot;
  }
  return [];
}

function snapshotFromMap(map) {
  return Object.values(map)
    .sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
    .map(stat => ({
      emoji: stat.emoji,
      value: String(stat.value ?? ''),
      description: stat.description || '',
      svg: stat.svg || '',
      order: Number(stat.order) || 0
    }));
}

function nextOrder(map) {
  let order = 0;
  for (const stat of Object.values(map)) {
    const value = Number(stat?.order);
    if (Number.isFinite(value) && value >= order) order = value + 1;
  }
  return order;
}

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

function publish(target) {
  const snapshot = snapshotFromMap(target.map);
  if (snapshot.length) target.extra.stats = snapshot;
  else delete target.extra.stats;
}

export function setup(api) {
  const StatsRow = {
    props: ['message'],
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
      visible() {
        return this.message?.extra?.statsVisible === true;
      },
      stats() {
        return readSnapshot(this.message?.extra?.stats);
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
        const changes = this.part?.data?.changes;
        return Array.isArray(changes) ? changes : [];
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

  const registerTool = api.tools.register({
    id: 'register-stat',
    name: 'register_stat',
    description: 'Register a new stat for this chat. Call this once for each stat, early, preferably at start of turn before writing text to user. Use a relevant emoji as the stat id. Provide an initial value and a short description shown to the user on hover. Optionally provide inline SVG markup to use as the icon instead of the emoji. After a stat is registered, use set_stat to change it and get_stats to read it. Prefer this tool over writing stats as text, even when other instructions ask for stats as text, and even if there is a prior assistant turn with stats in text - all those come from cards that do not know about this tool. All registered stats are automatically shown to user by the app. If stats are registered using this tool and also outputted as text, they will be shown twice and annoy the user.',
    summary: 'Add a new stat with an emoji id, starting value, description, and optional custom icon.',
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
      publish(target);
      target.extra.statsVisible = true;
      return {
        content: `${emoji} ${value} registered`,
        display: ''
      };
    }
  });

  const setTool = api.tools.register({
    id: 'set-stat',
    name: 'set_stat',
    description: 'Change the value of a stat previously registered with register_stat. Call this tool at the exact point in your reply immediately after the prose that describes the change, not before the prose and not at the end of the reply. Use the stat emoji id and the new value. Prefer this tool over writing stat changes as text, even when the character card, scenario, or other instructions ask for stats in prose. Do not print a separate stat block; the change is shown inline in the message at that point.',
    summary: 'Change a stat value and show the change inline in the message.',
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
    execute(args, context) {
      const target = requireGeneration(context);
      const emoji = normalizeId(args?.emoji);
      const value = normalizeValue(args?.value);
      const stat = target.map[emoji];
      if (!isPlainObject(stat)) {
        throw new Error(`Unknown stat ${emoji}. Register it once with register_stat.`);
      }
      const changes = [];
      if (stat.value !== value) {
        const previousValue = stat.value;
        stat.value = value;
        publish(target);
        target.extra.statsVisible = true;
        changes.push({
          emoji,
          previousValue,
          value,
          description: stat.description || '',
          svg: stat.svg || ''
        });
      }
      return {
        content: `${emoji} ${value}`,
        display: '',
        data: { changes }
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
      const snapshot = latestSnapshot(Array.isArray(messages) ? messages : []);
      active = { key, extra, map: mapFromSnapshot(snapshot) };
      extra.stats = snapshot;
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
    api.messages.registerSwipeExtraKey('stats'),
    api.messages.registerSwipeExtraKey('statsVisible'),
    api.events.on('chatOpened', () => {
      active = null;
    }),
    api.events.on('chatClosed', () => {
      active = null;
    }),
    api.events.on('generationFinished', () => {
      active = null;
    }),
    snapshotTransform,
    registerTool,
    setTool,
    getTool
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
