import {
  registerSettingsSearchItem,
  settingsCardSearchText,
  settingsSearchMatches,
  settingsSearchState,
  settingsSearchTokens,
  unregisterSettingsSearchItem,
  updateSettingsSearchItem
} from '../settings-search.js';

export const settingsSearchCard = {
  props: {
    keywords: { type: String, default: '' }
  },
  data() {
    return {
      settingsSearchEntry: null
    };
  },
  computed: {
    settingsSearchHighlight() {
      const tokens = settingsSearchTokens(settingsSearchState.query);
      return tokens.length > 0 && settingsSearchMatches(this.settingsSearchEntry?.text || '', tokens);
    }
  },
  mounted() {
    this.settingsSearchEntry = registerSettingsSearchItem(this.settingsSearchCategory());
    this.refreshSettingsSearchText();
  },
  updated() {
    this.refreshSettingsSearchText();
  },
  beforeUnmount() {
    unregisterSettingsSearchItem(this.settingsSearchEntry);
    this.settingsSearchEntry = null;
  },
  methods: {
    settingsSearchCategory() {
      return this.$el?.closest?.('[data-settings-category]')?.dataset.settingsCategory || '';
    },
    refreshSettingsSearchText() {
      if (!this.settingsSearchEntry) return;
      const extra = [this.keywords, this.explanationText].filter(Boolean).join(' ');
      updateSettingsSearchItem(this.settingsSearchEntry, settingsCardSearchText(this.$el, extra));
    }
  }
};
