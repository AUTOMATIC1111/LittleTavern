import { messageToolParts } from '@tavern/message-view';

const TOOL_ID = 'endchat';
const TOOL_NAME = 'end_chat';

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

function reasonOf(part) {
  const args = parseArguments(part);
  if (typeof args.reason === 'string' && args.reason.trim()) return args.reason.trim();
  if (typeof part?.data?.reason === 'string' && part.data.reason.trim()) return part.data.reason.trim();
  return '';
}

function endStateFromParts(parts) {
  for (const part of Array.isArray(parts) ? parts : []) {
    if (part?.name !== TOOL_NAME || part?.error) continue;
    return { reason: reasonOf(part) || '' };
  }
  return null;
}

function endStateFromMessage(message) {
  return endStateFromParts(messageToolParts(message));
}

function findEndCall(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const state = endStateFromMessage(messages[index]);
    if (state) return state;
  }
  return null;
}

const EndChatCard = {
  props: ['part'],
  computed: {
    reason() {
      return reasonOf(this.part);
    }
  },
  template: `
    <div class="endchat-card">
      <span class="endchat-title">Chat ended</span>
      <p v-if="reason" class="endchat-reason">{{ reason }}</p>
    </div>
  `
};

function endChat(args) {
  const reason = typeof args?.reason === 'string' ? args.reason.trim() : '';
  return {
    content: reason ? `Chat ended: ${reason}` : 'Chat ended.',
    display: reason || 'Chat ended.',
    data: reason ? { reason } : {}
  };
}

export function setup(api) {
  const disposers = [
    api.tools.register({
      id: TOOL_ID,
      name: TOOL_NAME,
      inline: true,
      description: 'Stops further replies by the user in the chat after this message. Give an optional short reason shown to the user.',
      summary: 'End the chat and stop further messages.',
      inlineExample: '<end_chat>The story has reached its natural conclusion.</end_chat>',
      parameters: {
        type: 'object',
        properties: {
          reason: {
            type: 'string',
            description: 'Optional short reason for ending the chat.'
          }
        },
        additionalProperties: false
      },
      component: EndChatCard,
      preview: endChat,
      execute(args) {
        return endChat(args);
      }
    }),
    api.chat.registerBlocker({
      id: 'tool-endchat.blocker',
      title: 'Chat ended',
      when(messages) {
        const state = findEndCall(messages);
        if (!state) return false;
        return state.reason ? `This chat has ended: ${state.reason}` : 'This chat has ended.';
      }
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
