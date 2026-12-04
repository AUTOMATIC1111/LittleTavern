export default {
  name: 'ToolDefinition',
  props: {
    detail: { type: Object, default: null },
    definitionsOpen: { type: Boolean, default: false },
    jsonOpen: { type: Boolean, default: false }
  },
  template: `
    <article v-if="detail && definitionsOpen" class="ui-card tool-definition tool-detail-reveal">
      <header class="tool-definition-head">
        <span v-if="detail.view.type" class="badge badge-plain badge-upper">{{ detail.view.type }}</span>
      </header>
      <p v-if="detail.view.description" class="tool-definition-description">{{ detail.view.description }}</p>
      <div v-if="detail.view.parameters.length" class="tool-definition-params">
        <div v-for="param in detail.view.parameters" :key="param.key" class="tool-definition-param" :style="{ paddingLeft: (0.45 + param.depth * 0.9) + 'rem' }">
          <div class="tool-definition-param-head">
            <code class="tool-definition-param-name">{{ param.name }}</code>
            <span v-if="param.type" class="tool-definition-param-type">{{ param.type }}</span>
            <span v-if="param.required" class="tool-definition-param-required">required</span>
          </div>
          <p v-if="param.description" class="tool-definition-param-description">{{ param.description }}</p>
          <p v-if="param.values.length" class="tool-definition-param-meta">values: {{ param.values.join(', ') }}</p>
          <p v-if="param.fallback" class="tool-definition-param-meta">default: {{ param.fallback }}</p>
        </div>
      </div>
      <p v-else class="tool-definition-empty">No parameters.</p>
    </article>
    <pre v-if="detail && jsonOpen" class="tool-definitions-json">{{ detail.json }}</pre>
  `
};
