import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onMounted } from 'vue';
import { createBrowserEnvironment } from '../../../tests/support/browser-environment.js';
import { createAppHarness } from '../../../tests/support/app-harness.js';
import { setupExtensions } from '../../../tests/support/extension-harness.js';
import { buildAtlasTemplate, extractAppTemplate, renderAtlasTemplate, transformAtlasTemplate } from '../ui-atlas.js';
import { inspectAtlas, parseAtlasDocument, searchAtlasPage } from '../atlas.js';
import { registerAnchor } from '../../../public/extension-core/registry.js';
import { bindApp } from '../../../public/extension-core/services.js';
import ExtensionAnchor from '../../../public/components/extension-anchor.js';

function atlasRoot(data, options = {}) {
  return {
    $data: data,
    $options: {
      computed: options.computed || {},
      methods: options.methods || {}
    },
    $: {
      appContext: {
        components: options.components || {},
        directives: options.directives || {}
      }
    },
    tabCatalog: []
  };
}

function fakeElement(tagName, options = {}) {
  const element = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id: options.id || '',
    attributes: [],
    parentElement: null,
    childNodes: [],
    getAttribute(name) {
      return options.attributes?.[name] ?? null;
    },
    closest() {
      return null;
    },
    get textContent() {
      return this.childNodes.map(child => (child.nodeType === 3 ? child.nodeValue : child.textContent)).join('');
    },
    get outerHTML() {
      return options.outerHTML || `<${tagName.toLowerCase()}>${this.textContent}</${tagName.toLowerCase()}>`;
    },
    appendChild(child) {
      child.parentElement = this;
      this.childNodes.push(child);
      return child;
    }
  };
  const classes = options.classes || [];
  element.classList = {
    [Symbol.iterator]: () => classes[Symbol.iterator](),
    contains: name => classes.includes(name)
  };
  if (options.text !== undefined) element.childNodes.push({ nodeType: 3, nodeValue: options.text });
  for (const child of options.children || []) element.appendChild(child);
  return element;
}

function fakeDocument(elements, rootElement) {
  return {
    body: rootElement,
    documentElement: rootElement,
    querySelectorAll(selector) {
      if (selector === '*') return elements;
      if (selector.startsWith('#')) {
        const id = selector.slice(1).replace(/\\(.)/g, '$1');
        return elements.filter(element => element.id === id);
      }
      return [];
    }
  };
}

test('searches text and accessible attributes with paging', () => {
  const root = fakeElement('div', { id: 'root' });
  const deleteButton = fakeElement('button', {
    id: 'delete-chat',
    attributes: { 'aria-label': 'Delete chat', title: 'Delete chat' }
  });
  const searchInput = fakeElement('input', {
    id: 'search-settings',
    attributes: { placeholder: 'Search settings' }
  });
  const toolOne = fakeElement('span', { id: 'tool-one', attributes: { title: 'Tool one' } });
  const toolTwo = fakeElement('span', { id: 'tool-two', attributes: { title: 'Tool two' } });
  const greeting = fakeElement('span', { id: 'greeting', text: 'Hello world' });
  for (const element of [deleteButton, searchInput, toolOne, toolTwo, greeting]) root.appendChild(element);
  const doc = fakeDocument([root, deleteButton, searchInput, toolOne, toolTwo, greeting], root);

  const deletePage = searchAtlasPage('Delete chat', { document: doc });
  assert.equal(deletePage.total, 1);
  assert.equal(deletePage.results[0].selector, '#delete-chat');
  assert.equal(deletePage.results[0].text, 'Delete chat');

  const searchPage = searchAtlasPage('Search settings', { document: doc });
  assert.equal(searchPage.total, 1);
  assert.equal(searchPage.results[0].selector, '#search-settings');

  const greetingPage = searchAtlasPage('Hello', { document: doc });
  assert.equal(greetingPage.total, 1);
  assert.equal(greetingPage.results[0].selector, '#greeting');

  const toolPage = searchAtlasPage('Tool', { document: doc, offset: 1, limit: 1 });
  assert.equal(toolPage.total, 2);
  assert.equal(toolPage.results.length, 1);
  assert.equal(toolPage.results[0].selector, '#tool-two');
});

test('inspectAtlas bounds surrounding text for large elements', () => {
  const bigText = 'x'.repeat(2000);
  const parent = fakeElement('div', { id: 'parent' });
  const child = fakeElement('span', {
    id: 'big',
    text: bigText,
    outerHTML: `<span id="big">${bigText}</span>`
  });
  parent.appendChild(child);
  const doc = fakeDocument([parent, child], parent);
  const output = inspectAtlas('#big', { document: doc, maxChars: 200, contextChars: 20 });
  assert.ok(output.length < 600);
  assert.match(output, /truncated at 200 characters/);
  assert.match(output, /\[x{80}\.\.\.\]/);
});

test('extracts the app root template from the assembled page source', () => {
  const source = `<!doctype html><html><body><div id="app" v-cloak>
    <main v-if="ready"><div class="panel"></div></main>
  </div>
  <script type="module" src="/app.js"></script></body></html>`;
  const template = extractAppTemplate(source);
  assert.match(template, /^<div id="app" v-cloak>/);
  assert.match(template, /<\/div>$/);
  assert.match(template, /<main v-if="ready">/);
  assert.doesNotMatch(template, /<script/);
});

test('transforms the atlas template by widening visibility branches only', () => {
  const source = `<div id="app" v-cloak>
    <section v-show="activeTab === 'chat'" class="tab-panel">
      <div v-if="settingsPanelRendered('chat')" v-show="settingsPanelShown('chat')" data-settings-category="chat">Chat settings</div>
      <template v-if="providerContextOpen"><span>Context transformation</span></template>
      <template v-if="providerParametersOpen"><span>Request parameters</span></template>
      <div v-if="selectedCharacter">Selected</div>
      <div v-else>Empty</div>
      <div v-if="characterModalOpen">New character</div>
    </section>
  </div>`;
  const template = buildAtlasTemplate(source);
  assert.doesNotMatch(template, /v-show=/);
  assert.doesNotMatch(template, /v-cloak/);
  assert.doesNotMatch(template, /settingsPanelRendered/);
  assert.doesNotMatch(template, /v-if="providerContextOpen"/);
  assert.doesNotMatch(template, /v-if="providerParametersOpen"/);
  assert.doesNotMatch(template, /v-if="characterModalOpen"/);
  assert.match(template, /<div data-settings-category="chat">Chat settings<\/div>/);
  assert.match(template, /<div v-if="selectedCharacter">Selected<\/div>/);
  assert.match(template, /<div v-else>Empty<\/div>/);
  assert.match(template, /<template v-if="true"><span>Context transformation<\/span><\/template>/);
  assert.match(template, /<template v-if="true"><span>Request parameters<\/span><\/template>/);
});

test('annotates atlas tab panels and sidebars with tab classes', () => {
  const source = `<div id="app">
    <section v-show="activeTab === 'connections'" class="tab-panel settings-tab">Connections</section>
    <section v-for="tab in visibleExtensionTabs" :key="tab.id" v-show="activeTab === tab.id" class="tab-panel extension-tab">Extension</section>
    <aside v-show="chatPanelOpen && sidebarTab === 'chats'" class="chat-sidebar">Chats</aside>
    <aside v-for="tab in visibleExtensionRightSidebarTabs" :key="tab.id" v-show="rightExtensionPanelId === tab.id" class="character-sidebar extension-right-sidebar">Right</aside>
  </div>`;
  const template = buildAtlasTemplate(source, { tabClasses: { connections: 'tab-conn', chats: 'tab-chats' } });
  assert.match(template, /<section class="tab-panel settings-tab tab-conn">Connections<\/section>/);
  assert.match(template, /<section v-for="tab in visibleExtensionTabs" :key="tab.id" class="tab-panel extension-tab" :class="topbarTabClass\(tab\)">Extension<\/section>/);
  assert.match(template, /<aside class="chat-sidebar tab-chats">Chats<\/aside>/);
  assert.match(template, /<aside v-for="tab in visibleExtensionRightSidebarTabs" :key="tab.id" class="character-sidebar extension-right-sidebar" :class="topbarTabClass\(tab\)">Right<\/aside>/);
  const alreadyAnnotated = buildAtlasTemplate(`<div id="app"><section v-show="activeTab === 'connections'" class="tab-panel settings-tab tab-conn">Connections</section></div>`, { tabClasses: { connections: 'tab-conn' } });
  assert.match(alreadyAnnotated, /class="tab-panel settings-tab tab-conn"/);
  assert.doesNotMatch(alreadyAnnotated, /tab-conn tab-conn/);
  const dynamicAnnotated = buildAtlasTemplate(`<div id="app"><section v-for="tab in visibleExtensionTabs" v-show="activeTab === tab.id" class="tab-panel extension-tab" :class="topbarTabClass(tab)">Extension</section></div>`);
  assert.match(dynamicAnnotated, /:class="topbarTabClass\(tab\)">Extension/);
  assert.doesNotMatch(dynamicAnnotated, /:class="topbarTabClass\(tab\)" :class=/);
});

test('transformAtlasTemplate leaves unrelated conditionals alone', () => {
  const template = transformAtlasTemplate('<div v-if="isAdmin" v-show="open">Admin</div>');
  assert.equal(template, '<div v-if="isAdmin">Admin</div>');
});

test('static atlas render skips lifecycle hooks and renders dynamic components', async () => {
  const calls = [];
  const Child = {
    data() {
      return { label: 'child' };
    },
    created() {
      calls.push('created');
    },
    mounted() {
      calls.push('mounted');
    },
    beforeUnmount() {
      calls.push('beforeUnmount');
    },
    watch: {
      label: {
        immediate: true,
        handler() {
          calls.push('watch');
        }
      }
    },
    template: '<p class="child">{{ label }}</p>'
  };
  const SetupChild = {
    setup() {
      onMounted(() => calls.push('setup-mounted'));
      return { label: 'setup' };
    },
    template: '<span class="setup-child">{{ label }}</span>'
  };
  const DynamicChild = {
    data() {
      return { label: 'dynamic' };
    },
    template: '<em class="dynamic-child">{{ label }}</em>'
  };
  const root = atlasRoot(
    { show: true, tab: { component: DynamicChild } },
    { components: { Child, SetupChild } }
  );
  const html = await renderAtlasTemplate(
    root,
    '<div id="app"><Child v-if="show"></Child><SetupChild></SetupChild><component :is="tab.component"></component></div>'
  );
  assert.match(html, /<p class="child">child<\/p>/);
  assert.match(html, /<span class="setup-child">setup<\/span>/);
  assert.match(html, /<em class="dynamic-child">dynamic<\/em>/);
  assert.deepEqual(calls, []);
});

test('static atlas render wraps extension anchor components', async () => {
  const calls = [];
  const AnchorChild = {
    data() {
      return { label: 'anchor' };
    },
    created() {
      calls.push('created');
    },
    template: '<button class="anchor-probe">{{ label }}</button>'
  };
  const dispose = registerAnchor({
    id: 'atlas.anchor-probe',
    anchor: 'atlas.test',
    component: AnchorChild
  });
  try {
    const root = atlasRoot({}, { components: { 'extension-anchor': ExtensionAnchor } });
    const html = await renderAtlasTemplate(root, '<div id="app"><extension-anchor name="atlas.test"></extension-anchor></div>');
    assert.match(html, /<button class="anchor-probe">anchor<\/button>/);
    assert.deepEqual(calls, []);
  } finally {
    dispose();
  }
});

test('static atlas render masks sensitive values and restores select selection', async () => {
  const root = atlasRoot({
    name: 'Alice',
    secret: 'hunter2',
    choice: 'b',
    note: 'Line one'
  });
  const html = await renderAtlasTemplate(
    root,
    '<div id="app"><input aria-label="Name" v-model="name"><input type="password" aria-label="Password" v-model="secret"><select v-model="choice"><option value="a">A</option><option value="b">B</option></select><textarea v-model="note"></textarea></div>'
  );
  assert.match(html, /value="Alice"/);
  assert.doesNotMatch(html, /hunter2/);
  assert.match(html, /<option value="b" selected>B<\/option>/);
  assert.match(html, /<textarea>Line one<\/textarea>/);
});

test('static atlas render masks only explicit sensitive markers and hidden input types', async () => {
  const root = atlasRoot({
    headers: 'Authorization: Bearer secret',
    tokenBudget: '1024',
    hiddenSecret: 'hidden-value',
    marked: 'marked-value',
    name: 'Alice'
  });
  const html = await renderAtlasTemplate(
    root,
    '<div id="app"><textarea data-sensitive v-model="headers"></textarea><input aria-label="Token budget" v-model="tokenBudget"><input type="hidden" v-model="hiddenSecret"><input data-sensitive v-model="marked"><input aria-label="Name" v-model="name"></div>'
  );
  assert.doesNotMatch(html, /Bearer secret/);
  assert.doesNotMatch(html, /hidden-value/);
  assert.doesNotMatch(html, /marked-value/);
  assert.match(html, /value="1024"/);
  assert.match(html, /value="Alice"/);
});

test('atlas chat message list ignores the mounted message setting and keeps the latest 120 messages', async () => {
  const messages = Array.from({ length: 125 }, (item, index) => ({ text: `m${index}` }));
  const root = atlasRoot({ messages }, {
    components: {
      'chat-message-list': {},
      'chat-message': { props: ['message'], template: '<span class="message-probe">{{ message.text }}</span>' }
    }
  });
  const previousDocument = globalThis.document;
  let entityHost = null;
  globalThis.document = {
    createElement() {
      entityHost = {
        innerHTML: '',
        textContent: '',
        children: [{
          getAttribute() {
            const match = entityHost.innerHTML.match(/foo="([\s\S]*)">$/);
            return match ? match[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>') : '';
          }
        }]
      };
      return entityHost;
    }
  };
  try {
    const html = await renderAtlasTemplate(
      root,
      '<div id="app"><chat-message-list :messages="messages" :min-mounted-messages="5"></chat-message-list></div>'
    );
    assert.equal((html.match(/class="message-probe"/g) || []).length, 120);
    assert.doesNotMatch(html, />m4</);
    assert.match(html, />m5</);
    assert.match(html, />m124</);
  } finally {
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test('static atlas render supplies markdown-html SSR props', async () => {
  const root = atlasRoot({ html: '<strong>Hello</strong>' }, {
    directives: { 'markdown-html': {} }
  });
  const html = await renderAtlasTemplate(
    root,
    '<div id="app"><div class="markdown" v-markdown-html="html"></div></div>'
  );
  assert.match(html, /<div class="markdown"><strong>Hello<\/strong><\/div>/);
});

test('builds atlas through the core builder bridge', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  harness.app.message = 'Tester';
  harness.env.route('GET', '/', () => '<!doctype html><html><body><div id="app" v-cloak><p class="probe">{{ message }}</p></div><script type="module" src="/app.js"></script></body></html>');
  const extensions = await setupExtensions(harness, [
    { id: 'ui-inspect' }
  ]);
  bindApp({
    $data: harness.app,
    $options: { computed: {}, methods: {} },
    $: { appContext: { components: {}, directives: {} } },
    tabCatalog: []
  });
  try {
    const handle = extensions.byId('ui-inspect');
    const html = await handle.api.ui.buildAtlasHtml();
    assert.match(html, /<p class="probe">Tester<\/p>/);
  } finally {
    const handle = extensions.byId('ui-inspect');
    await extensions.close();
    await assert.rejects(() => handle.api.ui.buildAtlasHtml(), /UI atlas builder is not available/);
    await harness.dispose();
  }
});

test('registers the ui inspection tools and atlas builder', async () => {
  const harness = createAppHarness({ environment: createBrowserEnvironment(), mount: false });
  const extensions = await setupExtensions(harness, [
    { id: 'ui-inspect' }
  ]);
  try {
    const handle = extensions.byId('ui-inspect');
    const tools = handle.api.tools.list();
    for (const name of ['ui_search', 'ui_inspect']) {
      const tool = tools.find(item => item.name === name);
      assert.ok(tool, `missing ${name}`);
      assert.equal(tool.hidden, true);
      assert.equal(tool.group?.id, 'ui');
      assert.notEqual(tool.enabledByDefault, true);
      assert.notEqual(tool.inline, true);
      assert.notEqual(tool.core, true);
      assert.equal(tool.parameters.type, 'object');
      assert.ok(Array.isArray(tool.parameters.required));
    }
    const searchTool = tools.find(item => item.name === 'ui_search');
    assert.equal('regex' in searchTool.parameters.properties, false);
    assert.equal(searchTool.parameters.properties.flags.default, 'i');
    assert.throws(() => parseAtlasDocument(''), /No UI atlas HTML provided/);
  } finally {
    await extensions.close();
    await harness.dispose();
  }
});
