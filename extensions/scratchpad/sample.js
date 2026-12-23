import { normalizeInstructTemplate, renderInstructPromptSections } from '@tavern/instruct-template';

export const SAMPLE_CHAT_MESSAGES = Object.freeze([
  { role: 'system', content: 'You are a helpful assistant.' },
  { role: 'user', content: 'Why is the sky blue? Answer in one sentence.' },
  {
    role: 'assistant',
    reasoning: 'The user wants a short explanation of Rayleigh scattering.',
    content: 'Tiny bits of air scatter blue sunlight much more than red, so the sky looks blue.'
  },
  { role: 'user', content: 'Explain it to a child.' },
  {
    role: 'assistant',
    reasoning: 'Keep it simple and picture sunlight as a mix of colors.',
    content: 'Sunlight has many colors, and the air bounces the blue ones around the most, so the whole sky glows blue.'
  }
]);

export function renderSampleChatPrompt(template) {
  if (!template || typeof template !== 'object') return '';
  const normalized = normalizeInstructTemplate(template, template.name || '');
  return renderInstructPromptSections(SAMPLE_CHAT_MESSAGES, {
    ...normalized,
    include_past_reasoning: true
  }, {
    charName: 'Assistant',
    userName: 'User',
    group: false,
    continuation: false,
    includeGenerationPrompt: false
  }).text;
}
