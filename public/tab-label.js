const TAB_SHORT_LABELS = {
  chat: 'CHAT',
  chats: 'CHATS',
  character: 'CHAR',
  characters: 'CHARS',
  connections: 'CONN',
  'context builder': 'CNTX',
  templates: 'TMPL',
  'text templates': 'TMPL',
  extensions: 'EXT',
  backgrounds: 'BCGR',
  "author's note": 'AUTH',
  context: 'CTX',
  logprobs: 'PROBS',
  personas: 'PERS',
  settings: 'CFG',
  main: 'MAIN',
  greetings: 'GREET',
  overrides: 'OVERR',
  lorebook: 'LORE',
  metadata: 'META',
  persona: 'PERS',
  changes: 'CHANG',
  emotions: 'EMOT',
  'ai edit': 'AIEDIT'
};

export function shortTabLabel(label) {
  const value = String(label ?? '').trim();
  if (!value) return '';
  return TAB_SHORT_LABELS[value.toLowerCase()] || value.slice(0, 5).toUpperCase();
}
