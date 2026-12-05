import { FORMATS, convertText, fixNameMentions } from './format.js';
import { convertExampleText } from './examples.js';

const SCOPES = [
  { id: 'greeting', label: 'Greeting' },
  { id: 'allGreetings', label: 'All greetings' },
  { id: 'examples', label: 'Example messages' },
  { id: 'everything', label: 'Everything' }
];

const MAIN_TEXT_FIELDS = ['description', 'personality', 'scenario'];
const OVERRIDE_TEXT_FIELDS = ['system_prompt', 'post_history_instructions', 'author_note'];

export function createComponent() {
  return {
    name: 'DialogueFormatPanel',
    props: {
      form: { type: Object, required: true },
      original: { type: Object, default: null },
      greetingIndex: { type: Number, default: 0 },
      userName: { type: String, default: '' }
    },
    data() {
      return {
        formats: FORMATS,
        scopes: SCOPES,
        scope: 'everything',
        menuOpen: false,
        error: '',
        fixLabel: 'fix {{user}}/{{char}}'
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
          const convert = text => convertText(text, options).text;
          if (this.scope === 'greeting') this.applyGreeting(this.greetingIndex, convert);
          else if (this.scope === 'allGreetings') this.applyAllGreetings(convert);
          else if (this.scope === 'examples') this.convertExamplesField(options);
          else {
            this.applyAllGreetings(convert);
            this.convertExamplesField(options);
          }
        } catch (error) {
          this.error = error.message || 'Conversion failed.';
        }
      },
      fixNames() {
        this.error = '';
        try {
          const options = {
            charName: this.form.name,
            userName: this.userName
          };
          const fix = text => fixNameMentions(text, options);
          if (this.scope === 'greeting') this.applyGreeting(this.greetingIndex, fix);
          else if (this.scope === 'allGreetings') this.applyAllGreetings(fix);
          else if (this.scope === 'examples') this.applyExamplesField(fix);
          else {
            this.applyAllGreetings(fix);
            this.applyExamplesField(fix);
            this.applyFields(MAIN_TEXT_FIELDS, fix);
            this.applyFields(OVERRIDE_TEXT_FIELDS, fix);
          }
        } catch (error) {
          this.error = error.message || 'Fixing names failed.';
        }
      },
      applyGreeting(index, transform) {
        if (!Number.isInteger(index) || index < 0) return;
        if (index === 0) {
          const current = String(this.form.first_mes ?? '');
          const next = transform(current);
          if (next !== current) this.form.first_mes = next;
          return;
        }
        if (!Array.isArray(this.form.alternate_greetings)) return;
        const offset = index - 1;
        if (offset >= this.form.alternate_greetings.length) return;
        const alternates = this.form.alternate_greetings.map(item => String(item ?? ''));
        const next = transform(alternates[offset]);
        if (next === alternates[offset]) return;
        alternates[offset] = next;
        this.form.alternate_greetings = alternates;
      },
      applyAllGreetings(transform) {
        const first = String(this.form.first_mes ?? '');
        const nextFirst = transform(first);
        if (nextFirst !== first) this.form.first_mes = nextFirst;
        if (!Array.isArray(this.form.alternate_greetings)) return;
        const alternates = this.form.alternate_greetings.map(item => String(item ?? ''));
        const nextAlternates = alternates.map(transform);
        if (nextAlternates.some((item, index) => item !== alternates[index])) {
          this.form.alternate_greetings = nextAlternates;
        }
      },
      convertExamplesField(options) {
        this.applyExamplesField(text => convertExampleText(text, {
          ...options,
          names: [this.form.name],
          convertUnprefixed: false
        }));
      },
      applyExamplesField(transform) {
        const current = String(this.form.mes_example ?? '');
        if (!current) return;
        const next = transform(current);
        if (next !== current) this.form.mes_example = next;
      },
      applyFields(fields, transform) {
        for (const field of fields) {
          const current = String(this.form[field] ?? '');
          const next = transform(current);
          if (next !== current) this.form[field] = next;
        }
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
          <span class="dialogue-format-divider" role="separator" aria-orientation="vertical"></span>
          <button
            type="button"
            class="btn btn-secondary btn-sm"
            title="Replace literal character and user names with macros in greetings, examples, main fields, and overrides."
            @click="fixNames"
          >{{ fixLabel }}</button>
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
