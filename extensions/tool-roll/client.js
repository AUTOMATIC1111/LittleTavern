const MAX_DICE = 100;
const MAX_SIDES = 1000;

function parseExpressionTerms(source) {
  const expression = String(source || '').trim().toLowerCase().replace(/\s+/g, '');
  if (!expression) throw new Error('A dice expression is required');

  const terms = [];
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
      terms.push({ type: 'dice', sign, count, sides });
      continue;
    }

    const value = Number(match[4]);
    if (!Number.isSafeInteger(value)) throw new Error('Modifier is too large');
    terms.push({ type: 'modifier', sign, value });
  }

  if (index !== expression.length) throw new Error(`Unexpected text in dice expression: ${expression.slice(index)}`);
  if (terms.length === 0) throw new Error('A dice expression is required');
  return { expression, terms };
}

export function evaluate(source, random = Math.random) {
  const { expression, terms } = parseExpressionTerms(source);
  let total = 0;

  for (const term of terms) {
    if (term.type === 'dice') {
      term.rolls = [];
      for (let rollIndex = 0; rollIndex < term.count; rollIndex += 1) {
        term.rolls.push(Math.floor(random() * term.sides) + 1);
      }
      term.subtotal = term.rolls.reduce((sum, value) => sum + value, 0);
      total += term.sign * term.subtotal;
      continue;
    }
    total += term.sign * term.value;
  }

  return { expression, total, terms };
}

function signedValueText(value, index) {
  const amount = Math.abs(value);
  if (index === 0) return value < 0 ? `-${amount}` : String(amount);
  return value < 0 ? `- ${amount}` : `+ ${amount}`;
}

export function formatRollResult(terms, total) {
  const values = [];
  for (const term of terms) {
    if (term.type === 'dice') {
      for (const value of term.rolls) values.push(term.sign * value);
    } else {
      values.push(term.sign * term.value);
    }
  }
  const result = values.map(signedValueText).join(' ');
  return values.length > 1 ? `${result} = ${total}` : result;
}

const TOTAL_TOKEN = /^([+-]?)\s*(\d+)/;
const VALUE_TOKEN = /^([+-]?)\s*(\d+)/;

function parseValues(text) {
  const values = [];
  let index = 0;
  while (index < text.length) {
    while (/\s/.test(text[index])) index += 1;
    if (index >= text.length) break;
    const match = VALUE_TOKEN.exec(text.slice(index));
    if (!match) return null;
    const value = Number(match[2]);
    if (!Number.isSafeInteger(value)) return null;
    values.push(match[1] === '-' ? -value : value);
    index += match[0].length;
  }
  return values;
}

export function parseRollResult(source, expressionSource) {
  let text = String(source ?? '').trim().replace(/[\u2212\u2013]/g, '-');
  if (!text) return null;

  let total = null;
  const equalsIndex = text.lastIndexOf('=');
  if (equalsIndex !== -1) {
    const totalMatch = TOTAL_TOKEN.exec(text.slice(equalsIndex + 1).trim());
    if (!totalMatch) return null;
    total = Number(`${totalMatch[1]}${totalMatch[2]}`);
    if (!Number.isSafeInteger(total)) return null;
    text = text.slice(0, equalsIndex).trim();
  }

  const values = parseValues(text);
  if (!values || values.length === 0) return null;

  let expression;
  let terms;
  try {
    ({ expression, terms } = parseExpressionTerms(expressionSource));
  } catch {
    return null;
  }
  if (!terms.some(term => term.type === 'dice')) return null;

  const expected = terms.reduce((sum, term) => sum + (term.type === 'dice' ? term.count : 1), 0);
  if (values.length !== expected) return null;

  const dice = [];
  let modifier = 0;
  let computedTotal = 0;
  let cursor = 0;

  for (const term of terms) {
    if (term.type === 'dice') {
      for (let dieIndex = 0; dieIndex < term.count; dieIndex += 1) {
        const value = Math.abs(values[cursor]);
        cursor += 1;
        if (value < 1 || value > term.sides) return null;
        dice.push({ sides: term.sides, value });
        computedTotal += term.sign * value;
      }
      continue;
    }
    modifier += values[cursor];
    computedTotal += values[cursor];
    cursor += 1;
  }

  return {
    expression,
    total: total ?? computedTotal,
    computedTotal,
    dice,
    modifier
  };
}

function roll(args) {
  const { total, terms } = evaluate(args?.roll);
  const result = formatRollResult(terms, total);
  return { content: result, display: result };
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

function rollArguments(part) {
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (!raw) return { roll: '', reason: 'Roll' };
  try {
    const args = JSON.parse(raw);
    return {
      roll: typeof args?.roll === 'string' ? args.roll : '',
      reason: String(args?.reason ?? '').trim() || 'Roll'
    };
  } catch {
    return { roll: '', reason: 'Roll' };
  }
}

export const RollCard = {
  props: ['part', 'messageNumber'],
  computed: {
    callArguments() {
      return rollArguments(this.part);
    },
    resultText() {
      return String(this.part?.result || this.part?.display || '').trim();
    },
    roll() {
      return parseRollResult(this.resultText, this.callArguments.roll);
    },
    intent() {
      const value = this.callArguments.reason.trim();
      return value ? value.charAt(0).toUpperCase() + value.slice(1) : 'Roll';
    },
    spec() {
      return String(this.roll?.expression || '').replace(/([+-])/g, ' $1 ').replace(/\s+/g, ' ').trim();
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
    <div v-else-if="resultText" class="roll-card" :title="intent">
      <div class="roll-body">
        <span class="roll-intent">{{ resultText }}</span>
      </div>
    </div>
  `
};

export function setup(api) {
  return api.tools.register({
    id: 'roll',
    name: 'roll',
    description: 'Roll dice to resolve an uncertain outcome. Provide a dice expression such as 2d6+2, 1d20, or 3d8-1, and a short reason for the roll. The roll, along with reason and result, is displayed to user in chat, so you don\'t have to mention doing this to user.',
    summary: 'Roll dice for an uncertain outcome and show the result in chat.',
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
    validateResult(result, args) {
      const parsed = parseRollResult(result, args?.roll);
      if (!parsed) throw new Error('Result must list rolled values that match the roll expression');
      if (parsed.total !== parsed.computedTotal) throw new Error('Result total does not match the rolled values');
    },
    execute(args) {
      return roll(args);
    }
  });
}
