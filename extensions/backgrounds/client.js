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
  const root = document.documentElement;
  const apiBase = `/api/extensions/${encodeURIComponent(extension.id)}/images`;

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

  function apply(image) {
    if (image) {
      root.style.setProperty('--tavern-background-image', `url("${image.url}")`);
    } else {
      root.style.removeProperty('--tavern-background-image');
    }
    state.selectedKey = image ? keyOf(image) : '';
  }

  async function saveStorage(partial) {
    const data = await api.storage.get(extension.id);
    await api.storage.set(extension.id, { ...data, ...partial });
  }

  async function saveSelection(image) {
    await saveStorage({ background: storedSelection(image) });
  }

  async function setProfile(name) {
    const previous = state.profile;
    state.profile = name;
    try {
      await saveStorage({ profile: name });
    } catch (error) {
      state.profile = previous;
      api.ui.notify(error.message);
    }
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

  const BackgroundsSettings = {
    template: `
      <div class="backgrounds-settings">
        <label class="settings-field">
          <span class="settings-field-head"><span>Profile</span></span>
          <select :value="state.profile" :disabled="profileState.loading" aria-label="Background image generation profile" @change="chooseProfile">
            <option value="">Select a profile</option>
            <option v-for="profile in profiles" :key="profile.name" :value="profile.name">{{ profile.name }}</option>
          </select>
          <small>Used by the Generate background button in the chat composer.</small>
        </label>
        <p v-if="profileState.error" class="error">{{ profileState.error }}</p>
        <p v-else-if="!profileState.loading && !profiles.length" class="muted">No image generation profiles. Create one in Image gen - profiles.</p>
      </div>
    `,
    computed: {
      state() {
        return state;
      },
      profiles() {
        return profiles;
      },
      profileState() {
        return profileState;
      }
    },
    methods: {
      chooseProfile(event) {
        setProfile(event.target.value);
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

  await loadImages();
  try {
    const data = await api.storage.get(extension.id);
    if (typeof data.profile === 'string') state.profile = data.profile;
    apply(findSelection(data.background));
  } catch (error) {
    console.error('Failed to load selected background', error);
  }
  try {
    await api.imagegen.refresh();
  } catch {}

  return () => {
    disposeTab();
    disposeGenerateButton();
    disposeImageTabAction();
    disposeSettings();
    disposePrompt();
    offBackgroundsChanged();
    root.style.removeProperty('--tavern-background-image');
  };
}
