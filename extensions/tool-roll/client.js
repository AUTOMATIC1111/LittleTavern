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
  return { content, display };
}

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
    execute(args) {
      return roll(args);
    }
  });
}
