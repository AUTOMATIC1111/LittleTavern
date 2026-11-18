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

let pending = null;

export function refreshImagegenStatus() {
  if (pending) return pending;
  pending = (async () => {
    imagegenStatus.loading = true;
    try {
      const [connectionsData, profilesData] = await Promise.all([
        httpApi.imagegenConnections(),
        httpApi.imagegenProfiles()
      ]);
      imagegenStatus.connections = Array.isArray(connectionsData?.connections)
        ? connectionsData.connections
        : [];
      imagegenStatus.profiles = Array.isArray(profilesData?.profiles)
        ? profilesData.profiles
        : [];
      imagegenStatus.loaded = true;
    } finally {
      imagegenStatus.loading = false;
      pending = null;
    }
  })();
  return pending;
}
