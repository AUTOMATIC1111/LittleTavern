import { computed, onBeforeUnmount, onMounted, reactive } from 'vue';
import { api as httpApi, streamGenerate } from '../http.js';
import { begin, end } from '../extension-core/activity.js';
import { emit as emitExtensionEvent } from '../extension-core/events.js';
import { imagegenStatus, refreshImagegenStatus } from '../extension-core/imagegen-status.js';
import { collectGenerationOptions } from '../extension-core/registry.js';
import {
  attachMessageImage,
  buildMessageContext,
  getChat,
  getMessages,
  openTemporaryTab,
  renderMarkdown,
  showToast
} from '../extension-core/services.js';

const ROLES = new Set(['system', 'user', 'assistant']);
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.avif']);
const MIME_EXTENSIONS = new Map([
  ['image/jpeg', '.jpg'],
  ['image/png', '.png'],
  ['image/webp', '.webp'],
  ['image/gif', '.gif'],
  ['image/avif', '.avif']
]);
const BACKGROUND_ENDPOINT = '/api/extensions/backgrounds/images';

function cleanPrompt(value) {
  let text = String(value ?? '').trim();
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim();
  text = text.replace(/^(?:image\s+)?prompt\s*:\s*/i, '').trim();
  text = text.replace(/^["'“”`]+|["'“”`]+$/g, '').trim();
  return text.replace(/\s+/g, ' ').slice(0, 2000);
}

function promptRole(value) {
  return ROLES.has(value) ? value : 'system';
}

function imageExtension(mime) {
  return MIME_EXTENSIONS.get(mime) || '.png';
}

const CLAUSE_PUNCTUATION = new Set([',', '.', ';', ':', '!', '?', '…']);
const CLOSING_MARKS = new Set(['"', "'", '”', '’', ')', ']', '}', '»']);

function endsClause(word) {
  let index = word.length - 1;
  while (index >= 0 && CLOSING_MARKS.has(word[index])) index -= 1;
  return index >= 0 && CLAUSE_PUNCTUATION.has(word[index]);
}

function trimNameEnd(value) {
  let end = value.length;
  while (end > 0 && CLOSING_MARKS.has(value[end - 1])) end -= 1;
  const closers = value.slice(end);
  let punctuationEnd = end;
  while (punctuationEnd > 0 && CLAUSE_PUNCTUATION.has(value[punctuationEnd - 1])) punctuationEnd -= 1;
  return punctuationEnd === end ? value.trim() : `${value.slice(0, punctuationEnd)}${closers}`.trim();
}

export function suggestBackgroundName(prompt) {
  const words = String(prompt ?? '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return 'background';
  const base = Math.min(6, words.length) - 1;
  const checked = new Set();
  for (let left = base; left >= 0; left -= 1) {
    for (let offset = 0; offset <= 2; offset += 1) {
      const index = left + offset;
      if (index >= words.length || checked.has(index)) continue;
      checked.add(index);
      if (endsClause(words[index])) {
        return trimNameEnd(words.slice(0, index + 1).join(' ')) || 'background';
      }
    }
  }
  return words.slice(0, base + 1).join(' ');
}

function backgroundFileName(value, mime) {
  const name = String(value ?? '').trim().replace(/[\\/]/g, '');
  const extension = imageExtension(mime);
  for (const candidate of IMAGE_EXTENSIONS) {
    if (name.toLowerCase().endsWith(candidate)) {
      return `${name.slice(0, -candidate.length)}${extension}`;
    }
  }
  return `${name}${extension}`;
}

function imageBlob(base64, mime) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type: mime });
}

export function openImageTab(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Image tab options must be an object');
  }
  const settings = {
    label: typeof options.label === 'string' && options.label.trim() ? options.label.trim() : 'IMG',
    icon: typeof options.icon === 'string' && options.icon.trim() ? options.icon.trim() : 'icon-tab-imagegen',
    profile: typeof options.profile === 'string' ? options.profile.trim() : '',
    instruction: typeof options.instruction === 'string' ? options.instruction : '',
    instructionRole: promptRole(options.instructionRole),
    settingsLabel: typeof options.settingsLabel === 'string' && options.settingsLabel.trim()
      ? options.settingsLabel.trim()
      : 'Image gen - chat',
    promptHint: typeof options.promptHint === 'string' && options.promptHint.trim()
      ? options.promptHint.trim()
      : 'Set the image prompt in the Context Builder tab.',
    addToChat: options.addToChat !== false
  };

  const ImageTab = {
    name: 'ImageGeneratorTab',
    props: {
      settings: {
        type: Object,
        required: true
      }
    },
    setup(props) {
      const view = reactive({
        promptText: '',
        reasoningText: '',
        reasoningOpen: false,
        textGenerating: false,
        textEditable: false,
        imageGenerating: false,
        attaching: false,
        savingBackground: false,
        images: [],
        imageIndex: 0,
        expectedWidth: 0,
        expectedHeight: 0,
        error: ''
      });

      let textController = null;
      let imageController = null;
      let disposed = false;
      let stopRequested = false;
      let activityActive = false;

      const currentImage = computed(() => view.images[view.imageIndex] || null);
      const renderedReasoning = computed(() => renderMarkdown(view.reasoningText));
      const hasConnections = computed(() => imagegenStatus.connections.some(connection => connection.available !== false));
      const canAttach = computed(() => (
        Boolean(currentImage.value) && props.settings.addToChat && hasConnections.value
      ));
      const canSave = computed(() => Boolean(currentImage.value) && hasConnections.value);
      const canvasStyle = computed(() => {
        if (!view.expectedWidth || !view.expectedHeight) return { width: '100%', minHeight: '280px' };
        return {
          width: `min(100%, calc(62vh * ${view.expectedWidth / view.expectedHeight}))`,
          aspectRatio: `${view.expectedWidth} / ${view.expectedHeight}`
        };
      });
      const canGoPrevious = computed(() => (
        view.imageIndex > 0 && !view.imageGenerating && !view.textGenerating
      ));
      const canGoNext = computed(() => (
        !view.imageGenerating && !view.textGenerating && Boolean(view.promptText.trim())
      ));

      function beginWork() {
        if (activityActive) return;
        begin('image-tab');
        activityActive = true;
      }

      function endWork() {
        if (!activityActive) return;
        end('image-tab');
        activityActive = false;
      }

      function abortWork() {
        if (textController) textController.abort();
        if (imageController) imageController.abort();
      }

      async function generateImage(prompt) {
        if (disposed || view.imageGenerating) return;
        beginWork();
        view.imageGenerating = true;
        view.error = '';
        stopRequested = false;
        const controller = new AbortController();
        imageController = controller;
        try {
          const result = await httpApi.imagegenGenerate(
            { profile: props.settings.profile, prompt },
            { signal: controller.signal }
          );
          if (disposed) return;
          const image = Array.isArray(result?.images) ? result.images[0] : null;
          if (!image || typeof image.base64 !== 'string' || !image.base64) {
            throw new Error('Image generation returned no image.');
          }
          view.images.push({
            src: `data:${image.mime || 'image/png'};base64,${image.base64}`,
            base64: image.base64,
            mime: image.mime || 'image/png',
            width: image.width,
            height: image.height
          });
          view.imageIndex = view.images.length - 1;
        } catch (error) {
          if (disposed) return;
          if (!(stopRequested || error?.name === 'AbortError')) {
            view.error = error.message || 'Image generation failed.';
          }
        } finally {
          imageController = null;
          if (!disposed) view.imageGenerating = false;
          endWork();
        }
      }

      async function start() {
        if (disposed) return;
        if (!props.settings.profile) {
          view.error = `Select an image generation profile in Settings, ${props.settings.settingsLabel}.`;
          return;
        }
        await refreshImagegenStatus().catch(() => {});
        if (disposed) return;
        if (!hasConnections.value) {
          view.error = 'No image generation connections are configured.';
          return;
        }
        const profileInfo = imagegenStatus.profiles.find(profile => (
          profile.name === props.settings.profile && profile.available !== false
        ));
        if (profileInfo?.params?.width && profileInfo?.params?.height) {
          view.expectedWidth = profileInfo.params.width;
          view.expectedHeight = profileInfo.params.height;
        }
        const chat = getChat();
        const messages = getMessages();
        if (!chat || messages.length === 0) {
          view.error = 'Open a chat before generating an image.';
          return;
        }
        const instruction = props.settings.instruction.trim();
        if (!instruction) {
          view.error = props.settings.promptHint;
          return;
        }

        beginWork();
        view.textGenerating = true;
        view.textEditable = false;
        view.error = '';
        view.reasoningText = '';
        view.reasoningOpen = false;
        const controller = new AbortController();
        textController = controller;
        let streamError = '';
        let sawText = false;
        let lastType = '';

        try {
          const context = await buildMessageContext(messages.length - 1, {
            includeTarget: true,
            mode: 'inspect',
            skipStored: true,
            appendPrompt: instruction,
            appendRole: props.settings.instructionRole,
            appendCategory: 'image-tab'
          });
          if (disposed) return;

          let generated = '';
          await streamGenerate(context.messages, controller.signal, event => {
            if (disposed) return;
            if (event.type === 'reasoning' && typeof event.text === 'string') {
              if (!view.reasoningText || lastType !== 'reasoning') view.reasoningOpen = true;
              view.reasoningText += event.text;
              lastType = 'reasoning';
            } else if (event.type === 'delta' && typeof event.text === 'string') {
              if (!sawText) {
                sawText = true;
                view.reasoningOpen = false;
              }
              generated += event.text;
              view.promptText = generated;
              lastType = 'text';
            } else if (event.type === 'error') {
              streamError = typeof event.error === 'string' ? event.error : 'Prompt generation failed.';
              controller.abort();
            }
          }, collectGenerationOptions({ chat, mode: 'extension' }));
          if (disposed) return;
          if (streamError) throw new Error(streamError);
          if (controller.signal.aborted) return;

          const prompt = cleanPrompt(generated);
          view.promptText = prompt;
          view.textEditable = true;
          if (!prompt) throw new Error('The model returned an empty image prompt.');
          await generateImage(prompt);
        } catch (error) {
          if (disposed) return;
          view.textEditable = true;
          if (error?.name !== 'AbortError') {
            view.error = error.message || 'Prompt generation failed.';
          }
        } finally {
          textController = null;
          if (!disposed) view.textGenerating = false;
          endWork();
        }
      }

      function toggleReasoning() {
        view.reasoningOpen = !view.reasoningOpen;
      }

      async function attachCurrentImage() {
        if (view.attaching || !currentImage.value) return;
        const messages = getMessages();
        if (messages.length === 0) {
          view.error = 'Open a chat before adding an image.';
          return;
        }
        view.attaching = true;
        view.error = '';
        try {
          await attachMessageImage(messages.length - 1, {
            base64: currentImage.value.base64,
            mime: currentImage.value.mime,
            width: currentImage.value.width,
            height: currentImage.value.height
          });
          showToast({ type: 'info', title: 'Image', message: 'Added to chat.' });
        } catch (error) {
          view.error = error.message || 'Failed to add image to chat.';
        } finally {
          view.attaching = false;
        }
      }

      async function saveAsBackground() {
        if (view.savingBackground || !currentImage.value) return;
        const value = window.prompt('Background name', suggestBackgroundName(view.promptText));
        if (value === null) return;
        const trimmed = value.trim();
        if (!trimmed) {
          view.error = 'Background name is required.';
          return;
        }
        const name = backgroundFileName(trimmed, currentImage.value.mime);
        view.savingBackground = true;
        view.error = '';
        try {
          const response = await fetch(`${BACKGROUND_ENDPOINT}?name=${encodeURIComponent(name)}`, {
            method: 'POST',
            headers: { 'Content-Type': currentImage.value.mime },
            body: imageBlob(currentImage.value.base64, currentImage.value.mime)
          });
          const data = await response.json().catch(() => null);
          if (!response.ok) throw new Error(data?.error || 'Failed to save background.');
          emitExtensionEvent('backgroundsChanged', { image: data?.image ?? null });
          const savedName = typeof data?.image?.name === 'string' && data.image.name ? data.image.name : name;
          showToast({
            type: 'info',
            title: 'Background',
            message: `Saved "${savedName}" as a background.`
          });
        } catch (error) {
          view.error = error.message || 'Failed to save background.';
        } finally {
          view.savingBackground = false;
        }
      }

      function onPromptInput(event) {
        view.promptText = event.target.value;
      }

      function previous() {
        if (!canGoPrevious.value) return;
        view.imageIndex -= 1;
      }

      async function nextOrGenerate() {
        if (!canGoNext.value) return;
        if (view.imageIndex < view.images.length - 1) {
          view.imageIndex += 1;
          return;
        }
        await generateImage(view.promptText.trim());
      }

      function stopImage() {
        if (!view.imageGenerating) return;
        stopRequested = true;
        if (imageController) imageController.abort();
      }

      onMounted(start);
      onBeforeUnmount(() => {
        disposed = true;
        abortWork();
        endWork();
      });

      return {
        view,
        currentImage,
        renderedReasoning,
        canvasStyle,
        canGoPrevious,
        canGoNext,
        canAttach,
        canSave,
        toggleReasoning,
        attachCurrentImage,
        saveAsBackground,
        onPromptInput,
        previous,
        nextOrGenerate,
        stopImage
      };
    },
    template: `
      <div class="image-tab">
        <section class="image-tab-image">
          <div class="image-tab-image-row">
            <button type="button" class="image-tab-nav image-tab-nav-prev" :disabled="!canGoPrevious" title="Previous image" aria-label="Previous image" @click="previous">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
            <div class="image-tab-frame">
              <div class="image-tab-canvas" :class="{ placeholder: !currentImage }" :style="canvasStyle">
                <img v-if="currentImage" :src="currentImage.src" alt="Generated image">
                <p v-else-if="!view.imageGenerating" class="muted">No image yet.</p>
                <div v-if="view.imageGenerating" class="image-tab-generating">
                  <span>Generating...</span>
                  <button type="button" class="image-tab-stop" @click="stopImage">Stop</button>
                </div>
              </div>
            </div>
            <span v-if="view.images.length" class="image-tab-count">{{ view.imageIndex + 1 }} / {{ view.images.length }}</span>
            <button type="button" class="image-tab-nav image-tab-nav-next" :disabled="!canGoNext" :title="view.imageIndex >= view.images.length - 1 ? 'Generate another image' : 'Next image'" aria-label="Next image" @click="nextOrGenerate">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
          </div>
        </section>
        <section class="image-tab-prompt">
          <div class="image-tab-prompt-head">
            <label class="image-tab-prompt-label" for="image-tab-prompt">Image prompt</label>
            <button v-if="view.reasoningText" type="button" class="message-action reasoning-toggle" :class="{ open: view.reasoningOpen }" :aria-expanded="view.reasoningOpen" title="Toggle reasoning" @click="toggleReasoning">
              <span class="icon icon-chevron" aria-hidden="true"></span>
              <span>Reasoning</span>
            </button>
          </div>
          <div class="image-tab-prompt-panel">
            <div v-if="view.reasoningOpen && view.reasoningText" class="reasoning-block image-tab-reasoning">
              <div class="reasoning-body" v-html="renderedReasoning"></div>
            </div>
            <textarea
              id="image-tab-prompt"
              v-model="view.promptText"
              rows="8"
              class="image-tab-prompt-text"
              :readonly="!view.textEditable"
              :placeholder="view.textGenerating ? 'Generating...' : ''"
              aria-label="Image prompt"
              @input="onPromptInput"
            ></textarea>
          </div>
          <div v-if="canAttach || canSave" class="image-tab-actions">
            <button v-if="canAttach" type="button" class="image-tab-action" :disabled="view.attaching" @click="attachCurrentImage">{{ view.attaching ? 'Adding...' : 'Add to chat' }}</button>
            <button v-if="canSave" type="button" class="image-tab-action secondary" :disabled="view.savingBackground" @click="saveAsBackground">{{ view.savingBackground ? 'Saving...' : 'Save as background' }}</button>
          </div>
          <p v-if="view.error" class="error">{{ view.error }}</p>
        </section>
      </div>
    `
  };

  return openTemporaryTab({
    label: settings.label,
    icon: settings.icon,
    component: ImageTab,
    props: { settings }
  });
}
