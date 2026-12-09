import { computed, onActivated, onBeforeUnmount, onMounted, reactive } from 'vue';
import { api as httpApi } from '../http.js';
import { providerModelSourceKey } from '../provider-model-source.js';
import { registerSettingsDraft } from '../settings-definition.js';

function cleanText(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function requestTypeDescriptions(owners) {
  const seen = new Set();
  const descriptions = [];
  for (const owner of Array.isArray(owners) ? owners : []) {
    const description = cleanText(owner?.description);
    if (!description || seen.has(description)) continue;
    seen.add(description);
    descriptions.push(description);
  }
  return descriptions;
}

export function requestTypeTitle(owners) {
  const descriptions = requestTypeDescriptions(owners);
  if (descriptions.length === 1) return descriptions[0];
  if (descriptions.length > 1) {
    const names = (owners || []).map(owner => owner.name).filter(Boolean).join(', ');
    return `Described differently by ${names}. Hover a name in Used by.`;
  }
  return 'No installed extension declares this request type.';
}

export default {
  name: 'LlmRoutingTable',
  emits: ['changed'],
  setup(props, { emit }) {
    const state = reactive({
      loading: true,
      loadError: '',
      rows: [],
      providers: [],
      defaultProvider: '',
      applied: {}
    });

    const providerMap = computed(() => new Map(state.providers.map(provider => [provider.id, provider])));
    const activeProvider = computed(() => (
      providerMap.value.get(state.defaultProvider) || state.providers[0] || null
    ));

    function titleFor(owners) {
      return requestTypeTitle(owners);
    }

    function ownerTitle(owner) {
      return cleanText(owner?.description);
    }

    function modelSourceKey(row) {
      const provider = row.route ? providerMap.value.get(row.route.provider) : null;
      if (!provider) return `llm-route:${row.id}:none`;
      return providerModelSourceKey({
        id: provider.id,
        type: provider.type,
        baseUrl: provider.baseUrl,
        options: provider.options,
        hasKey: provider.hasApiKey
      });
    }

    function defaultModelFor(row) {
      const provider = row.route ? providerMap.value.get(row.route.provider) : null;
      return provider?.defaultModel || '';
    }

    async function loadModels(row) {
      if (!row.route?.provider) return [];
      const data = await httpApi.providerModels(row.route.provider, {});
      const models = Array.isArray(data?.models) ? data.models : [];
      return models.map(model => ({ value: model.id, label: model.name || model.id }));
    }

    async function load() {
      const firstLoad = state.rows.length === 0;
      state.loading = firstLoad;
      state.loadError = '';
      try {
        const [catalog, providers] = await Promise.all([httpApi.llmRequestTypes(), httpApi.providers()]);
        if (!firstLoad && hasChanges()) return;
        state.rows = Array.isArray(catalog?.requestTypes) ? catalog.requestTypes : [];
        state.applied = Object.fromEntries(state.rows.map(row => [row.id, row.route ? { ...row.route } : null]));
        state.providers = Array.isArray(providers?.providers) ? providers.providers : [];
        state.defaultProvider = providers?.defaultProvider || '';
      } catch (error) {
        if (firstLoad) state.loadError = error.message;
      } finally {
        state.loading = false;
      }
    }

    function routeValue(route) {
      if (!route) return null;
      return { provider: route.provider, model: String(route.model ?? '').trim() };
    }

    function sameRoute(left, right) {
      const a = routeValue(left);
      const b = routeValue(right);
      if (!a || !b) return a === b;
      return a.provider === b.provider && a.model === b.model;
    }

    function hasChanges() {
      return state.rows.some(row => !sameRoute(row.route, state.applied[row.id]));
    }

    function connectionChanged(row) {
      return (row.route?.provider || '') !== (state.applied[row.id]?.provider || '');
    }

    function modelChanged(row) {
      if (!row.route) return false;
      const applied = state.applied[row.id];
      return String(row.route.model ?? '').trim() !== String(applied?.model ?? '').trim();
    }

    function rowChanged(row) {
      return !sameRoute(row.route, state.applied[row.id]);
    }

    async function apply() {
      let changed = false;
      try {
        for (const row of state.rows) {
          if (sameRoute(row.route, state.applied[row.id])) continue;
          const route = routeValue(row.route);
          if (route) await httpApi.saveLlmRequestRoute(row.id, route);
          else await httpApi.deleteLlmRequestRoute(row.id);
          row.route = route ? { ...route } : null;
          state.applied[row.id] = route ? { ...route } : null;
          changed = true;
        }
      } finally {
        if (changed) emit('changed');
      }
    }

    function revert() {
      for (const row of state.rows) {
        const applied = state.applied[row.id];
        row.route = applied ? { ...applied } : null;
      }
    }

    const editor = registerSettingsDraft({
      id: 'llm-routing',
      hasChanges,
      apply,
      revert
    });

    onBeforeUnmount(() => editor.dispose());

    function setProvider(row, provider) {
      if (provider === (row.route?.provider || '')) return;
      row.route = provider ? { provider, model: '' } : null;
    }

    function updateModel(row, value) {
      if (!row.route) return;
      row.route = { ...row.route, model: String(value ?? '') };
    }

    function commitModel(row, value) {
      if (!row.route) return;
      row.route = { provider: row.route.provider, model: String(value ?? '').trim() };
    }

    let activatedOnce = false;
    onMounted(load);
    onActivated(() => {
      if (!activatedOnce) {
        activatedOnce = true;
        return;
      }
      if (!hasChanges()) load();
    });

    return {
      state,
      activeProvider,
      titleFor,
      ownerTitle,
      modelSourceKey,
      defaultModelFor,
      loadModels,
      setProvider,
      updateModel,
      commitModel,
      connectionChanged,
      modelChanged,
      rowChanged
    };
  },
  template: `
    <div class="ui-card llm-routing">
      <p v-if="state.loading" class="muted">Loading request types...</p>
      <p v-else-if="state.loadError" class="error">{{ state.loadError }}</p>
      <empty-state v-else-if="!state.rows.length" icon="icon-switch">No LLM request types are registered.</empty-state>
      <template v-else>
        <table class="llm-routing-table">
          <thead>
            <tr>
              <th>Request type</th>
              <th>Used by</th>
              <th>Connection</th>
              <th>Model</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="row in state.rows" :key="row.id" :class="{ 'is-changed': rowChanged(row) }">
              <td class="llm-routing-name" :title="titleFor(row.owners)">{{ row.id }}</td>
              <td class="llm-routing-owners">
                <span
                  v-for="owner in row.owners"
                  :key="owner.id || 'core'"
                  class="llm-routing-owner"
                  :class="{ 'is-disabled': !owner.enabled }"
                  :title="ownerTitle(owner)"
                >{{ owner.name }}</span>
              </td>
              <td class="llm-routing-connection" :class="{ 'changed-field': connectionChanged(row) }">
                <select
                  :value="row.route ? row.route.provider : ''"
                  :disabled="state.providers.length === 0"
                  :aria-label="'Connection for ' + row.id"
                  @change="setProvider(row, $event.target.value)"
                >
                  <option value="">Use active</option>
                  <option v-for="provider in state.providers" :key="provider.id" :value="provider.id">{{ provider.id }}</option>
                </select>
              </td>
              <td class="llm-routing-model" :class="{ 'changed-field': modelChanged(row) }">
                <editable-picker
                  v-if="row.route"
                  :model-value="row.route.model"
                  :load-options="() => loadModels(row)"
                  :source-key="modelSourceKey(row)"
                  :placeholder="defaultModelFor(row) ? 'Connection default: ' + defaultModelFor(row) : 'Connection default'"
                  input-label="Model"
                  @update:model-value="updateModel(row, $event)"
                  @commit="commitModel(row, $event)"
                ></editable-picker>
                <span v-else class="muted llm-routing-model-note">{{ activeProvider?.defaultModel || 'Connection default' }}</span>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>
  `
};
