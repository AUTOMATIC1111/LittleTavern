const vueUrl = new URL('../../public/vendor/vue.esm-browser.prod.js', import.meta.url).href;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === 'vue') return { url: vueUrl, shortCircuit: true };
  return nextResolve(specifier, context);
}
