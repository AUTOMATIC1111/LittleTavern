import { computed, reactive } from 'vue';
import { api as httpApi } from '../http.js';

export const imagegenStatus = reactive({
  connections: [],
  profiles: [],
  loaded: false,
  loading: false
});

export const imagegenAvailable = computed(() => (
  imagegenStatus.connections.some(connection => connection.available !== false)
));

const FRESH_MS = 2000;
let pending = null;
let loadedAt = 0;
let requested = 0;

export function refreshImagegenStatus(options = {}) {
  const force = options.force === true;
  if (pending && !force) return pending;
  if (!force && !pending && imagegenStatus.loaded && Date.now() - loadedAt < FRESH_MS) {
    return Promise.resolve();
  }
  const version = ++requested;
  imagegenStatus.loading = true;
  pending = (async () => {
    try {
      const [connectionsData, profilesData] = await Promise.all([
        httpApi.imagegenConnections(),
        httpApi.imagegenProfiles()
      ]);
      if (version !== requested) return;
      imagegenStatus.connections = Array.isArray(connectionsData?.connections)
        ? connectionsData.connections
        : [];
      imagegenStatus.profiles = Array.isArray(profilesData?.profiles)
        ? profilesData.profiles
        : [];
      imagegenStatus.loaded = true;
      loadedAt = Date.now();
    } finally {
      if (version === requested) {
        imagegenStatus.loading = false;
        pending = null;
      }
    }
  })();
  return pending;
}
