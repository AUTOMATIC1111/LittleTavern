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
      actionWidth: 0,
      actionHeight: 0,
      scrollbarWidth: 0
    };
  },
  watch: {
    modelValue(value) {
      const text = String(value ?? '');
      // Only write when the external value differs, so typing never moves the caret.
      if (this.readText() === text) return;
      this.writeText(text);
    }
  },
  mounted() {
    this.$refs.editor.textContent = String(this.modelValue ?? '');
    this.layout();
    if (typeof ResizeObserver === 'function') {
      this.actionObserver = new ResizeObserver(() => this.measureActions());
      this.actionObserver.observe(this.$refs.actions);
      this.scrollObserver = new ResizeObserver(() => this.updateScrolling());
      this.scrollObserver.observe(this.$refs.scroller);
      this.scrollObserver.observe(this.$refs.editor);
    }
  },
  beforeUnmount() {
    this.actionObserver?.disconnect();
    this.actionObserver = null;
    this.scrollObserver?.disconnect();
    this.scrollObserver = null;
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
      // innerText under white-space: pre-wrap turns Enter blocks and br into newlines and preserves spaces.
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
      // execCommand insertText keeps the native undo stack; the fallback only handles environments without it.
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
      this.updateScrolling();
      this.measureActions();
    },
    measureActions() {
      const actions = this.$refs.actions;
      const spacer = this.$refs.spacer;
      if (!actions || !spacer) return;
      const width = actions.offsetWidth;
      const height = actions.offsetHeight;
      // Avoid redundant size writes: changing the spacer can alter wrapping, which can toggle the scrollbar and shift the strip measurement.
      if (width === this.actionWidth && height === this.actionHeight) return;
      this.actionWidth = width;
      this.actionHeight = height;
      spacer.style.width = `${width}px`;
      spacer.style.height = `${height}px`;
    },
    updateScrolling() {
      const scroller = this.$refs.scroller;
      if (!scroller) return;
      // The stable gutter is reserved even without overflow, so offset the strip only while the scroller actually shows a scrollbar.
      const scrollbar = scroller.scrollHeight > scroller.clientHeight ? Math.max(0, scroller.offsetWidth - scroller.clientWidth) : 0;
      if (scrollbar !== this.scrollbarWidth) {
        this.scrollbarWidth = scrollbar;
        this.$el.style.setProperty('--action-input-scrollbar', `${scrollbar}px`);
      }
    },
    onInput() {
      const editor = this.$refs.editor;
      if (!editor) return;
      const text = this.readText();
      if (!text && editor.childNodes.length) editor.innerHTML = '';
      this.$emit('update:modelValue', text);
      this.updateScrolling();
    },
    onKeydown(event) {
      if (this.disabled || event.key !== 'Enter') return;
      if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.isComposing || event.keyCode === 229) return;
      // Enter is emitted, never handled: the parent decides fine-pointer send vs coarse-pointer native newline.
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
