const vueUrl = new URL('../../public/vendor/vue.esm-browser.prod.js', import.meta.url).href;
const fuzzyUrl = new URL('../../public/fuzzy.js', import.meta.url).href;
const groupChatUrl = new URL('../../public/group-chat.js', import.meta.url).href;
const lorebookUrl = new URL('../../public/lorebook.js', import.meta.url).href;
const tabsUrl = new URL('../../public/extension-core/tab-slot.js', import.meta.url).href;
const tokenizeUrl = new URL('../../public/tokenize.js', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'vue') return { url: vueUrl, shortCircuit: true };
  if (specifier === '@tavern/fuzzy') return { url: fuzzyUrl, shortCircuit: true };
  if (specifier === '@tavern/group-chat') return { url: groupChatUrl, shortCircuit: true };
  if (specifier === '@tavern/lorebook') return { url: lorebookUrl, shortCircuit: true };
  if (specifier === '@tavern/tabs') return { url: tabsUrl, shortCircuit: true };
  if (specifier === '@tavern/tokenize') return { url: tokenizeUrl, shortCircuit: true };
  return nextResolve(specifier, context);
}
