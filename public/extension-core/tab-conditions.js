export const tabConditions = {
  isChatOpen: api => Boolean(api.chat.get()),
  isTextCompletion: api => Boolean(api.providers?.activeIsText?.())
};
