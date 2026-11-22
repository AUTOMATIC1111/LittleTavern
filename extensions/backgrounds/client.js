import { reactive } from 'vue';

const DEFAULT_PROMPT = 'Describe a background scene as a concise image generation prompt. Focus on the setting, architecture, landscape, lighting, weather, time of day, colors, and mood. Avoid characters, text, dialogue, and close-up subjects. Use comma-separated visual phrases. Do not include explanations, markdown, or quotation marks.';

function labelFor(file) {
  return file
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, character => character.toUpperCase());
}

function keyOf(image) {
  return `${image.source}:${image.name}`;
}

const backgroundToolParameters = reactive({
  type: 'object',
  properties: {
    scene: {
      type: 'string',
      description: 'Describe the background scene you want to show.'
    }
  },
  required: ['scene'],
  additionalProperties: false
});

const BACKGROUND_SELECT_TIMEOUT_MS = 12000;

function storedSelection(image) {
  return image ? { source: image.source, file: image.name } : null;
}

const IMAGE_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif'];
const MIME_EXTENSIONS = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/avif', '.avif']
]);

function imageExtension(mime) {
  return MIME_EXTENSIONS.get(mime) || '.png';
}

function backgroundFileName(value, mime) {
  const name = String(value ?? '').trim().replace(/[\\/]/g, '');
  const extension = imageExtension(mime);
  for (const candidate of IMAGE_EXTENSIONS) {
    if (name.toLowerCase().endsWith(candidate)) {
      return `${name.slice(0, -candidate.length)}${extension}`;
    }
  }
  return `${name}${extension}`;
}

function base64ToBlob(base64, mime) {
  const binary = atob(String(base64 ?? ''));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mime || 'image/png' });
}

export async function setup(api, extension) {
  const state = reactive({
    images: [],
    selectedKey: '',
    loading: true,
    uploading: false,
    deleting: '',
    error: '',
    profile: ''
  });
  const profiles = reactive([]);
  const profileState = reactive({
    loading: false,
    error: ''
  });
  const blurState = reactive({
    enabled: true,
    strength: 12
  });
  const root = document.documentElement;
  const apiBase = `/api/extensions/${encodeURIComponent(extension.id)}/images`;
  const MAX_BLUR_CANVAS = 1600;
  const BACKGROUND_FADE_MS = 400;
  let selectedBackground = null;
  let backgroundKey = '';
  let backgroundRender = 0;
  let backgroundUrl = '';
  let bakedSourceUrl = '';
  let backgroundTimer = 0;
  let backgroundFadeTimer = 0;
  let disposeTool = null;

  const disposeImageTabAction = api.ui.registerImageTabAction({
    id: 'backgrounds.save',
    label: 'Save as background',
    busyLabel: 'Saving...',
    order: 10,
    when: ({ image }) => Boolean(image),
    async run({ image, suggestedName }) {
      const value = window.prompt('Background name', suggestedName);
      if (value === null) return;
      const trimmed = value.trim();
      if (!trimmed) throw new Error('Background name is required.');
      const name = backgroundFileName(trimmed, image.mime);
      const response = await fetch(`${apiBase}?name=${encodeURIComponent(name)}`, {
        method: 'POST',
        headers: { 'Content-Type': image.mime },
        body: base64ToBlob(image.base64, image.mime)
      });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to save background.');
      api.events.emit('backgroundsChanged', { image: data?.image ?? null });
      const savedName = typeof data?.image?.name === 'string' && data.image.name ? data.image.name : name;
      api.ui.toast.info(`Saved "${savedName}" as a background.`, 'Background');
    }
  });

  function setBackgroundImage(url) {
    if (url) {
      root.style.setProperty('--tavern-background-image', `url("${url}")`);
    } else {
      root.style.removeProperty('--tavern-background-image');
    }
  }

  function setBlurredBackgroundImage(url) {
    if (url) {
      root.style.setProperty('--tavern-blurred-background-image', `url("${url}")`);
    } else {
      root.style.removeProperty('--tavern-blurred-background-image');
    }
  }

  function restartBackgroundFade() {
    root.classList.remove('tavern-background-fade');
    void root.offsetWidth;
    root.classList.add('tavern-background-fade');
    if (backgroundFadeTimer) clearTimeout(backgroundFadeTimer);
    backgroundFadeTimer = setTimeout(() => {
      backgroundFadeTimer = 0;
      root.classList.remove('tavern-background-fade');
    }, BACKGROUND_FADE_MS);
  }

  function releaseBackgroundUrl() {
    if (!backgroundUrl) return;
    URL.revokeObjectURL(backgroundUrl);
    backgroundUrl = '';
  }

  function clearBakedBackground() {
    releaseBackgroundUrl();
    bakedSourceUrl = '';
    setBlurredBackgroundImage('');
    root.classList.remove('tavern-panes-baked');
    root.classList.remove('tavern-background-fade');
    if (backgroundFadeTimer) clearTimeout(backgroundFadeTimer);
    backgroundFadeTimer = 0;
  }

  function clampBlurStrength(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 12;
    return Math.min(30, Math.max(0, number));
  }

  function readBlur() {
    return { enabled: blurState.enabled && blurState.strength > 0, strength: blurState.strength };
  }


  function loadBackgroundImage(url) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to load background image'));
      image.src = url;
    });
  }

  function canvasBlob(canvas) {
    if (typeof canvas.toBlob !== 'function') return Promise.resolve(null);
    return new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  }

  async function decodeUrl(url) {
    const image = new Image();
    image.decoding = 'async';
    const loaded = new Promise((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('Failed to decode blurred background'));
    });
    image.src = url;
    if (typeof image.decode === 'function') {
      try {
        await image.decode();
        return;
      } catch {}
    }
    await loaded;
  }

  async function renderBlurredBackground(image, viewportWidth, viewportHeight, strength) {
    const naturalWidth = image.naturalWidth;
    const naturalHeight = image.naturalHeight;
    if (!naturalWidth || !naturalHeight) return null;
    const target = Math.min(MAX_BLUR_CANVAS, Math.max(viewportWidth, viewportHeight) * 1.25);
    const canvasScale = Math.min(1, target / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * canvasScale));
    const height = Math.max(1, Math.round(naturalHeight * canvasScale));
    const displayScale = Math.max(viewportWidth / width, viewportHeight / height);
    const radius = Math.max(0.5, strength / displayScale);
    const pad = Math.max(1, Math.ceil(radius * 3));
    const paddedWidth = width + pad * 2;
    const paddedHeight = height + pad * 2;
    const padded = document.createElement('canvas');
    padded.width = paddedWidth;
    padded.height = paddedHeight;
    const paddedContext = typeof padded.getContext === 'function' ? padded.getContext('2d') : null;
    if (!paddedContext) return null;
    paddedContext.drawImage(image, 0, 0, naturalWidth, naturalHeight, pad, pad, width, height);
    const lastX = Math.max(0, naturalWidth - 1);
    const lastY = Math.max(0, naturalHeight - 1);
    paddedContext.drawImage(image, 0, 0, 1, naturalHeight, 0, pad, pad, height);
    paddedContext.drawImage(image, lastX, 0, 1, naturalHeight, pad + width, pad, pad, height);
    paddedContext.drawImage(image, 0, 0, naturalWidth, 1, pad, 0, width, pad);
    paddedContext.drawImage(image, 0, lastY, naturalWidth, 1, pad, pad + height, width, pad);
    paddedContext.drawImage(image, 0, 0, 1, 1, 0, 0, pad, pad);
    paddedContext.drawImage(image, lastX, 0, 1, 1, pad + width, 0, pad, pad);
    paddedContext.drawImage(image, 0, lastY, 1, 1, 0, pad + height, pad, pad);
    paddedContext.drawImage(image, lastX, lastY, 1, 1, pad + width, pad + height, pad, pad);
    const blurredPadded = document.createElement('canvas');
    blurredPadded.width = paddedWidth;
    blurredPadded.height = paddedHeight;
    const blurContext = typeof blurredPadded.getContext === 'function' ? blurredPadded.getContext('2d') : null;
    if (!blurContext || typeof blurContext.filter !== 'string') return null;
    blurContext.filter = `blur(${radius}px) saturate(1.2)`;
    blurContext.drawImage(padded, 0, 0);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!context) return null;
    context.drawImage(blurredPadded, pad, pad, width, height, 0, 0, width, height);
    const blob = await canvasBlob(canvas);
    if (!blob) return null;
    const url = URL.createObjectURL(blob);
    try {
      await decodeUrl(url);
    } catch (error) {
      URL.revokeObjectURL(url);
      throw error;
    }
    return url;
  }

  function scheduleBackgroundRefresh(delay = 250) {
    if (backgroundTimer) clearTimeout(backgroundTimer);
    backgroundTimer = setTimeout(() => {
      backgroundTimer = 0;
      refreshBackground();
    }, delay);
  }

  function onWindowResize() {
    scheduleBackgroundRefresh();
  }

  async function refreshBackground() {
    const image = selectedBackground;
    const blur = readBlur();
    const width = Math.max(1, Math.round(window.innerWidth || 0));
    const height = Math.max(1, Math.round(window.innerHeight || 0));
    const key = image ? `${image.url}|${blur.enabled}|${blur.strength}|${width}x${height}` : '';
    if (key === backgroundKey) return;
    backgroundKey = key;
    const token = ++backgroundRender;
    if (!image) {
      clearBakedBackground();
      setBackgroundImage('');
      return;
    }
    setBackgroundImage(image.url);
    if (!blur.enabled) {
      clearBakedBackground();
      return;
    }
    const keepBaked = Boolean(backgroundUrl) && bakedSourceUrl === image.url;
    if (!keepBaked) clearBakedBackground();
    try {
      const source = await loadBackgroundImage(image.url);
      if (token !== backgroundRender || selectedBackground !== image) return;
      const url = await renderBlurredBackground(source, width, height, blur.strength);
      if (token !== backgroundRender || selectedBackground !== image) {
        if (url) URL.revokeObjectURL(url);
        return;
      }
      if (!url) {
        if (!keepBaked) clearBakedBackground();
        return;
      }
      releaseBackgroundUrl();
      backgroundUrl = url;
      bakedSourceUrl = image.url;
      setBlurredBackgroundImage(url);
      root.classList.add('tavern-panes-baked');
      restartBackgroundFade();
    } catch (error) {
      if (token === backgroundRender && !keepBaked) clearBakedBackground();
      console.error('Failed to render blurred background', error);
    }
  }

  function apply(image) {
    selectedBackground = image;
    state.selectedKey = image ? keyOf(image) : '';
    root.classList.toggle('tavern-has-background', Boolean(image));
    refreshBackground();
  }

  async function saveStorage(partial) {
    const data = await api.storage.get(extension.id);
    await api.storage.set(extension.id, { ...data, ...partial });
  }

  async function saveSelection(image) {
    await saveStorage({ background: storedSelection(image) });
  }

  async function loadProfiles() {
    if (profileState.loading) return;
    profileState.loading = true;
    profileState.error = '';
    try {
      await api.imagegen.refresh();
      const available = api.imagegen.profiles()
        .filter(profile => profile.available !== false)
        .map(profile => ({ name: profile.name }));
      profiles.splice(0, profiles.length, ...available);
    } catch (error) {
      profileState.error = error.message;
    } finally {
      profileState.loading = false;
    }
  }

  async function choose(image) {
    apply(image);
    try {
      await saveSelection(image);
    } catch (error) {
      api.ui.notify(error.message);
    }
  }

  function syncBackgroundTool() {
    disposeTool?.();
    disposeTool = null;
    if (!state.images.length) return;
    disposeTool = api.tools.register({
      id: 'set-background',
      name: 'set_background',
      inline: true,
      description: 'Change the background image shown behind the chat to match the scene. Describe the scene you want, for example "a dark magical forest". The change applies immediately and stays until changed again.',
      summary: 'Change the background image shown behind the chat.',
      hidden: true,
      parameters: backgroundToolParameters,
      async execute(args, context) {
        const scene = String(args?.scene ?? '').trim();
        if (!scene) return { content: 'No background scene was provided.' };
        const image = findBackground(scene) || await selectBackground(scene, context?.signal);
        if (!image) return { content: 'No matching background was found.' };
        await choose(image);
        return { content: `Background changed to ${image.label}.` };
      }
    });
  }

  function normalizedName(value) {
    return String(value ?? '')
      .toLowerCase()
      .replace(/\.[^.]+$/, '')
      .replace(/[_-]+/g, ' ')
      .replace(/[^\p{L}\p{N} ]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function findBackground(value) {
    const text = String(value ?? '').trim();
    if (!text) return null;
    const lower = text.toLowerCase();
    const normalized = normalizedName(text);
    return state.images.find(image => image.name === text)
      || state.images.find(image => image.name.toLowerCase() === lower)
      || state.images.find(image => image.label.toLowerCase() === lower)
      || state.images.find(image => normalizedName(image.name) === normalized)
      || state.images.find(image => normalizedName(image.label) === normalized)
      || null;
  }

  function backgroundLabels() {
    const labels = [];
    const seen = new Set();
    for (const image of state.images) {
      if (seen.has(image.label)) continue;
      seen.add(image.label);
      labels.push(image.label);
    }
    return labels;
  }

  async function selectBackground(scene, signal) {
    const labels = backgroundLabels();
    if (!labels.length) return null;
    const controller = new AbortController();
    const abort = () => controller.abort();
    if (signal?.aborted) controller.abort();
    else signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(), BACKGROUND_SELECT_TIMEOUT_MS);
    const params = { temperature: 0, max_tokens: 128 };
    try {
      const data = await api.providers.list();
      const provider = data.providers.find(item => item.id === data.defaultProvider);
      if (provider?.type === 'llamacpp') params.chat_template_kwargs = { enable_thinking: false };
    } catch {}
    let output = '';
    try {
      await api.generate.stream([
        {
          role: 'system',
          content: `Choose the background image that best matches the requested scene. Reply with exactly one label from the list, or NONE if none fit. Do not explain.\n\nLabels:\n${labels.map(label => `- ${label}`).join('\n')}`
        },
        { role: 'user', content: `Requested scene: ${scene}` }
      ], {
        signal: controller.signal,
        toolChoice: 'none',
        params,
        onEvent(event) {
          if (event.type === 'delta' && typeof event.text === 'string') output += event.text;
        }
      });
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }
    const text = output.trim().replace(/^[\s"'`]+|[\s"'`]+$/g, '').trim();
    if (!text || /^none\b/i.test(text)) return null;
    const picked = findBackground(text);
    if (picked) return picked;
    const lower = text.toLowerCase();
    return labels
      .slice()
      .sort((left, right) => right.length - left.length)
      .map(label => state.images.find(image => image.label === label))
      .find(image => image && lower.includes(image.label.toLowerCase()))
      || null;
  }

  function findSelection(stored) {
    if (typeof stored === 'string' && stored) {
      return state.images.find(image => image.source === 'bundled' && image.name === stored)
        || state.images.find(image => image.name === stored)
        || null;
    }
    if (stored && typeof stored === 'object') {
      const source = stored.source === 'user' ? 'user' : 'bundled';
      const file = typeof stored.file === 'string' ? stored.file : '';
      return state.images.find(image => image.source === source && image.name === file) || null;
    }
    return null;
  }

  async function loadImages() {
    state.error = '';
    try {
      const response = await fetch(apiBase, { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to load images');
      state.images = (Array.isArray(data?.images) ? data.images : []).map(image => ({
        ...image,
        label: labelFor(image.name)
      }));
      syncBackgroundTool();
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
    }
  }

  function currentSelection() {
    return state.images.find(image => keyOf(image) === state.selectedKey) || null;
  }

  async function upload(event) {
    const input = event.target;
    const files = [...(input.files || [])];
    input.value = '';
    if (!files.length || state.uploading) return;

    state.uploading = true;
    state.error = '';
    try {
      for (const file of files) {
        const url = `${apiBase}?name=${encodeURIComponent(file.name)}`;
        const response = await fetch(url, {
          method: 'POST',
          headers: file.type ? { 'Content-Type': file.type } : {},
          body: file
        });
        const data = await response.json().catch(() => null);
        if (!response.ok) throw new Error(data?.error || `Failed to upload ${file.name}`);
      }
    } catch (error) {
      state.error = error.message;
      api.ui.notify(error.message);
    } finally {
      state.uploading = false;
      await loadImages();
      const selected = currentSelection();
      if (selected) apply(selected);
    }
  }

  async function remove(image) {
    if (image.source !== 'user' || state.deleting) return;
    const key = keyOf(image);
    state.deleting = key;
    state.error = '';
    try {
      const response = await fetch(`${apiBase}/${encodeURIComponent(image.name)}`, { method: 'DELETE' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to delete image');
      if (state.selectedKey === key) {
        apply(null);
        await saveSelection(null);
      }
      await loadImages();
    } catch (error) {
      state.error = error.message;
      api.ui.notify(error.message);
    } finally {
      state.deleting = '';
    }
  }

  function cardStyle(background) {
    return { '--background-card-image': `url("${background.url}")` };
  }

  function isSelected(background) {
    return state.selectedKey === keyOf(background);
  }

  function isDeleting(background) {
    return state.deleting === keyOf(background);
  }

  const BackgroundsPanel = {
    template: `
      <div class="backgrounds-panel">
        <div class="backgrounds-toolbar">
          <label class="backgrounds-upload" :class="{ busy: state.uploading }">
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
              multiple
              :disabled="state.uploading"
              @change="upload"
            >
            <span>{{ state.uploading ? 'Uploading...' : 'Upload images' }}</span>
          </label>
          <span v-if="state.error" class="backgrounds-error">{{ state.error }}</span>
        </div>
        <p v-if="state.loading" class="backgrounds-status">Loading images...</p>
        <div v-else class="backgrounds-grid">
          <button type="button" class="backgrounds-card backgrounds-none" :class="{ active: !state.selectedKey }" @click="choose(null)">
            <span class="backgrounds-label">None</span>
          </button>
          <div v-for="background in state.images" :key="background.source + ':' + background.name" class="backgrounds-card-wrap">
            <button
              type="button"
              class="backgrounds-card"
              :class="{ active: isSelected(background) }"
              :style="cardStyle(background)"
              :title="background.name"
              @click="choose(background)"
            >
              <span class="backgrounds-label">{{ background.label }}</span>
              <span v-if="background.source === 'user'" class="backgrounds-source">Yours</span>
            </button>
            <button
              v-if="background.source === 'user'"
              type="button"
              class="backgrounds-delete"
              :disabled="isDeleting(background)"
              title="Delete image"
              aria-label="Delete image"
              @click="remove(background)"
            >&times;</button>
          </div>
        </div>
      </div>
    `,
    setup() {
      return { state, choose, upload, remove, cardStyle, isSelected, isDeleting };
    }
  };

  let settingsDraft;

  const BackgroundsSettings = {
    template: `
      <div class="backgrounds-settings">
        <label class="settings-option" :class="{ 'changed-field': changed('blur') }">
          <input type="checkbox" :checked="draft.blur" aria-label="Enable Blur" @change="updateBlur">
          <span class="settings-option-text">
            <span class="settings-option-title">Enable Blur</span>
            <span class="settings-option-description">Apply a blurred background behind the chat and sidebars.</span>
          </span>
        </label>
        <label class="settings-field" :class="{ 'changed-field': changed('blurStrength') }">
          <span class="settings-field-head"><span>Blur Strength (px)</span></span>
          <slider-input :model-value="draft.blurStrength" :min="0" :max="30" :step="1" input-label="Blur Strength" @update:model-value="previewBlurStrength"></slider-input>
        </label>
        <label class="settings-field" :class="{ 'changed-field': changed('profile') }">
          <span class="settings-field-head"><span>Image generation profile</span></span>
          <select :value="draft.profile" :disabled="profileState.loading" aria-label="Background image generation profile" @change="chooseProfile">
            <option value="">Select a profile</option>
            <option v-for="profile in profiles" :key="profile.name" :value="profile.name">{{ profile.name }}</option>
          </select>
          <small>Used by the Generate background button in the chat composer.</small>
        </label>
        <p v-if="profileState.error" class="error">{{ profileState.error }}</p>
        <p v-else-if="!profileState.loading && !profiles.length" class="muted">No image generation profiles. Create one in Settings > Image generation > Profiles.</p>
      </div>
    `,
    computed: {
      draft() {
        return settingsDraft?.draft || { blur: blurState.enabled, blurStrength: blurState.strength, profile: state.profile };
      },
      profiles() {
        return profiles;
      },
      profileState() {
        return profileState;
      }
    },
    methods: {
      changed(path) {
        return Boolean(settingsDraft?.changed(path));
      },
      updateBlur(event) {
        if (!settingsDraft) return;
        settingsDraft.draft.blur = event.target.checked;
      },
      previewBlurStrength(value) {
        if (!settingsDraft) return;
        settingsDraft.draft.blurStrength = clampBlurStrength(value);
      },
      chooseProfile(event) {
        if (!settingsDraft) return;
        settingsDraft.draft.profile = event.target.value;
      }
    },
    mounted() {
      loadProfiles();
    }
  };


  const GenerateBackgroundButton = {
    template: `
      <button type="button" class="message-action backgrounds-generate" :disabled="disabled" title="Generate background" aria-label="Generate background" @click="run">
        <span class="icon icon-backgrounds-generate" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return api.activity.busy.value;
      }
    },
    methods: {
      run() {
        const instruction = api.context.prompt('backgrounds.prompt');
        api.ui.openImageTab({
          profile: state.profile,
          instruction: instruction.text,
          instructionRole: instruction.role,
          settingsLabel: 'Backgrounds',
          promptHint: 'Set the prompt in the Context Builder tab.',
          addToChat: true
        });
      }
    }
  };

  const disposeTab = api.ui.registerTab({
    id: 'backgrounds',
    label: 'Backgrounds',
    icon: 'icon-tab-backgrounds',
    component: BackgroundsPanel,
    order: 10
  });
  const disposeGenerateButton = api.ui.registerActionButton({
    id: 'backgrounds.generate',
    component: GenerateBackgroundButton,
    scope: 'last',
    menu: false,
    label: 'Generate background',
    icon: 'icon-backgrounds-generate',
    defaultPlacement: 'hidden',
    order: 11,
    when: () => api.imagegen.available.value
  });
  const disposeSettings = api.ui.registerSettingsPanel({
    extension,
    component: BackgroundsSettings,
    order: 31
  });
  const disposePrompt = api.context.registerPrompt({
    id: 'backgrounds.prompt',
    label: 'Prompt for generating background',
    description: 'Prompt used to turn the recent chat into a background image prompt before generating.',
    role: 'system',
    text: DEFAULT_PROMPT,
    order: 20
  });
  const offBackgroundsChanged = api.events.on('backgroundsChanged', () => {
    loadImages();
  });
  window.addEventListener('resize', onWindowResize);

  await loadImages();
  try {
    const data = await api.storage.get(extension.id);
    if (typeof data.profile === 'string') state.profile = data.profile;
    if (typeof data.blur === 'boolean') blurState.enabled = data.blur;
    blurState.strength = clampBlurStrength(data.blurStrength);
    apply(findSelection(data.background));
  } catch (error) {
    console.error('Failed to load selected background', error);
  }
  settingsDraft = await api.settings.createDraft({
    id: extension.id,
    defaults: { blur: true, blurStrength: 12, profile: '' },
    normalize: value => ({
      blur: value.blur !== false,
      blurStrength: clampBlurStrength(value.blurStrength),
      profile: typeof value.profile === 'string' ? value.profile : ''
    }),
    onApply(value) {
      blurState.enabled = value.blur;
      blurState.strength = value.blurStrength;
      state.profile = value.profile;
      refreshBackground();
    }
  });
  blurState.enabled = settingsDraft.applied.blur;
  blurState.strength = settingsDraft.applied.blurStrength;
  state.profile = settingsDraft.applied.profile;
  try {
    await api.imagegen.refresh();
  } catch {}

  return () => {
    disposeTab();
    disposeGenerateButton();
    disposeImageTabAction();
    disposeSettings();
    settingsDraft?.dispose();
    disposePrompt();
    disposeTool?.();
    offBackgroundsChanged();
    window.removeEventListener('resize', onWindowResize);
    if (backgroundTimer) clearTimeout(backgroundTimer);
    if (backgroundFadeTimer) clearTimeout(backgroundFadeTimer);
    backgroundRender += 1;
    clearBakedBackground();
    root.classList.remove('tavern-has-background');
    root.style.removeProperty('--tavern-background-image');
  };
}
