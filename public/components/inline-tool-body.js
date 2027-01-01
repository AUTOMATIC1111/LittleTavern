import { markRaw } from 'vue';
import { applyMarkdownHtml } from '../markdown-dom.js';
import { visibleInlineToolText } from '../inline-tools.js';
import { inlineSlotMarkup, inlineSlotToken, replaceInlinePlaceholders } from '../inline-markup.js';

let bodySequence = 0;

function slotNonce() {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const values = new Uint32Array(2);
    crypto.getRandomValues(values);
    return `${values[0].toString(36)}${values[1].toString(36)}`;
  }
  return Math.random().toString(36).slice(2);
}

function stripLeadingBlankLines(text) {
  return String(text ?? '').replace(/^(?:[ \t]*\r?\n)+/, '');
}

export default {
  name: 'InlineToolBody',
  props: {
    items: { type: Array, required: true },
    message: { type: Object, default: null },
    index: { type: Number, default: 0 },
    preview: { type: Boolean, default: false },
    streaming: { type: Boolean, default: false },
    substitute: { type: Boolean, default: true },
    resolveAssetImage: { type: Function, default: null }
  },
  data() {
    return {
      ready: false,
      bodyInstanceId: ++bodySequence,
      bodySlotNonce: slotNonce(),
      slotTargets: markRaw(new Map()),
      slotVersions: markRaw(new Map()),
      slotIds: markRaw(new Map())
    };
  },
  computed: {
    flow() {
      const app = this.$root;
      const items = Array.isArray(this.items) ? this.items : [];
      const slots = [];
      let source = '';
      items.forEach((item, itemIndex) => {
        const part = item?.part ?? item;
        const partIndex = Number.isInteger(item?.partIndex) ? item.partIndex : itemIndex;
        if (part?.type === 'text') {
          source += String(part.text ?? '');
          return;
        }
        const component = app.inlineDisplayComponent(part, this.message, this.index);
        if (!component) return;
        const slotIndex = slots.length;
        const token = inlineSlotToken(this.bodyInstanceId, slotIndex, this.bodySlotNonce);
        const key = `${part.callId || part.name || 'tool'}:${partIndex}`;
        const slotId = this.slotIdFor(key);
        slots.push({
          key,
          token,
          part,
          partIndex,
          component,
          slotId,
          selector: `[data-inline-tool-slot="${slotId}"]`
        });
        source += token;
      });
      const resolvedSource = this.substitute === false ? source : app.substituteNames(source, this.message);
      let visible = visibleInlineToolText(resolvedSource, app.inlineTools, { final: !this.streaming });
      if (!this.streaming) visible = stripLeadingBlankLines(visible);
      const resolveAssetImage = this.resolveAssetImage
        || (!this.streaming && this.message ? app.messageAssetImageResolver(this.message) : null);
      const rendered = app.renderMarkdown(visible, { resolveAssetImage });
      const html = replaceInlinePlaceholders(rendered, slots.map(slot => ({
        token: slot.token,
        markup: inlineSlotMarkup(slot.slotId),
        fallback: slot.part?.display || ''
      })));
      return { html, slots };
    }
  },
  watch: {
    flow: {
      flush: 'pre',
      handler() {
        this.renderBody();
      }
    }
  },
  mounted() {
    this.renderBody();
    this.ready = true;
  },
  beforeUnmount() {
    this.slotTargets.clear();
    this.slotVersions.clear();
    this.slotIds.clear();
  },
  methods: {
    slotIdFor(key) {
      let slotId = this.slotIds.get(key);
      if (!slotId) {
        slotId = `${this.bodyInstanceId}-${this.slotIds.size}`;
        this.slotIds.set(key, slotId);
      }
      return slotId;
    },
    renderBody() {
      const body = this.$refs.body;
      if (!body) return;
      const flow = this.flow;
      applyMarkdownHtml(body, flow.html);
      const nextTargets = new Map();
      for (const slot of flow.slots) {
        const target = body.querySelector(slot.selector);
        if (!target) continue;
        nextTargets.set(slot.key, target);
        const previous = this.slotTargets.get(slot.key);
        if (previous && previous !== target) {
          this.slotVersions.set(slot.key, (this.slotVersions.get(slot.key) || 0) + 1);
        }
      }
      this.slotTargets.clear();
      for (const [key, target] of nextTargets) this.slotTargets.set(key, target);
    },
    slotVisible(slot) {
      return this.slotTargets.has(slot.key);
    },
    slotTarget(slot) {
      return this.slotTargets.get(slot.key) || null;
    },
    slotRenderKey(slot) {
      return `${slot.key}:${this.slotVersions.get(slot.key) || 0}`;
    }
  },
  template: `
    <div ref="body" class="markdown-content message-body inline-tool-body"></div>
    <template v-if="ready">
      <template v-for="slot in flow.slots" :key="slot.key">
        <teleport v-if="slotVisible(slot)" :key="slotRenderKey(slot)" :to="slotTarget(slot)">
          <component
            :is="slot.component"
            :part="slot.part"
            :part-index="slot.partIndex"
            :message="message"
            :index="index"
            :message-number="index"
            :preview="preview || undefined"
          ></component>
        </teleport>
      </template>
    </template>
  `
};
