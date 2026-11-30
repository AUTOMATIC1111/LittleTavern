import { reasoningState, dismissCurrentReasoning, toggleReasoning } from '../extension-core/reasoning.js';
import { renderMarkdown } from '../extension-core/services.js';

export default {
  name: 'ReasoningPanel',
  computed: {
    visible() {
      return reasoningState.active
        && (Boolean(reasoningState.text) || Boolean(reasoningState.output) || Boolean(reasoningState.error))
        && !reasoningState.dismissed;
    },
    open() {
      return reasoningState.open;
    },
    title() {
      return reasoningState.title;
    },
    status() {
      return reasoningState.status;
    },
    error() {
      return reasoningState.error;
    },
    html() {
      return renderMarkdown(reasoningState.text);
    },
    outputHtml() {
      return renderMarkdown(reasoningState.output);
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
        <span v-if="status" class="extension-reasoning-status" role="status">
          <span class="extension-reasoning-spinner" aria-hidden="true"></span>
          <span>{{ status }}</span>
        </span>
        <extension-anchor name="chat.composer.reasoning.actions"></extension-anchor>
        <button type="button" class="icon-button is-sm extension-reasoning-close" title="Close reasoning" aria-label="Close reasoning" @click="dismiss">
          <span class="icon icon-close" aria-hidden="true"></span>
        </button>
      </div>
      <div v-if="open" class="extension-reasoning-body">
        <div v-if="html" class="markdown-content reasoning-body" v-html="html"></div>
        <div v-if="outputHtml" class="markdown-content reasoning-output" v-html="outputHtml"></div>
        <p v-if="error" class="extension-reasoning-error" role="alert">{{ error }}</p>
      </div>
    </div>
  `
};
