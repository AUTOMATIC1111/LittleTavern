export const AVATAR_NOTE = 'The attached image is the character avatar. It is added as visual context and represents how the user sees the character.';

function contentText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter(part => part?.type === 'text')
    .map(part => String(part.text ?? ''))
    .join('');
}

function textOnlyContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return contentText(content);
}

function stripAvatarNote(text) {
  const suffix = `\n\n${AVATAR_NOTE}`;
  return text.endsWith(suffix) ? text.slice(0, -suffix.length) : text;
}

export function timelineFromConversation(conversation) {
  const list = Array.isArray(conversation) ? conversation : [];
  const toolResults = new Map();
  for (const message of list) {
    if (message?.role === 'tool' && typeof message.tool_call_id === 'string') {
      toolResults.set(message.tool_call_id, String(message.content ?? ''));
    }
  }

  const timeline = [];
  for (const message of list) {
    if (message?.role === 'user') {
      const text = stripAvatarNote(contentText(message.content));
      if (text.trim()) timeline.push({ type: 'user', text });
      continue;
    }
    if (message?.role !== 'assistant') continue;
    if (typeof message.reasoning_content === 'string' && message.reasoning_content.trim()) {
      timeline.push({ type: 'reasoning', text: message.reasoning_content });
    }
    const text = contentText(message.content);
    if (text.trim()) timeline.push({ type: 'text', text });
    const calls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
    for (const call of calls) {
      const id = String(call?.id ?? '');
      const result = toolResults.get(id) ?? '';
      timeline.push({
        type: 'tool',
        callId: id,
        name: String(call?.function?.name ?? ''),
        arguments: String(call?.function?.arguments ?? ''),
        result,
        status: toolResults.has(id) ? (result.startsWith('Error:') ? 'Failed' : 'Done') : 'Running'
      });
    }
  }
  return timeline;
}

const RECENT_TURNS = 3;
const MAX_TOOL_RESULT = 8000;
const OLD_TOOL_RESULT = 'Older tool output omitted. Read the file again if needed.';
const STORED_TURNS = 6;

export function requestMessages(conversation) {
  const list = Array.isArray(conversation) ? conversation : [];
  const userIndices = [];
  list.forEach((message, index) => {
    if (message?.role === 'user') userIndices.push(index);
  });
  const lastUser = userIndices.length > 0 ? userIndices[userIndices.length - 1] : -1;
  const cutoff = userIndices.length > RECENT_TURNS ? userIndices[userIndices.length - RECENT_TURNS] : -1;

  return list.map((message, index) => {
    if (message?.role === 'tool') {
      if (index < cutoff) return { ...message, content: OLD_TOOL_RESULT };
      const content = String(message.content ?? '');
      if (content.length > MAX_TOOL_RESULT) {
        return { ...message, content: `${content.slice(0, MAX_TOOL_RESULT)}\n... truncated` };
      }
      return message;
    }
    if (message?.role === 'user') {
      if (Array.isArray(message.content)) {
        const parts = message.content.map(part => (
          part?.type === 'text' ? { ...part, text: stripAvatarNote(String(part.text ?? '')) } : part
        ));
        if (index === lastUser) return { ...message, content: parts };
        return { ...message, content: stripAvatarNote(textOnlyContent(parts)) };
      }
      const content = stripAvatarNote(String(message.content ?? ''));
      if (content !== message.content) return { ...message, content };
    }
    if (message?.role === 'assistant' && index < lastUser && typeof message.reasoning_content === 'string') {
      const copy = { ...message };
      delete copy.reasoning_content;
      return copy;
    }
    return message;
  });
}

export function storedConversation(conversation) {
  const list = Array.isArray(conversation) ? conversation : [];
  const userIndices = [];
  list.forEach((message, index) => {
    if (message?.role === 'user') userIndices.push(index);
  });
  const cutoff = userIndices.length > STORED_TURNS ? userIndices[userIndices.length - STORED_TURNS] : -1;
  return list.map((message, index) => {
    if (message?.role === 'user' && Array.isArray(message.content)) {
      return { ...message, content: stripAvatarNote(textOnlyContent(message.content)) };
    }
    if (message?.role === 'user' && typeof message.content === 'string') {
      const content = stripAvatarNote(message.content);
      if (content !== message.content) return { ...message, content };
    }
    if (message?.role !== 'tool') return message;
    if (index < cutoff) return { ...message, content: OLD_TOOL_RESULT };
    const content = String(message.content ?? '');
    if (content.length > MAX_TOOL_RESULT) return { ...message, content: `${content.slice(0, MAX_TOOL_RESULT)}\n... truncated` };
    return message;
  });
}

export function lastUserHasImage(conversation) {
  const list = Array.isArray(conversation) ? conversation : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const message = list[index];
    if (message?.role !== 'user') continue;
    return Array.isArray(message.content) && message.content.some(part => part?.type === 'image_url');
  }
  return false;
}
