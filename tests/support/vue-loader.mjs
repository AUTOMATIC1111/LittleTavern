const vueUrl = new URL('../../public/vendor/vue.esm-browser.prod.js', import.meta.url).href;
const emotionConfigUrl = new URL('../../public/emotion-config.js', import.meta.url).href;
const fuzzyUrl = new URL('../../public/fuzzy.js', import.meta.url).href;
const groupChatUrl = new URL('../../public/group-chat.js', import.meta.url).href;
const imageReferencesUrl = new URL('../../public/image-references.js', import.meta.url).href;
const instructTemplateUrl = new URL('../../public/instruct-template.js', import.meta.url).href;
const lorebookUrl = new URL('../../public/lorebook.js', import.meta.url).href;
const logprobStorageUrl = new URL('../../public/logprob-storage.js', import.meta.url).href;
const messageEditUrl = new URL('../../public/message-edit.js', import.meta.url).href;
const messageOperationsUrl = new URL('../../public/message-operations.js', import.meta.url).href;
const messageProjectionsUrl = new URL('../../public/message-projections.js', import.meta.url).href;
const messageSchemaUrl = new URL('../../public/message-schema.js', import.meta.url).href;
const messageViewUrl = new URL('../../public/message-view.js', import.meta.url).href;
const sandboxUrl = new URL('../../public/sandbox.js', import.meta.url).href;
const tabLabelUrl = new URL('../../public/tab-label.js', import.meta.url).href;
const tabsUrl = new URL('../../public/extension-core/tab-slot.js', import.meta.url).href;
const tokenizeUrl = new URL('../../public/tokenize.js', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'vue') return { url: vueUrl, shortCircuit: true };
  if (specifier === '@tavern/emotion-config') return { url: emotionConfigUrl, shortCircuit: true };
  if (specifier === '@tavern/fuzzy') return { url: fuzzyUrl, shortCircuit: true };
  if (specifier === '@tavern/group-chat') return { url: groupChatUrl, shortCircuit: true };
  if (specifier === '@tavern/image-references') return { url: imageReferencesUrl, shortCircuit: true };
  if (specifier === '@tavern/instruct-template') return { url: instructTemplateUrl, shortCircuit: true };
  if (specifier === '@tavern/lorebook') return { url: lorebookUrl, shortCircuit: true };
  if (specifier === '@tavern/logprob-storage') return { url: logprobStorageUrl, shortCircuit: true };
  if (specifier === '@tavern/message-edit') return { url: messageEditUrl, shortCircuit: true };
  if (specifier === '@tavern/message-operations') return { url: messageOperationsUrl, shortCircuit: true };
  if (specifier === '@tavern/message-projections') return { url: messageProjectionsUrl, shortCircuit: true };
  if (specifier === '@tavern/message-schema') return { url: messageSchemaUrl, shortCircuit: true };
  if (specifier === '@tavern/message-view') return { url: messageViewUrl, shortCircuit: true };
  if (specifier === '@tavern/sandbox') return { url: sandboxUrl, shortCircuit: true };
  if (specifier === '@tavern/tab-label') return { url: tabLabelUrl, shortCircuit: true };
  if (specifier === '@tavern/tabs') return { url: tabsUrl, shortCircuit: true };
  if (specifier === '@tavern/tokenize') return { url: tokenizeUrl, shortCircuit: true };
  return nextResolve(specifier, context);
}
