export function assertChatOpen(app) {
  if (!app.selectedChat || !app.selectedCharacter) throw new Error('No chat is open');
  if (app.chatConflict) throw new Error('Resolve the chat conflict first');
}

export function assertChatWritable(app) {
  assertChatOpen(app);
  if (app.isGenerating) throw new Error('Cannot change messages while generating');
}
