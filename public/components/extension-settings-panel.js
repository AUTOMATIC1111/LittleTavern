import SettingsFields from './settings-fields.js';

export default {
  name: 'ExtensionSettingsPanel',
  components: {
    SettingsFields
  },
  props: {
    panel: { type: Object, required: true }
  },
  template: `
    <component v-if="panel.component" :is="panel.component"></component>
    <settings-fields v-else-if="panel.settings && panel.fields" :settings="panel.settings" :fields="panel.fields"></settings-fields>
  `
};
