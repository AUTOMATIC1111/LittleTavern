import { reasoningState, dismissCurrentReasoning, toggleReasoning } from '../extension-core/reasoning.js';
import { renderMarkdown } from '../extension-core/services.js';

export default {
  name: 'ReasoningPanel',
  computed: {
    visible() {
      return reasoningState.active && Boolean(reasoningState.text) && !reasoningState.dismissed;
    },
    open() {
      return reasoningState.open;
    },
    title() {
      return reasoningState.title;
    },
    html() {
      return renderMarkdown(reasoningState.text);
    }
  },
  methods: {
    toggle() {
      toggleReasoning();
    },
    dismiss() {
      dismissCurrentReasoning();
    }
  },
  template: `
    <div v-if="visible" class="extension-reasoning">
      <div class="extension-reasoning-head" :class="{ open }">
        <button type="button" class="message-action reasoning-toggle" :class="{ open }" :aria-expanded="open" title="Toggle reasoning" @click="toggle">
          <span class="icon icon-chevron" aria-hidden="true"></span>
          <span>{{ title }}</span>
        </button>
        <extension-anchor name="chat.composer.reasoning.actions"></extension-anchor>
        <button type="button" class="icon-button is-sm extension-reasoning-close" title="Close reasoning" aria-label="Close reasoning" @click="dismiss">
          <span class="icon icon-close" aria-hidden="true"></span>
        </button>
      </div>
      <div v-if="open" class="markdown-content reasoning-body extension-reasoning-body" v-html="html"></div>
    </div>
  `
};
