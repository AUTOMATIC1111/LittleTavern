const MAX_DICE = 100;
const MAX_SIDES = 1000;

function evaluate(source) {
  const expression = String(source || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!expression) throw new Error('A dice expression is required');

  const terms = [];
  let total = 0;
  const pattern = /([+-]?)(?:(\d*)d(\d+)|(\d+))/g;
  let match;
  let index = 0;

  while ((match = pattern.exec(expression)) !== null) {
    if (match.index !== index) throw new Error(`Unexpected text in dice expression: ${expression.slice(index, match.index)}`);
    index = pattern.lastIndex;
    const sign = match[1] === '-' ? -1 : 1;

    if (match[3]) {
      const count = match[2] ? Number(match[2]) : 1;
      const sides = Number(match[3]);
      if (!Number.isInteger(count) || count < 1 || count > MAX_DICE) {
        throw new Error(`Dice count must be between 1 and ${MAX_DICE}`);
      }
      if (!Number.isInteger(sides) || sides < 2 || sides > MAX_SIDES) {
        throw new Error(`Die sides must be between 2 and ${MAX_SIDES}`);
      }
      const rolls = [];
      for (let rollIndex = 0; rollIndex < count; rollIndex += 1) {
        rolls.push(Math.floor(Math.random() * sides) + 1);
      }
      const subtotal = rolls.reduce((sum, value) => sum + value, 0);
      total += sign * subtotal;
      terms.push({ type: 'dice', sign, count, sides, rolls, subtotal });
      continue;
    }

    const value = Number(match[4]);
    if (!Number.isSafeInteger(value)) throw new Error('Modifier is too large');
    total += sign * value;
    terms.push({ type: 'modifier', sign, value });
  }

  if (index !== expression.length) throw new Error(`Unexpected text in dice expression: ${expression.slice(index)}`);
  if (terms.length === 0) throw new Error('A dice expression is required');
  return { expression, total, terms };
}

function describeTerm(term, first) {
  if (term.type === 'modifier') {
    if (first && term.sign > 0) return String(term.value);
    return `${term.sign < 0 ? '-' : '+'}${term.value}`;
  }
  const sign = first && term.sign > 0 ? '' : (term.sign < 0 ? '-' : '+');
  return `${sign}${term.count}d${term.sides}[${term.rolls.join(', ')}]`;
}

function roll(args) {
  const { expression, total, terms } = evaluate(args?.roll);
  const reason = String(args?.reason ?? '').trim();
  const detail = terms.map((term, termIndex) => describeTerm(term, termIndex === 0)).join(' ');
  const label = reason || 'Roll';
  const content = `${label}: ${expression} = ${total}. ${detail}`;
  const display = `**${label}**: \`${expression}\` = **${total}**\n\n${detail}`;
  const dice = [];
  let modifier = 0;
  for (const term of terms) {
    if (term.type === 'dice') {
      for (const value of term.rolls) dice.push({ sides: term.sides, value });
    } else {
      modifier += term.sign * term.value;
    }
  }
  return { content, display, data: { expression, intent: reason || 'Roll', total, dice, modifier } };
}

function hashText(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function weirdShapeIndex(callId, messageNumber, dieIndex) {
  const hash = hashText(`${callId || ''}:${messageNumber ?? 0}:${dieIndex}`);
  return hash % 7;
}

function parseRollPart(part) {
  if (part && part.data && typeof part.data === 'object') return part.data;

  let args = {};
  try {
    args = JSON.parse(part?.arguments || '{}');
  } catch {
    return null;
  }

  const expression = String(args.roll || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!expression) return null;
  const result = String(part?.result || '');
  const marker = `${expression} = `;
  const markerIndex = result.indexOf(marker);
  if (markerIndex === -1) return null;

  const rest = result.slice(markerIndex + marker.length);
  const totalMatch = rest.match(/^(-?\d+)/);
  if (!totalMatch) return null;

  const total = Number(totalMatch[1]);
  const detailIndex = rest.indexOf('. ');
  const detail = detailIndex === -1 ? '' : rest.slice(detailIndex + 2);
  const dice = [];
  let modifier = 0;
  const termPattern = /([+-]?)(?:(\d*)d(\d+)\[([^\]]+)\]|(\d+))/g;
  let match;

  while ((match = termPattern.exec(detail)) !== null) {
    const sign = match[1] === '-' ? -1 : 1;
    if (match[3]) {
      const sides = Number(match[3]);
      const values = match[4].split(',').map(item => Number(item.trim())).filter(Number.isFinite);
      for (const value of values) dice.push({ sides, value });
    } else if (match[5]) {
      modifier += sign * Number(match[5]);
    }
  }

  return { expression, intent: String(args.reason || 'Roll'), total, dice, modifier };
}

export const RollCard = {
  props: ['part', 'messageNumber'],
  computed: {
    roll() {
      return parseRollPart(this.part);
    },
    intent() {
      const value = String(this.roll?.intent || 'Roll').trim();
      return value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Roll';
    },
    spec() {
      return String(this.roll?.expression || '').replace(/([+-])/g, ' $1 ');
    },
    dice() {
      const list = Array.isArray(this.roll?.dice) ? this.roll.dice : [];
      const messageNumber = Number.isInteger(this.messageNumber) ? this.messageNumber : 0;
      return list.map((die, dieIndex) => {
        const sides = Number(die.sides) || 6;
        const value = Number(die.value) || 0;
        const supported = sides === 4 || sides === 6 || sides === 8 || sides === 10 || sides === 12 || sides === 20;
        const shape = !supported
          ? `weird-${weirdShapeIndex(this.part?.callId, messageNumber, dieIndex)}`
          : `d${sides}`;
        const critical = sides === 20 ? (value === 20 ? 'crit-high' : value === 1 ? 'crit-low' : '') : '';
        const box = !supported
          ? 'weird-box'
          : sides === 20
            ? 'd20-box'
            : sides === 4
              ? 'd4-box'
              : sides === 8
                ? 'd8-box'
                : sides === 10
                  ? 'd10-box'
                  : sides === 12
                    ? 'd12-box'
                    : 'd6-box';
        const num = sides === 4
          ? 'offset-d4'
          : sides === 8
            ? 'offset-d8'
            : sides === 10
              ? 'offset-d10'
              : (sides === 20 ? 'd20' : '');
        return { sides, value, critical, box, num, shape };
      });
    },
    modifierText() {
      const modifier = Number(this.roll?.modifier) || 0;
      if (modifier === 0) return '';
      return modifier > 0 ? `+ ${modifier}` : `\u2212 ${Math.abs(modifier)}`;
    },
    total() {
      return Number(this.roll?.total) || 0;
    },
    showTotal() {
      const diceCount = Array.isArray(this.roll?.dice) ? this.roll.dice.length : 0;
      const modifier = Number(this.roll?.modifier) || 0;
      return diceCount !== 1 || modifier !== 0;
    }
  },
  template: `
    <div v-if="roll" class="roll-card" :title="spec">
      <div class="roll-body">
        <div v-for="(die, dieIndex) in dice" :key="dieIndex" class="die" :class="[die.box, die.critical]">
          <div class="die-art" :class="die.shape"></div>
          <span class="die-num" :class="die.num">{{ die.value }}</span>
        </div>
        <span v-if="modifierText" class="roll-num op-text">{{ modifierText }}</span>
        <template v-if="showTotal">
          <span class="equals-sign">=</span>
          <span class="roll-num total-val">{{ total }}</span>
        </template>
        <span class="roll-separator" aria-hidden="true"></span>
        <span class="roll-intent">{{ intent }}</span>
      </div>
    </div>
  `
};

export function setup(api) {
  return api.tools.register({
    id: 'roll',
    name: 'roll',
    description: 'Roll dice to resolve an uncertain outcome. Provide a dice expression such as 2d6+2, 1d20, or 3d8-1, and a short reason for the roll.',
    parameters: {
      type: 'object',
      properties: {
        roll: {
          type: 'string',
          description: 'Dice expression such as 2d6+2, 1d20, or 3d8-1.'
        },
        reason: {
          type: 'string',
          description: 'Short reason for the roll, for example sneaking past Ivy.'
        }
      },
      required: ['roll', 'reason'],
      additionalProperties: false
    },
    component: RollCard,
    execute(args) {
      return roll(args);
    }
  });
}
