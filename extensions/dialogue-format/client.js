import { FORMATS, convertText } from './format.js';
import { convertExampleText } from './examples.js';

const SCOPES = [
  { id: 'greeting', label: 'Greeting' },
  { id: 'allGreetings', label: 'All greetings' },
  { id: 'examples', label: 'Example messages' },
  { id: 'everything', label: 'Everything' }
];

export function createComponent() {
  return {
    name: 'DialogueFormatPanel',
    props: {
      form: { type: Object, required: true },
      original: { type: Object, default: null },
      greetingIndex: { type: Number, default: 0 }
    },
    data() {
      return {
        formats: FORMATS,
        scopes: SCOPES,
        scope: 'everything',
        menuOpen: false,
        error: ''
      };
    },
    computed: {
      scopeLabel() {
        return this.scopes.find(item => item.id === this.scope)?.label || 'Everything';
      }
    },
    mounted() {
      document.addEventListener('click', this.closeScopeMenu);
    },
    unmounted() {
      document.removeEventListener('click', this.closeScopeMenu);
    },
    methods: {
      toggleScopeMenu() {
        this.menuOpen = !this.menuOpen;
      },
      closeScopeMenu() {
        this.menuOpen = false;
      },
      chooseScope(scope) {
        this.scope = scope;
        this.menuOpen = false;
      },
      convert(targetFormat) {
        this.error = '';
        try {
          const options = {
            sourceFormat: 'auto',
            sourceThoughts: 'auto',
            targetFormat,
            targetThoughts: 'keep'
          };
          if (this.scope === 'greeting') this.convertGreeting(this.greetingIndex, options);
          else if (this.scope === 'allGreetings') this.convertAllGreetings(options);
          else if (this.scope === 'examples') this.convertExamplesField(options);
          else {
            this.convertAllGreetings(options);
            this.convertExamplesField(options);
          }
        } catch (error) {
          this.error = error.message || 'Conversion failed.';
        }
      },
      convertGreeting(index, options) {
        if (!Number.isInteger(index) || index < 0) return;
        if (index === 0) {
          const current = String(this.form.first_mes ?? '');
          const next = convertText(current, options).text;
          if (next !== current) this.form.first_mes = next;
          return;
        }
        if (!Array.isArray(this.form.alternate_greetings)) return;
        const offset = index - 1;
        if (offset >= this.form.alternate_greetings.length) return;
        const alternates = this.form.alternate_greetings.map(item => String(item ?? ''));
        const next = convertText(alternates[offset], options).text;
        if (next === alternates[offset]) return;
        alternates[offset] = next;
        this.form.alternate_greetings = alternates;
      },
      convertAllGreetings(options) {
        const first = String(this.form.first_mes ?? '');
        const nextFirst = convertText(first, options).text;
        if (nextFirst !== first) this.form.first_mes = nextFirst;
        if (!Array.isArray(this.form.alternate_greetings)) return;
        const alternates = this.form.alternate_greetings.map(item => String(item ?? ''));
        const nextAlternates = alternates.map(item => convertText(item, options).text);
        if (nextAlternates.some((item, index) => item !== alternates[index])) {
          this.form.alternate_greetings = nextAlternates;
        }
      },
      convertExamplesField(options) {
        const current = String(this.form.mes_example ?? '');
        if (!current) return;
        const next = convertExampleText(current, {
          ...options,
          names: [this.form.name],
          convertUnprefixed: false
        });
        if (next !== current) this.form.mes_example = next;
      }
    },
    template: `
      <section class="dialogue-format-panel">
        <span class="dialogue-format-label">Convert</span>
        <div class="dialogue-format-scope" @keydown.esc="closeScopeMenu">
          <button
            type="button"
            class="btn btn-secondary btn-sm dialogue-format-scope-toggle"
            :aria-expanded="menuOpen"
            aria-haspopup="menu"
            @click.stop="toggleScopeMenu"
          >{{ scopeLabel }}</button>
          <div v-if="menuOpen" class="dialogue-format-scope-menu" role="menu">
            <button
              v-for="item in scopes"
              :key="item.id"
              type="button"
              role="menuitem"
              :class="{ active: scope === item.id }"
              @click.stop="chooseScope(item.id)"
            >{{ item.label }}</button>
          </div>
        </div>
        <span class="dialogue-format-label">to:</span>
        <div class="dialogue-format-buttons">
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            title="Plain action, quoted speech. Example: She smiled, &quot;Hi.&quot;"
            @click="convert(formats.plain)"
          >Novel</button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            title="Italic action in asterisks, quoted speech. Example: *She smiled,* &quot;Hi.&quot;"
            @click="convert(formats.italicAction)"
          >Asterisk</button>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            title="Plain action, italic speech. Example: She smiled, *Hi.*"
            @click="convert(formats.italicSpeech)"
          >Inverted</button>
        </div>
        <span class="dialogue-format-error" aria-live="polite">{{ error }}</span>
      </section>
    `
  };
}

export function setup(api) {
  return api.ui.registerAnchor({
    id: 'dialogue-format.panel',
    anchor: 'character.greetings',
    component: createComponent(),
    order: 10
  });
}
