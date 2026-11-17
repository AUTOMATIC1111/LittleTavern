import { reactive } from 'vue';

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

export async function setup(api, extension) {
  const state = reactive({
    images: [],
    selectedKey: '',
    loading: true,
    uploading: false,
    deleting: '',
    error: ''
  });
  const root = document.documentElement;
  const apiBase = `/api/extensions/${encodeURIComponent(extension.id)}/images`;

  function apply(image) {
    if (image) {
      root.style.setProperty('--tavern-background-image', `url("${image.url}")`);
    } else {
      root.style.removeProperty('--tavern-background-image');
    }
    state.selectedKey = image ? keyOf(image) : '';
  }

  async function saveSelection(image) {
    const data = await api.storage.get(extension.id);
    await api.storage.set(extension.id, { ...data, background: storedSelection(image) });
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
    return { backgroundImage: `url("${background.url}")` };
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

  const disposeTab = api.ui.registerTab({
    id: 'backgrounds',
    label: 'Backgrounds',
    icon: 'icon-tab-backgrounds',
    component: BackgroundsPanel,
    order: 10
  });

  await loadImages();
  try {
    const data = await api.storage.get(extension.id);
    apply(findSelection(data.background));
  } catch (error) {
    console.error('Failed to load selected background', error);
  }

  return () => {
    disposeTab();
    root.style.removeProperty('--tavern-background-image');
  };
}
