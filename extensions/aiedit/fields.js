export const BASE_FIELDS = [
  { id: 'description', label: 'Description' },
  { id: 'personality', label: 'Personality' },
  { id: 'scenario', label: 'Scenario' },
  { id: 'mes_example', label: 'Example messages' },
  { id: 'system_prompt', label: 'System prompt' },
  { id: 'post_history_instructions', label: 'Post-history instructions' },
  { id: 'creator_notes', label: "Creator's notes" },
  { id: 'tags', label: 'Tags' }
];

export const READONLY_FIELDS = [
  { id: 'name', label: 'Name' },
  { id: 'creator', label: 'Author' },
  { id: 'character_version', label: 'Version' }
];

function greetingField(index) {
  return { id: `greeting_${index}`, label: `Greeting ${index + 1}`, greetingIndex: index };
}

export function fieldsFor(form) {
  const greetings = [greetingField(0)];
  const alternates = Array.isArray(form?.alternate_greetings) ? form.alternate_greetings : [];
  alternates.forEach((greeting, index) => greetings.push(greetingField(index + 1)));
  return [...BASE_FIELDS, ...greetings];
}

export function readFields(form) {
  return [...READONLY_FIELDS, ...fieldsFor(form)];
}

export function wordCount(value) {
  const text = String(value ?? '').trim();
  return text ? text.split(/\s+/).length : 0;
}

export function fieldValue(field, form) {
  if (Number.isInteger(field.greetingIndex)) {
    if (field.greetingIndex === 0) return String(form?.first_mes ?? '');
    return String(form?.alternate_greetings?.[field.greetingIndex - 1] ?? '');
  }
  return String(form?.[field.id] ?? '');
}

export function fieldSizeList(form, values, fields) {
  return fields.map(field => {
    const value = Object.prototype.hasOwnProperty.call(values, field.id)
      ? values[field.id]
      : fieldValue(field, form);
    const count = wordCount(value);
    const size = count === 0 ? 'empty' : `${count} word${count === 1 ? '' : 's'}`;
    return `${field.id} (${field.label}, ${size})`;
  }).join(', ');
}

export function systemPrompt(form, values, fields) {
  return [
    'You edit character cards.',
    `Field sizes: ${fieldSizeList(form, values, fields)}.`,
    'Use the read tool to inspect a field when you need its current content.',
    'Fields marked empty contain no text; you do not need to read them before setting them.',
    'Only the fields listed in the set and replace tools can be edited. Do not try to edit other fields.',
    'Use set to replace a whole field and replace to find and replace text inside a field.',
    'Prefer replace for small localized changes. Use set when most of the field changes.',
    'Keep the edited fields consistent with the rest of the card, preserve {{char}} and {{user}} macros, and follow the existing formatting style.',
    'When finished, reply with a concise summary of the changes.'
  ].join('\n');
}

export function readTool(form, values, fields) {
  const fieldList = fieldSizeList(form, values, fields);
  const currentValue = field => (Object.prototype.hasOwnProperty.call(values, field.id)
    ? values[field.id]
    : fieldValue(field, form));
  return {
    name: 'read',
    definition: {
      type: 'function',
      function: {
        name: 'read',
        description: `Read a field from the character card. Available fields: ${fieldList}. Fields marked empty contain no text.`,
        parameters: {
          type: 'object',
          properties: {
            field: {
              type: 'string',
              enum: fields.map(field => field.id),
              description: `The id of the field to read. Available fields: ${fieldList}.`
            }
          },
          required: ['field'],
          additionalProperties: false
        }
      }
    },
    async execute(args) {
      const field = fields.find(item => item.id === args?.field);
      if (!field) throw new Error(`Unknown field: ${args?.field ?? ''}`);
      return { content: `${field.label}:\n${currentValue(field) || '(empty)'}` };
    }
  };
}

export function setTool(fields, values) {
  const fieldList = fields.map(field => `${field.id} (${field.label})`).join(', ');
  return {
    name: 'set',
    definition: {
      type: 'function',
      function: {
        name: 'set',
        description: `Replace a whole field of the character card. Editable fields: ${fieldList}.`,
        parameters: {
          type: 'object',
          properties: {
            field: {
              type: 'string',
              enum: fields.map(field => field.id),
              description: 'The id of the field to edit.'
            },
            content: { type: 'string', description: 'The complete replacement text.' }
          },
          required: ['field', 'content'],
          additionalProperties: false
        }
      }
    },
    async execute(args) {
      const field = fields.find(item => item.id === args?.field);
      if (!field) throw new Error(`Unknown or uneditable field: ${args?.field ?? ''}`);
      if (typeof args.content !== 'string') throw new Error('content must be a string');
      values[field.id] = args.content;
      return { content: `${field.label} updated.` };
    }
  };
}

export function replaceTool(fields, values) {
  const fieldList = fields.map(field => `${field.id} (${field.label})`).join(', ');
  return {
    name: 'replace',
    definition: {
      type: 'function',
      function: {
        name: 'replace',
        description: `Find text inside a field and replace it. Editable fields: ${fieldList}.`,
        parameters: {
          type: 'object',
          properties: {
            field: {
              type: 'string',
              enum: fields.map(field => field.id),
              description: 'The id of the field to edit.'
            },
            find: { type: 'string', description: 'The exact text to find.' },
            replace: { type: 'string', description: 'The text to put in its place.' },
            all: { type: 'boolean', description: 'Replace every occurrence instead of only the first.' }
          },
          required: ['field', 'find', 'replace'],
          additionalProperties: false
        }
      }
    },
    async execute(args) {
      const field = fields.find(item => item.id === args?.field);
      if (!field) throw new Error(`Unknown or uneditable field: ${args?.field ?? ''}`);
      if (typeof args.find !== 'string' || args.find.length === 0) throw new Error('find must be a non-empty string');
      if (typeof args.replace !== 'string') throw new Error('replace must be a string');
      const current = String(values[field.id] ?? '');
      const index = current.indexOf(args.find);
      if (index === -1) throw new Error(`Text to find was not present in ${field.label}.`);
      values[field.id] = args.all === true
        ? current.split(args.find).join(args.replace)
        : `${current.slice(0, index)}${args.replace}${current.slice(index + args.find.length)}`;
      return { content: `${field.label} updated.` };
    }
  };
}
