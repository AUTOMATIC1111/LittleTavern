import { reactive } from 'vue';
import { labelFor } from './metadata.js';
import { tabSlot } from '@tavern/tabs';

const DEFAULT_PROMPT = 'Describe a background scene as a concise image generation prompt. Focus on the setting, architecture, landscape, lighting, weather, time of day, colors, and mood. Avoid characters, text, dialogue, and close-up subjects. Use comma-separated visual phrases. Do not include explanations, markdown, or quotation marks.';

function keyOf(image) {
  return `${image.source}:${image.name}`;
}

export const backgroundsTab = tabSlot();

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

function isImageFile(file) {
  const name = String(file?.name ?? '').toLowerCase();
  return IMAGE_EXTENSIONS.some(extension => name.endsWith(extension));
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

  const backgroundPromptMode = api.context.registerMode({
    mode: 'inspect',
    label: 'Background prompt',
    description: 'Turns the recent chat into a background image prompt.',
    async build({ messages, targetIndex, instruction, instructionRole } = {}) {
      const index = Number.isInteger(targetIndex) ? targetIndex : (messages?.length || 0) - 1;
      if (index < 0) return null;
      const prompt = api.context.prompt('backgrounds.prompt');
      const text = String(instruction ?? prompt.text ?? '').trim();
      if (!text) return null;
      const context = await api.context.forMessage(index, {
        includeTarget: true,
        mode: 'inspect',
        skipStored: true,
        appendPrompt: text,
        appendRole: instructionRole || prompt.role,
        appendCategory: 'image-tab'
      });
      return { ...context, requestType: 'image-prompt' };
    }
  });
  let profilesPromise = null;
  const profileState = reactive({
    loading: false,
    error: ''
  });
  const blurState = reactive({
    enabled: true,
    strength: 0
  });
  const root = document.documentElement;
  const extensionBase = `/api/extensions/${encodeURIComponent(extension.id)}`;
  const apiBase = `${extensionBase}/images`;
  const matchUrl = `${extensionBase}/match`;
  const MAX_BLUR_CANVAS = 1600;
  const BACKGROUND_FADE_MS = 400;
  let selectedBackground = null;
  let backgroundKey = '';
  let backgroundRender = 0;
  let backgroundUrl = '';
  let bakedSourceUrl = '';
  let backgroundTimer = 0;
  let backgroundFadeTimer = 0;
  let imageRefreshTimer = 0;
  let storedBackground = null;
  let storageLoaded = false;
  let disposed = false;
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

  const blurStrengthField = {
    path: 'blurStrength',
    label: 'Blur Strength',
    type: 'integer',
    default: 6,
    min: 0,
    max: 30,
    step: 1,
    unit: 'px'
  };

  function clampBlurStrength(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return blurStrengthField.default;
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
      if (!keepBaked) restartBackgroundFade();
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
    storedBackground = storedSelection(image);
    await saveStorage({ background: storedBackground });
  }

  async function loadProfiles() {
    if (profilesPromise) return profilesPromise;
    profilesPromise = (async () => {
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
    })();
    try {
      return await profilesPromise;
    } finally {
      profilesPromise = null;
    }
  }

  function profileOptions() {
    return profiles.map(profile => ({ id: profile.name, label: profile.name }));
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
      id: 'background',
      name: 'background',
      inline: true,
      description: 'Change the background image shown behind the chat to match the scene. Describe the scene you want, for example "a dark magical forest". The change applies immediately and stays until changed again.',
      summary: 'Change the background image shown behind the chat.',
      inlineExample: '<background>rain-soaked neon alley at night</background>',
      hidden: true,
      parameters: backgroundToolParameters,
      async execute(args, context) {
        const scene = String(args?.scene ?? '').trim();
        if (!scene) return { content: 'No background scene was provided.' };
        const image = findBackground(scene) || await matchBackground(scene, context?.signal);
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

  async function matchBackground(scene, signal) {
    try {
      const response = await fetch(matchUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scene }),
        signal
      });
      if (!response.ok) return null;
      const data = await response.json().catch(() => null);
      return data?.image ? findSelection(data.image) : null;
    } catch {
      return null;
    }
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

  function restoreStoredBackground() {
    if (!storageLoaded || state.selectedKey) return;
    const image = findSelection(storedBackground);
    if (image) apply(image);
  }

  function scheduleImageRefresh() {
    if (disposed || imageRefreshTimer) return;
    imageRefreshTimer = setTimeout(() => {
      imageRefreshTimer = 0;
      if (!disposed) loadImages();
    }, 5000);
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
      restoreStoredBackground();
      syncBackgroundTool();
      if (data?.pending === true) scheduleImageRefresh();
    } catch (error) {
      state.error = error.message;
    } finally {
      state.loading = false;
    }
  }

  function currentSelection() {
    return state.images.find(image => keyOf(image) === state.selectedKey) || null;
  }

  async function uploadFiles(files) {
    const images = Array.from(files || []).filter(isImageFile);
    if (!images.length || state.uploading) return;

    state.uploading = true;
    state.error = '';
    try {
      for (const file of images) {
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

  function upload(event) {
    const input = event.target;
    const files = [...(input.files || [])];
    input.value = '';
    uploadFiles(files);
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
      <div class="tab-scroll backgrounds-panel">
        <div class="backgrounds-toolbar">
          <label class="btn btn-primary backgrounds-upload" :class="{ busy: state.uploading }">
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
              <span v-if="background.source === 'user'" class="badge badge-filled badge-upper backgrounds-source">Yours</span>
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
          aspectRatio: '16:9',
          settingsLabel: 'Backgrounds',
          promptHint: 'Set the prompt in the Context builder tab.',
          addToChat: true,
          contextMode: backgroundPromptMode
        });
      }
    }
  };

  backgroundsTab.provide({ component: BackgroundsPanel });
  const disposeDropZone = api.ui.registerDropZone({
    id: 'backgrounds.tab',
    label: 'Drop to add as background',
    matches(event, files) {
      if (!event?.target?.closest?.('.backgrounds-panel')) return false;
      if (!files) return true;
      return Array.from(files).some(isImageFile);
    },
    handle(files) {
      return uploadFiles(files);
    }
  });
  const disposeGenerateButton = api.ui.registerActionButton({
    id: 'backgrounds.generate',
    component: GenerateBackgroundButton,
    scope: 'last',
    menu: false,
    label: 'Generate background',
    description: 'Generates a background image from the recent chat.',
    icon: 'icon-backgrounds-generate',
    defaultPlacement: 'hidden',
    order: 170,
    when: () => api.imagegen.available.value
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

  settingsDraft = await api.settings.define({
    id: extension.id,
    normalize: value => ({
      blur: value.blur !== false,
      blurStrength: clampBlurStrength(value.blurStrength),
      profile: typeof value.profile === 'string' ? value.profile : ''
    }),
    fields: [
      {
        path: 'blur',
        label: 'Enable Blur',
        type: 'boolean',
        default: true,
        description: 'Apply a blurred background behind the chat and sidebars.'
      },
      blurStrengthField,
      {
        path: 'profile',
        label: 'Image generation profile',
        type: 'text',
        default: '',
        emptyLabel: 'Select a profile',
        emptyText: 'No image generation profiles. Create one in Settings > Image generation > Profiles.',
        hint: 'Used by the Generate background button in the chat composer.',
        loadOptions: async () => {
          await loadProfiles();
          if (profileState.error) throw new Error(profileState.error);
          return profileOptions();
        }
      }
    ],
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

  await loadImages();
  try {
    const data = await api.storage.get(extension.id);
    storedBackground = data.background ?? null;
    storageLoaded = true;
    apply(findSelection(storedBackground));
  } catch (error) {
    console.error('Failed to load selected background', error);
  }
  const disposeSettings = api.ui.registerSettingsPanel({
    extension,
    settings: settingsDraft,
    order: 31
  });
  try {
    await api.imagegen.refresh();
  } catch {}

  return () => {
    disposed = true;
    clearTimeout(imageRefreshTimer);
    imageRefreshTimer = 0;
    disposeGenerateButton();
    disposeImageTabAction();
    disposeDropZone();
    disposeSettings();
    settingsDraft?.dispose();
    disposePrompt();
    disposeTool?.();
    backgroundPromptMode.dispose();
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
