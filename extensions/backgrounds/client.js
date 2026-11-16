import { reactive } from 'vue';

const baseUrl = new URL('./', import.meta.url);

function assetUrl(file) {
  return new URL(`backgrounds/${encodeURIComponent(file)}`, baseUrl).href;
}

function labelFor(file) {
  return file
    .replace(/\.[^.]+$/, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^./, character => character.toUpperCase());
}

export async function setup(api, extension) {
  const state = reactive({ backgrounds: [], selected: '' });
  const root = document.documentElement;

  function apply(file) {
    if (file) {
      root.style.setProperty('--tavern-background-image', `url("${assetUrl(file)}")`);
    } else {
      root.style.removeProperty('--tavern-background-image');
    }
    state.selected = file || '';
  }

  async function choose(file) {
    apply(file);
    try {
      await api.storage.set(extension.id, { background: file || '' });
    } catch (error) {
      api.ui.notify(error.message);
    }
  }

  function cardStyle(background) {
    return { backgroundImage: `url("${background.url}")` };
  }

  const BackgroundsPanel = {
    template: `
      <div class="backgrounds-panel">
        <div class="backgrounds-grid">
          <button type="button" class="backgrounds-card backgrounds-none" :class="{ active: !state.selected }" @click="choose('')">
            <span class="backgrounds-label">None</span>
          </button>
          <button
            v-for="background in state.backgrounds"
            :key="background.file"
            type="button"
            class="backgrounds-card"
            :class="{ active: state.selected === background.file }"
            :style="cardStyle(background)"
            :title="background.label"
            @click="choose(background.file)"
          >
            <span class="backgrounds-label">{{ background.label }}</span>
          </button>
        </div>
      </div>
    `,
    setup() {
      return { state, choose, cardStyle };
    }
  };

  const disposeTab = api.ui.registerTab({
    id: 'backgrounds',
    label: 'Backgrounds',
    icon: 'icon-tab-backgrounds',
    component: BackgroundsPanel,
    order: 10
  });

  try {
    const response = await fetch(new URL('backgrounds.json', baseUrl));
    if (response.ok) {
      const files = await response.json();
      state.backgrounds = files.map(file => ({ file, label: labelFor(file), url: assetUrl(file) }));
    }
  } catch (error) {
    console.error('Failed to load backgrounds', error);
  }

  try {
    const data = await api.storage.get(extension.id);
    if (typeof data.background === 'string' && data.background) apply(data.background);
  } catch (error) {
    console.error('Failed to load selected background', error);
  }

  return () => {
    disposeTab();
    root.style.removeProperty('--tavern-background-image');
  };
}
