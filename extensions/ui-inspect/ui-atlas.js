import { compile, createSSRApp, KeepAlive, Suspense, Teleport } from 'vue';
import { tabShortClass } from '@tavern/tab-label';
import { renderToString } from './vendor/vue-server-renderer.esm.js';

const SIDEBAR_TAB_IDS = {
  'chatPanelOpen && sidebarTab === \'chats\'': 'chats',
  'chatPanelOpen && sidebarTab === \'quick\'': 'quick',
  characterPanelOpen: 'characters',
  personaPanelOpen: 'personas',
  toastPanelOpen: 'toasts'
};

const SENSITIVE_AUTOCOMPLETE = new Set(['current-password', 'new-password', 'one-time-code']);

const FORCED_V_IF_EXPRESSIONS = [
  'panelMenuOpen',
  'characterModalOpen',
  'profilePasswordDialog',
  'providerContextOpen',
  'providerParametersOpen',
  'chatboxMenuOpen'
];

const LIFECYCLE_HOOKS = [
  'beforeCreate',
  'created',
  'beforeMount',
  'mounted',
  'beforeUpdate',
  'updated',
  'activated',
  'deactivated',
  'beforeUnmount',
  'unmounted',
  'errorCaptured',
  'renderTracked',
  'renderTriggered',
  'serverPrefetch'
];

const compiledTemplates = new Map();
const atlasComponents = new WeakMap();

const ATLAS_MESSAGE_LIMIT = 120;

const AtlasChatMessageList = {
  name: 'AtlasChatMessageList',
  props: {
    messages: { type: Array, default: () => [] },
    chatKey: { type: [String, Number], default: '' },
    layoutKey: { type: String, default: '' },
    minMountedMessages: { type: Number, default: ATLAS_MESSAGE_LIMIT },
    selectedMessageIndex: { type: Number, default: null },
    messageMenuIndex: { type: Number, default: null },
    draftOpen: { type: Boolean, default: false },
    follow: { type: Boolean, default: false }
  },
  computed: {
    startIndex() {
      return Math.max(0, this.messages.length - ATLAS_MESSAGE_LIMIT);
    },
    visibleMessages() {
      return this.messages.slice(this.startIndex);
    }
  },
  template: `
    <div class="message-list">
      <div class="message-list-spacer" style="height: 0px" aria-hidden="true"></div>
      <chat-message
        v-for="(message, offset) in visibleMessages"
        :key="chatKey + ':' + (startIndex + offset)"
        :message="message"
        :index="startIndex + offset"
        :selected="selectedMessageIndex === startIndex + offset"
        :menu-open="messageMenuIndex === startIndex + offset"
        :last="!draftOpen && startIndex + offset === messages.length - 1"
      ></chat-message>
      <div class="message-list-spacer" style="height: 0px" aria-hidden="true"></div>
    </div>
  `
};

const ATLAS_INLINE_TOOL_BODY_TEMPLATE = `
  <div class="markdown-content message-body inline-tool-body" v-html="flow.html"></div>
  <template v-for="slot in flow.slots" :key="slot.key">
    <component
      :is="slot.component"
      :part="slot.part"
      :part-index="slot.partIndex"
      :message="message"
      :index="index"
      :message-number="index"
      :preview="preview || undefined"
    ></component>
  </template>
`;

function atlasComponentFor(name, component) {
  if (name === 'chat-message-list') return atlasComponent(AtlasChatMessageList);
  if (name === 'inline-tool-body') {
    return atlasComponent({ ...component, template: ATLAS_INLINE_TOOL_BODY_TEMPLATE });
  }
  return atlasComponent(component);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function extractAppTemplate(source) {
  const text = String(source ?? '');
  const start = text.indexOf('<div id="app"');
  if (start === -1) throw new Error('Page source has no app root');
  const script = text.indexOf('<script', start);
  const end = text.lastIndexOf('</div>', script === -1 ? text.length : script);
  if (end === -1 || end < start) throw new Error('Page source has no closing app root');
  return text.slice(start, end + '</div>'.length);
}

function addClassToTag(tag, className) {
  if (!className) return tag;
  if (/\bclass="/.test(tag)) {
    return tag.replace(/\bclass="([^"]*)"/, (match, classes) => (
      classes.split(/\s+/).includes(className) ? match : `class="${classes} ${className}"`
    ));
  }
  return tag.replace(/\s*(\/?>)$/, ` class="${className}"$1`);
}

function annotateTabContainers(template, tabClasses) {
  return template.replace(/<(section|aside)\b[^>]*>/g, tag => {
    const active = tag.match(/\bv-show="activeTab === '([^']+)'"/);
    if (active) {
      const tabClass = tabClasses[active[1]];
      if (tabClass) return addClassToTag(tag, tabClass);
    }
    if (/\bv-show="activeTab === tab\.id"/.test(tag) && /\bv-for="tab in /.test(tag) && !/\s:class=/.test(tag)) {
      return tag.replace(/\s*(\/?>)$/, ` :class="topbarTabClass(tab)"$1`);
    }
    const sidebar = tag.match(/\bv-show="([^"]+)"/);
    if (sidebar) {
      const tabId = SIDEBAR_TAB_IDS[sidebar[1]];
      const tabClass = tabId ? tabClasses[tabId] : '';
      if (tabClass) return addClassToTag(tag, tabClass);
      if (/\bv-for="tab in visibleExtension(Sidebar|RightSidebar)Tabs"/.test(tag) && !/\s:class=/.test(tag)) {
        return tag.replace(/\s*(\/?>)$/, ` :class="topbarTabClass(tab)"$1`);
      }
    }
    return tag;
  });
}

export function transformAtlasTemplate(template, options = {}) {
  const tabClasses = options.tabClasses || {};
  let result = annotateTabContainers(String(template ?? ''), tabClasses);
  result = result.replace(/\s+v-show="[^"]*"/g, '');
  result = result.replace(/\s+v-if="settingsPanelRendered\('[^']*'\)"/g, '');
  for (const expression of FORCED_V_IF_EXPRESSIONS) {
    const pattern = new RegExp(`\\s+v-if="${escapeRegExp(expression)}"`, 'g');
    result = result.replace(/<template\b[^>]*>/g, tag => tag.replace(pattern, ' v-if="true"'));
    result = result.replace(pattern, '');
  }
  result = result.replace(/\s+v-cloak(?=[\s>])/, '');
  return result;
}

export function buildAtlasTemplate(source, options = {}) {
  return transformAtlasTemplate(extractAppTemplate(source), options);
}

function wrapTemplateExpressions(template) {
  let result = String(template ?? '');
  result = result.replace(/:is="([^"]*)"/g, (match, expression) => {
    if (expression.includes('atlasComponent(')) return match;
    return `:is="atlasComponent(${expression})"`;
  });
  result = result.replace(/<select\b[^>]*>/g, tag => {
    if (/\bv-atlas-select=/.test(tag)) return tag;
    const model = tag.match(/\bv-model(?:\.[a-z0-9]+)*="([^"]*)"/);
    if (!model) return tag;
    return tag.replace(/\s*(\/?>)$/, ` v-atlas-select="${model[1]}"$1`);
  });
  return result;
}

function compileAtlasTemplate(template) {
  const source = wrapTemplateExpressions(template);
  let render = compiledTemplates.get(source);
  if (!render) {
    render = compile(source);
    compiledTemplates.set(source, render);
  }
  return render;
}

function isBuiltinComponent(component) {
  return component === Teleport || component === KeepAlive || component === Suspense;
}

export function atlasComponent(component) {
  if (!component || typeof component !== 'object' || isBuiltinComponent(component)) return component;
  const cached = atlasComponents.get(component);
  if (cached) return cached;
  const clone = { ...component };
  atlasComponents.set(component, clone);
  for (const hook of LIFECYCLE_HOOKS) delete clone[hook];
  delete clone.watch;
  if (clone.components && typeof clone.components === 'object') {
    const components = {};
    for (const [name, child] of Object.entries(clone.components)) components[name] = atlasComponent(child);
    clone.components = components;
  }
  if (Array.isArray(clone.mixins)) clone.mixins = clone.mixins.map(atlasComponent);
  if (clone.extends) clone.extends = atlasComponent(clone.extends);
  if (typeof clone.template === 'string' && !clone.render && !clone.ssrRender) {
    clone.render = compileAtlasTemplate(clone.template);
  }
  return clone;
}

function isSensitiveField(element) {
  if (element.closest?.('[data-sensitive]')) return true;
  if (element.tagName === 'INPUT') {
    const type = String(element.type || element.getAttribute('type') || '').toLowerCase();
    if (type === 'password' || type === 'hidden') return true;
    const autocomplete = String(element.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    if (autocomplete.some(token => SENSITIVE_AUTOCOMPLETE.has(token))) return true;
  }
  return false;
}

function captureControlValues(container) {
  for (const element of Array.from(container.querySelectorAll('input, textarea, select'))) {
    const sensitive = isSensitiveField(element);
    if (element.tagName === 'INPUT') {
      const type = String(element.type || element.getAttribute('type') || '').toLowerCase();
      if (type === 'file' || type === 'hidden') {
        if (sensitive) element.removeAttribute('value');
        continue;
      }
      if (type === 'checkbox' || type === 'radio') {
        if (sensitive) element.removeAttribute('checked');
        else if (element.checked) element.setAttribute('checked', '');
        else element.removeAttribute('checked');
        continue;
      }
      if (sensitive) element.removeAttribute('value');
      else element.setAttribute('value', String(element.value ?? ''));
      continue;
    }
    if (element.tagName === 'TEXTAREA') {
      element.textContent = sensitive ? '' : String(element.value ?? '');
      continue;
    }
    if (element.tagName === 'SELECT') {
      if (sensitive) element.removeAttribute('value');
      for (const option of Array.from(element.options || [])) {
        if (!sensitive && option.selected) option.setAttribute('selected', '');
        else option.removeAttribute('selected');
      }
    }
  }
}

function attributeValue(tag, name) {
  const match = tag.match(new RegExp(`\\b${escapeRegExp(name)}="([^"]*)"`));
  return match ? match[1] : '';
}

function sensitiveTagAttributes(tag) {
  if (/(?:^|\s)data-sensitive(?:\s|=|\/?>)/i.test(tag)) return true;
  const type = attributeValue(tag, 'type').toLowerCase();
  if (type === 'password' || type === 'hidden') return true;
  const autocomplete = attributeValue(tag, 'autocomplete').toLowerCase().split(/\s+/);
  return autocomplete.some(token => SENSITIVE_AUTOCOMPLETE.has(token));
}

function maskSensitiveHtmlFallback(html) {
  return html
    .replace(/<input\b[^>]*>/gi, tag => {
      if (!sensitiveTagAttributes(tag)) return tag;
      return tag.replace(/\s(?:value|checked)(?:="[^"]*")?/gi, '');
    })
    .replace(/<textarea\b([^>]*)>[\s\S]*?<\/textarea>/gi, (match, attributes) => {
      if (!sensitiveTagAttributes(`<textarea${attributes}>`)) return match;
      return `<textarea${attributes}></textarea>`;
    });
}

function applySelectElement(select) {
  const value = select.getAttribute('value');
  if (value === null) return;
  const options = Array.from(select.querySelectorAll('option'));
  let matched = false;
  for (const option of options) {
    const selected = !matched && (option.getAttribute('value') ?? option.textContent.trim()) === value;
    if (selected) matched = true;
    if (selected) option.setAttribute('selected', '');
    else option.removeAttribute('selected');
  }
}

function applySelectFallback(html) {
  return html.replace(/<select\b([^>]*)>([\s\S]*?)<\/select>/gi, (match, attributes, body) => {
    const tag = `<select${attributes}>`;
    const value = attributeValue(tag, 'value');
    if (!value) return match;
    let matched = false;
    const options = body.replace(/<option\b[^>]*>/gi, optionTag => {
      const optionValue = attributeValue(optionTag, 'value');
      const selected = !matched && optionValue === value;
      if (selected) matched = true;
      const cleaned = optionTag.replace(/\sselected(?:="[^"]*")?/gi, '');
      return selected ? cleaned.replace(/\s*(\/?>)$/, ' selected$1') : cleaned;
    });
    return `<select${attributes}>${options}</select>`;
  });
}

function sanitizeAtlasHtml(html) {
  if (typeof DOMParser === 'function') {
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    for (const select of Array.from(parsed.querySelectorAll('select'))) applySelectElement(select);
    captureControlValues(parsed.body);
    return parsed.body.innerHTML;
  }
  return maskSensitiveHtmlFallback(applySelectFallback(html));
}

function atlasTabClasses(rootVm) {
  const classes = {};
  for (const tab of Array.from(rootVm?.tabCatalog || [])) {
    if (!tab?.id) continue;
    const className = tabShortClass(tab.label, tab.shortLabel);
    if (className) classes[tab.id] = className;
  }
  return classes;
}

export function createAtlasOptions(rootVm, template) {
  const options = rootVm?.$options || {};
  return {
    name: 'LittleTavernUiAtlas',
    data() {
      return rootVm.$data;
    },
    computed: options.computed || {},
    methods: options.methods || {},
    provide: options.provide,
    render: compileAtlasTemplate(template)
  };
}

export async function renderAtlasTemplate(rootVm, template) {
  const app = createSSRApp(createAtlasOptions(rootVm, template));
  app.config.errorHandler = (error, instance, info) => {
    console.error('UI atlas render error', info, error);
  };
  app.config.globalProperties.atlasComponent = atlasComponent;
  app.directive('atlas-select', {
    getSSRProps(binding) {
      return { value: binding.value === undefined || binding.value === null ? '' : String(binding.value) };
    }
  });
  const context = rootVm?.$?.appContext;
  if (context) {
    for (const [name, component] of Object.entries(context.components || {})) {
      app.component(name, atlasComponentFor(name, component));
    }
    for (const [name, directive] of Object.entries(context.directives || {})) {
      app.directive(name, name === 'markdown-html' ? {
        ...directive,
        getSSRProps(binding) {
          return { innerHTML: String(binding.value ?? '') };
        }
      } : directive);
    }
  }
  const html = await renderToString(app);
  return sanitizeAtlasHtml(html);
}

export async function buildUiAtlas(rootVm) {
  const response = await fetch('/', { cache: 'no-store' });
  if (!response.ok) throw new Error(`Could not load page source (${response.status})`);
  const template = buildAtlasTemplate(await response.text(), { tabClasses: atlasTabClasses(rootVm) });
  return renderAtlasTemplate(rootVm, template);
}
