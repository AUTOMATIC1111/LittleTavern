import { h } from 'vue';
import { anchorItems } from '../extension-core/registry.js';

function matches(item, context) {
  if (!item.when) return true;
  try {
    return Boolean(item.when(context));
  } catch (error) {
    console.error(`Extension anchor check failed for ${item.id}`, error);
    return false;
  }
}

export default {
  name: 'ExtensionAnchor',
  inheritAttrs: false,
  props: {
    name: { type: String, required: true }
  },
  render() {
    const context = { ...this.$attrs, anchor: this.name };
    return anchorItems
      .filter(item => item.anchor === this.name)
      .filter(item => matches(item, context))
      .sort((a, b) => (a.order || 0) - (b.order || 0))
      .map(item => {
        const component = this.atlasComponent ? this.atlasComponent(item.component) : item.component;
        return h(component, { ...this.$attrs, key: item.id });
      });
  }
};
