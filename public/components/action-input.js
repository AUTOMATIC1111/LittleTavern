export default {
  name: 'ActionInput',
  props: {
    modelValue: {
      type: String,
      default: ''
    },
    placeholder: {
      type: String,
      default: ''
    },
    disabled: {
      type: Boolean,
      default: false
    },
    maxHeight: {
      type: String,
      default: ''
    },
    ariaLabel: {
      type: String,
      default: ''
    }
  },
  emits: ['update:modelValue', 'enter'],
  data() {
    return {
      scrolling: false
    };
  },
  watch: {
    modelValue(value) {
      const text = String(value ?? '');
      if (this.readText() === text) return;
      this.writeText(text);
    }
  },
  mounted() {
    this.$refs.editor.textContent = String(this.modelValue ?? '');
    this.layout();
    if (typeof ResizeObserver === 'function') {
      this.observer = new ResizeObserver(() => this.layout());
      this.observer.observe(this.$refs.scroller);
      this.observer.observe(this.$refs.editor);
      this.observer.observe(this.$refs.actions);
    }
  },
  updated() {
    this.layout();
  },
  beforeUnmount() {
    this.observer?.disconnect();
    this.observer = null;
  },
  methods: {
    focus() {
      this.$refs.editor?.focus();
    },
    selectEnd() {
      const editor = this.$refs.editor;
      if (!editor) return;
      editor.focus();
      this.placeCaretAtEnd(editor);
      this.scrollToEnd();
    },
    scrollToEnd() {
      const scroller = this.$refs.scroller;
      if (scroller) scroller.scrollTop = scroller.scrollHeight;
    },
    readText() {
      const editor = this.$refs.editor;
      if (!editor || editor.childNodes.length === 0) return '';
      if (editor.childNodes.length === 1 && editor.firstChild.nodeName === 'BR') return '';
      return editor.innerText.replace(/\r\n?/g, '\n');
    },
    writeText(text) {
      const editor = this.$refs.editor;
      if (!editor) return;
      editor.textContent = text;
      if (document.activeElement === editor) {
        this.placeCaretAtEnd(editor);
        this.scrollToEnd();
      }
      this.updateScrolling();
    },
    placeCaretAtEnd(editor) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
    insertText(text) {
      const editor = this.$refs.editor;
      if (!editor) return;
      editor.focus();
      let inserted = false;
      if (typeof document.execCommand === 'function') {
        inserted = document.execCommand('insertText', false, text);
      }
      if (!inserted) {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return;
        const range = selection.getRangeAt(0);
        range.deleteContents();
        const node = document.createTextNode(text);
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
        selection.removeAllRanges();
        selection.addRange(range);
      }
      this.onInput();
    },
    layout() {
      this.measureActions();
      this.updateScrolling();
    },
    measureActions() {
      const actions = this.$refs.actions;
      const spacer = this.$refs.spacer;
      if (!actions || !spacer) return;
      spacer.style.width = `${actions.offsetWidth}px`;
      spacer.style.height = `${actions.offsetHeight}px`;
    },
    updateScrolling() {
      const scroller = this.$refs.scroller;
      if (!scroller) return;
      const scrolling = scroller.scrollHeight > scroller.clientHeight + 1;
      const scrollbar = scrolling ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0;
      this.$el.style.setProperty('--action-input-scrollbar', `${scrollbar}px`);
      if (scrolling !== this.scrolling) this.scrolling = scrolling;
    },
    onInput() {
      const editor = this.$refs.editor;
      if (!editor) return;
      const text = this.readText();
      if (!text && editor.childNodes.length) editor.innerHTML = '';
      this.$emit('update:modelValue', text);
      this.$nextTick(() => this.layout());
    },
    onKeydown(event) {
      if (this.disabled || event.key !== 'Enter') return;
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      this.$emit('enter', event);
    },
    onPaste(event) {
      if (this.disabled || !event.clipboardData) return;
      event.preventDefault();
      this.insertText(event.clipboardData.getData('text/plain'));
    },
    onDrop(event) {
      const data = event.dataTransfer;
      if (this.disabled || !data) return;
      if (Array.from(data.types || []).includes('Files')) return;
      const text = data.getData('text/plain');
      if (!text) return;
      event.preventDefault();
      this.insertText(text);
    }
  },
  template: `
    <div ref="container" class="action-input" :class="{ 'is-disabled': disabled }">
      <div ref="actions" class="action-input-actions">
        <slot></slot>
      </div>
      <div
        ref="scroller"
        class="action-input-scroll"
        :class="{ 'is-scrolling': scrolling }"
        :style="{ maxHeight }"
      >
        <div ref="spacer" class="action-input-spacer" aria-hidden="true"></div>
        <div
          ref="editor"
          class="action-input-editor"
          role="textbox"
          aria-multiline="true"
          spellcheck="true"
          :contenteditable="disabled ? 'false' : 'true'"
          :aria-disabled="disabled ? 'true' : 'false'"
          :aria-label="ariaLabel || null"
          :aria-placeholder="placeholder || null"
          :data-placeholder="placeholder"
          @input="onInput"
          @keydown="onKeydown"
          @paste="onPaste"
          @drop="onDrop"
        ></div>
      </div>
    </div>
  `
};
