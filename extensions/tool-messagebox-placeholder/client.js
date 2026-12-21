import { messageIsSystem, messageIsUser, messageToolParts } from '@tavern/message-view';

const TOOL_ID = 'set_messagebox_placeholder';
const TOOL_NAME = 'set_messagebox_placeholder';
const MAX_PLACEHOLDER = 200;

function parseArguments(part) {
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function normalizePlaceholder(value) {
  if (typeof value !== 'string') return '';
  return value.trim().slice(0, MAX_PLACEHOLDER);
}

function placeholderFromPart(part) {
  if (!part || part.type !== 'tool' || part.name !== TOOL_NAME || part.error) return '';
  return normalizePlaceholder(parseArguments(part).placeholder);
}

function placeholderFromMessage(message) {
  const parts = messageToolParts(message);
  for (let index = parts.length - 1; index >= 0; index -= 1) {
    const placeholder = placeholderFromPart(parts[index]);
    if (placeholder) return placeholder;
  }
  return '';
}

function lastTurnPlaceholder(messages) {
  const last = Array.isArray(messages) && messages.length > 0 ? messages[messages.length - 1] : null;
  if (!last) return '';
  if (messageIsUser(last) || messageIsSystem(last)) return '';
  return placeholderFromMessage(last);
}

function setPlaceholder(args) {
  const placeholder = normalizePlaceholder(args?.placeholder);
  if (!placeholder) throw new Error('placeholder is required');
  return {
    content: `Message input placeholder set to: ${placeholder}`,
    display: '',
    data: { placeholder }
  };
}

export function setup(api) {
  const disposers = [
    api.tools.register({
      id: TOOL_ID,
      name: TOOL_NAME,
      hidden: true,
      inline: true,
      description: 'Sets the placeholder text in the user\'s message input for their next turn only. Use it for effect, for example to hint at a final message. Keep it short.',
      summary: 'Set a one-turn placeholder in the user message input.',
      inlineExample: '<set_messagebox_placeholder>Say your last words...</set_messagebox_placeholder>',
      parameters: {
        type: 'object',
        properties: {
          placeholder: {
            type: 'string',
            description: 'Short placeholder text shown in the message input, for example "Say your last words...".'
          }
        },
        required: ['placeholder'],
        additionalProperties: false
      },
      execute(args) {
        return setPlaceholder(args);
      }
    }),
    api.ui.registerComposerPlaceholder((messages) => lastTurnPlaceholder(messages))
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
