function preset(value, label, note = '') {
  return {
    value,
    label,
    description: note ? `${value} (${note})` : value
  };
}

const openAiCompatiblePresets = [
  preset('https://api.openai.com/v1', 'OpenAI'),
  preset('https://generativelanguage.googleapis.com/v1beta/openai', 'Google Gemini (AI Studio)', 'OpenAI-compatible endpoint'),
  preset('https://api.cohere.ai/compatibility/v1', 'Cohere', 'OpenAI-compatible endpoint'),
  preset('https://<resource>.openai.azure.com/openai/v1', 'Azure OpenAI', 'replace <resource>; use the deployment name as model'),
  preset('https://api.mistral.ai/v1', 'Mistral AI'),
  preset('https://api.groq.com/openai/v1', 'Groq'),
  preset('https://api.deepseek.com', 'DeepSeek'),
  preset('https://api.deepseek.com/beta', 'DeepSeek (beta)'),
  preset('https://api.x.ai/v1', 'xAI'),
  preset('https://api.together.xyz/v1', 'Together AI'),
  preset('https://api.fireworks.ai/inference/v1', 'Fireworks AI'),
  preset('https://api.perplexity.ai', 'Perplexity'),
  preset('https://api.ai21.com/studio/v1', 'AI21 Labs'),
  preset('https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'Alibaba Model Studio (Singapore)'),
  preset('https://dashscope.aliyuncs.com/compatible-mode/v1', 'Alibaba Model Studio (Beijing)'),
  preset('https://api.cloudflare.com/client/v4/accounts/<account_id>/ai/v1', 'Cloudflare Workers AI', 'replace <account_id>'),
  preset('https://openrouter.ai/api/v1', 'OpenRouter'),
  preset('https://llm.chutes.ai/v1', 'Chutes'),
  preset('https://nano-gpt.com/api/v1', 'NanoGPT'),
  preset('https://api.aimlapi.com/v1', 'AI/ML API'),
  preset('https://api.electronhub.ai/v1', 'ElectronHub'),
  preset('https://gen.pollinations.ai/v1', 'Pollinations'),
  preset('https://text.pollinations.ai/v1', 'Pollinations (anonymous)'),
  preset('https://api.moonshot.ai/v1', 'Moonshot / Kimi'),
  preset('https://api.z.ai/api/paas/v4', 'Z.ai'),
  preset('https://api.z.ai/api/coding/paas/v4', 'Z.ai (coding plan)'),
  preset('https://api.siliconflow.com/v1', 'SiliconFlow (global)'),
  preset('https://api.siliconflow.cn/v1', 'SiliconFlow (China)'),
  preset('https://api.minimax.io/v1', 'MiniMax (global)'),
  preset('https://api.minimaxi.com/v1', 'MiniMax (China)'),
  preset('https://api.featherless.ai/v1', 'Featherless'),
  preset('https://router.huggingface.co/v1', 'Hugging Face Router'),
  preset('https://api.cerebras.ai/v1', 'Cerebras'),
  preset('https://api.sambanova.ai/v1', 'SambaNova'),
  preset('https://api.novita.ai/v3/openai', 'Novita AI'),
  preset('https://api.hyperbolic.xyz/v1', 'Hyperbolic')
];

const localChatPresets = [
  preset('http://localhost:11434/v1', 'Ollama'),
  preset('http://localhost:1234/v1', 'LM Studio'),
  preset('http://localhost:8080/v1', 'llama.cpp'),
  preset('http://localhost:8000/v1', 'vLLM'),
  preset('http://localhost:5001/v1', 'KoboldCpp'),
  preset('http://localhost:5000/v1', 'Text generation webui'),
  preset('http://localhost:2242/v1', 'Aphrodite')
];

const openAiTextPresets = [
  preset('https://api.openai.com/v1', 'OpenAI'),
  preset('https://api.together.xyz/v1', 'Together AI'),
  preset('https://neuro.mancer.tech/oai/v1', 'Mancer'),
  preset('https://dreamgen.com/api/openai/v1', 'DreamGen'),
  preset('https://api.totalgpt.ai/v1', 'InfermaticAI'),
  preset('https://api.featherless.ai/v1', 'Featherless'),
  preset('https://router.huggingface.co/v1', 'Hugging Face Router')
];

const localTextPresets = [
  preset('http://localhost:5000/v1', 'Text generation webui or TabbyAPI'),
  preset('http://localhost:5001/v1', 'KoboldCpp'),
  preset('http://localhost:2242/v1', 'Aphrodite'),
  preset('http://localhost:8080/v1', 'llama.cpp or LocalAI'),
  preset('http://localhost:8000/v1', 'vLLM')
];

const anthropicPresets = [
  preset('https://api.anthropic.com', 'Anthropic'),
  preset('https://api.deepseek.com/anthropic', 'DeepSeek'),
  preset('https://api.minimax.io/anthropic', 'MiniMax (global)'),
  preset('https://api-us.minimax.io/anthropic', 'MiniMax (US)'),
  preset('https://api.moonshot.ai/anthropic', 'Moonshot / Kimi'),
  preset('https://api.z.ai/api/anthropic', 'Z.ai'),
  preset('https://dashscope-intl.aliyuncs.com/apps/anthropic', 'Alibaba Model Studio (Singapore)'),
  preset('https://dashscope.aliyuncs.com/apps/anthropic', 'Alibaba Model Studio (Beijing)'),
  preset('https://opencode.ai/inference/go/anthropic', 'OpenCode Go')
];

export const PROVIDER_BASE_URL_PRESETS = {
  generic: [...openAiCompatiblePresets, ...localChatPresets],
  anthropic: anthropicPresets,
  openrouter: [preset('https://openrouter.ai/api/v1', 'OpenRouter')],
  'opencode-go': [preset('https://opencode.ai/inference/go/openai/v1', 'OpenCode Go')],
  'opencode-zen': [preset('https://opencode.ai/inference/openai/v1', 'OpenCode Zen')],
  llamacpp: [preset('http://localhost:8080/v1', 'llama.cpp')],
  'llamacpp-text': [preset('http://localhost:8080/v1', 'llama.cpp text')],
  tabbyapi: [preset('http://localhost:5000/v1', 'TabbyAPI')],
  'tabbyapi-text': [preset('http://localhost:5000/v1', 'TabbyAPI text')],
  vllm: [preset('http://localhost:8000/v1', 'vLLM')],
  'vllm-text': [preset('http://localhost:8000/v1', 'vLLM text')],
  'openai-text': [...openAiTextPresets, ...localTextPresets]
};

export function providerBaseUrlOptions(backend) {
  const id = typeof backend?.id === 'string' ? backend.id : '';
  const presets = PROVIDER_BASE_URL_PRESETS[id];
  if (Array.isArray(presets) && presets.length > 0) {
    return presets.map(item => ({ ...item }));
  }
  const fallback = typeof backend?.defaultBaseUrl === 'string' && backend.defaultBaseUrl
    ? backend.defaultBaseUrl
    : (typeof backend?.baseUrlPlaceholder === 'string' ? backend.baseUrlPlaceholder : '');
  if (!fallback) return [];
  return [preset(fallback, typeof backend?.name === 'string' && backend.name ? backend.name : 'Default')];
}
