import { computed, onBeforeUnmount, onMounted, reactive } from 'vue';
import { api as httpApi, streamGenerate } from '../http.js';
import { begin, end, registerCancel } from '../extension-core/activity.js';
import { imagegenStatus, refreshImagegenStatus } from '../extension-core/imagegen-status.js';
import { collectGenerationOptions, collectImageTabAspectRatios, imageTabActions } from '../extension-core/registry.js';
import { startReasoning } from '../extension-core/reasoning.js';
import { parseInlineToolCalls, visibleInlineToolText } from '../inline-tools.js';
import { messageImageRecords } from '../chat-messages.js';
import {
  attachMessageImage,
  buildMessageContext,
  getChat,
  getMessages,
  getUiSettings,
  messageImageSrc,
  notify,
  openImagePreview,
  openTemporaryTab,
  removeMessageImage,
  renderMarkdown,
  resolveMessageImageData
} from '../extension-core/services.js';

const ROLES = new Set(['system', 'user', 'assistant']);

export function cleanImagePrompt(value, tools = []) {
  const known = Array.isArray(tools) ? tools : [];
  let text = String(value ?? '').trim();
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim();
  const calls = parseInlineToolCalls(text, known);
  const extracted = inlinePromptValue(calls);
  if (extracted) text = extracted;
  else if (calls.length > 0) text = visibleInlineToolText(text, known).trim();
  text = text.replace(/^(?:image\s+)?prompt\s*:\s*/i, '').trim();
  text = text.replace(/^["'“”`]+|["'“”`]+$/g, '').trim();
  return text.replace(/\s+/g, ' ').slice(0, 2000);
}

function inlinePromptValue(calls) {
  for (const call of calls) {
    const value = firstStringArgument(call.arguments);
    if (value) return value;
  }
  return '';
}

function firstStringArgument(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return '';
  for (const key of ['prompt', 'scene', 'text', 'description']) {
    const value = args[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  for (const value of Object.values(args)) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function promptRole(value) {
  return ROLES.has(value) ? value : 'system';
}

async function buildPromptContext(settings, chat, messages, targetIndex) {
  if (settings.contextMode && typeof settings.contextMode.build === 'function') {
    return settings.contextMode.build({
      chat,
      messages,
      targetIndex,
      instruction: settings.instruction,
      instructionRole: settings.instructionRole
    });
  }
  return buildMessageContext(targetIndex, {
    includeTarget: true,
    mode: 'inspect',
    skipStored: true,
    appendPrompt: settings.instruction,
    appendRole: settings.instructionRole,
    appendCategory: 'image-tab'
  });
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

export function imageTabPromptRequestOptions(context, chat) {
  const options = collectGenerationOptions({ chat, mode: 'extension' });
  options.llmRequestType = 'image-prompt';
  if (Array.isArray(context?.tools) && context.tools.length > 0) {
    options.tools = context.tools;
    options.tool_choice = 'none';
  }
  return options;
}

export function aspectRatioPair(label) {
  const match = /^(\d*\.?\d+)\s*:\s*(\d*\.?\d+)$/.exec(String(label ?? '').trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

function hasAvailableConnections() {
  return imagegenStatus.connections.some(connection => connection.available !== false);
}

let autoRunning = false;

async function runAutoGeneration(settings) {
  if (autoRunning) return;
  autoRunning = true;
  try {
    await autoGenerate(settings);
  } finally {
    autoRunning = false;
  }
}

async function autoGenerate(settings) {
  if (!settings.profile) {
    notify(`Select an image generation profile in Settings, ${settings.settingsLabel}.`);
    return;
  }
  await refreshImagegenStatus().catch(() => {});
  if (!hasAvailableConnections()) {
    notify('No image generation connections are configured.');
    return;
  }
  const chat = getChat();
  const messages = getMessages();
  if (!chat || messages.length === 0) {
    notify('Open a chat before generating an image.');
    return;
  }
  const instruction = settings.instruction.trim();
  if (!instruction) {
    notify(settings.promptHint);
    return;
  }

  const targetIndex = messages.length - 1;
  const controller = new AbortController();
  const removeCancel = registerCancel(() => controller.abort());
  const panel = startReasoning({
    title: 'Image prompt',
    mode: getUiSettings().reasoningMode || 'streaming',
    onDismiss: () => controller.abort()
  });
  begin('image-tab', { slow: true });

  let streamError = '';
  try {
    const context = await buildPromptContext(settings, chat, messages, targetIndex);
    if (!context) throw new Error(settings.promptHint);
    let generated = '';
    let sawText = false;
    await streamGenerate(context.messages, controller.signal, event => {
      if (event.type === 'reasoning' && typeof event.text === 'string') {
        if (!event.text) return;
        panel.append(event.text);
      } else if (event.type === 'delta' && typeof event.text === 'string') {
        sawText = true;
        generated += event.text;
        panel.appendOutput(event.text);
      } else if (event.type === 'error') {
        streamError = typeof event.error === 'string' ? event.error : 'Prompt generation failed.';
      }
    }, imageTabPromptRequestOptions(context, chat));
    if (streamError) throw new Error(streamError);
    if (controller.signal.aborted) return;

    const prompt = cleanImagePrompt(generated, context.inlineTools);
    if (!prompt) throw new Error('The model returned an empty image prompt.');
    if (!sawText) panel.appendOutput(prompt);
    panel.status('Generating image...');

    const result = await httpApi.imagegenGenerate(
      { profile: settings.profile, prompt, ...(settings.aspectRatio ? { aspectRatio: settings.aspectRatio } : {}) },
      { signal: controller.signal }
    );
    if (controller.signal.aborted) return;
    const image = Array.isArray(result?.images) ? result.images[0] : null;
    if (!image || typeof image.base64 !== 'string' || !image.base64) {
      throw new Error('Image generation returned no image.');
    }
    await attachMessageImage(targetIndex, {
      base64: image.base64,
      mime: image.mime || 'image/png',
      width: image.width,
      height: image.height,
      prompt,
      profile: settings.profile
    });
  } catch (error) {
    if (!controller.signal.aborted && error?.name !== 'AbortError') {
      const message = error.message || 'Image generation failed.';
      if (panel.active()) panel.fail(message);
      else notify(message);
    }
  } finally {
    removeCancel();
    end('image-tab');
    panel.finish();
  }
}

export function openImageTab(options = {}) {
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new Error('Image tab options must be an object');
  }
  const browse = options.browse && Number.isInteger(options.browse.messageIndex) && options.browse.messageIndex >= 0
    ? {
      messageIndex: options.browse.messageIndex,
      imageId: typeof options.browse.imageId === 'string' ? options.browse.imageId : ''
    }
    : null;
  const settings = {
    label: typeof options.label === 'string' && options.label.trim() ? options.label.trim() : 'IMG',
    icon: typeof options.icon === 'string' && options.icon.trim() ? options.icon.trim() : 'icon-tab-imagegen',
    profile: typeof options.profile === 'string' ? options.profile.trim() : '',
    instruction: typeof options.instruction === 'string' ? options.instruction : '',
    instructionRole: promptRole(options.instructionRole),
    aspectRatio: typeof options.aspectRatio === 'string' && aspectRatioPair(options.aspectRatio)
      ? options.aspectRatio.trim()
      : '',
    settingsLabel: typeof options.settingsLabel === 'string' && options.settingsLabel.trim()
      ? options.settingsLabel.trim()
      : 'Image gen - chat',
    promptHint: typeof options.promptHint === 'string' && options.promptHint.trim()
      ? options.promptHint.trim()
      : 'Set the image prompt in the Context builder tab.',
    addToChat: options.addToChat !== false,
    auto: options.auto === true,
    contextMode: options.contextMode && typeof options.contextMode.build === 'function' ? options.contextMode : null,
    browse
  };

  if (settings.auto) {
    runAutoGeneration(settings);
    return { close() {} };
  }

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
        promptEdited: false,
        reasoningText: '',
        reasoningOpen: false,
        textGenerating: false,
        textEditable: false,
        imageGenerating: false,
        attaching: false,
        images: [],
        imageIndex: 0,
        expectedWidth: 0,
        expectedHeight: 0,
        profileWidth: 0,
        profileHeight: 0,
        ratio: props.settings.aspectRatio,
        fallbackProfile: '',
        messageIndex: props.settings.browse ? props.settings.browse.messageIndex : -1,
        error: ''
      });

      const aspectRatios = computed(() => (
        props.settings.aspectRatio ? [] : collectImageTabAspectRatios()
      ));
      const ratioLocked = computed(() => {
        const name = activeProfile();
        const profile = imagegenStatus.profiles.find(item => item.name === name);
        return profile?.lockAspectRatio === true;
      });

      let textController = null;
      let imageController = null;
      let disposed = false;
      let stopRequested = false;
      let activityActive = false;
      const actionBusy = reactive({});

      const currentImage = computed(() => view.images[view.imageIndex] || null);
      const renderedReasoning = computed(() => renderMarkdown(view.reasoningText));
      const canAttach = computed(() => Boolean(currentImage.value) && props.settings.addToChat);
      const currentAttached = computed(() => Boolean(currentImage.value?.imageId));
      const toggleLabel = computed(() => {
        if (view.attaching) return currentAttached.value ? 'Removing...' : 'Adding...';
        return currentAttached.value ? 'Remove from chat' : 'Attach to chat';
      });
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
      const availableActions = computed(() => [...imageTabActions]
        .sort((left, right) => left.order - right.order)
        .filter(action => {
          try {
            return Boolean(action.when?.(imageActionContext()) ?? true);
          } catch {
            return false;
          }
        }));
      const canGoNext = computed(() => {
        if (view.imageGenerating || view.textGenerating) return false;
        if (view.imageIndex < view.images.length - 1) return true;
        return Boolean(view.promptText.trim());
      });

      function imageActionContext() {
        return {
          image: currentImage.value,
          prompt: view.promptText,
          suggestedName: suggestBackgroundName(view.promptText),
          get chat() {
            return getChat();
          },
          get messages() {
            return getMessages();
          }
        };
      }

      function imageEntryFromRecord(record) {
        return {
          imageId: record.id,
          record,
          src: messageImageSrc(record),
          base64: '',
          mime: record.mime || 'image/png',
          width: Number.isInteger(record.width) ? record.width : 0,
          height: Number.isInteger(record.height) ? record.height : 0,
          prompt: typeof record.prompt === 'string' ? record.prompt : '',
          profile: typeof record.profile === 'string' ? record.profile : ''
        };
      }

      function applyImageDimensions() {
        const image = currentImage.value;
        view.expectedWidth = image?.width || 0;
        view.expectedHeight = image?.height || 0;
      }

      function applyRatioPreview() {
        if (currentImage.value) return;
        const pair = ratioLocked.value ? null : aspectRatioPair(view.ratio);
        view.expectedWidth = pair ? pair.width : view.profileWidth;
        view.expectedHeight = pair ? pair.height : view.profileHeight;
      }

      function toggleAspectRatio(label) {
        if (props.settings.aspectRatio || ratioLocked.value) return;
        view.ratio = view.ratio === label ? '' : label;
        applyRatioPreview();
      }

      function loadBrowseImages() {
        const browse = props.settings.browse;
        const records = messageImageRecords(getMessages()[browse.messageIndex]);
        view.images = records.map(imageEntryFromRecord);
        const index = view.images.findIndex(image => image.imageId === browse.imageId);
        view.imageIndex = index >= 0 ? index : 0;
        view.fallbackProfile = view.images[view.imageIndex]?.profile || '';
        view.promptText = currentImage.value?.prompt || '';
        view.promptEdited = false;
        view.textEditable = true;
        applyImageDimensions();
      }

      async function ensureImageData(image) {
        if (!image || image.base64 || !image.record) return image;
        const data = await resolveMessageImageData(image.record);
        if (data.base64) image.base64 = data.base64;
        if (data.mime) image.mime = data.mime;
        if (data.src) image.src = data.src;
        return image;
      }

      async function runAction(action) {
        if (actionBusy[action.id] || !currentImage.value) return;
        actionBusy[action.id] = true;
        view.error = '';
        try {
          await ensureImageData(currentImage.value);
          if (!currentImage.value.base64) throw new Error('Image data is unavailable.');
          await action.run(imageActionContext());
        } catch (error) {
          if (!disposed) view.error = error.message || `Failed to ${action.label.toLowerCase()}.`;
        } finally {
          actionBusy[action.id] = false;
        }
      }

      function beginWork() {
        if (activityActive) return;
        begin('image-tab', { slow: true });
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

      function activeProfile() {
        return currentImage.value?.profile || view.fallbackProfile || props.settings.profile;
      }

      async function generateImage(prompt) {
        if (disposed || view.imageGenerating) return;
        const profile = activeProfile();
        if (!profile) {
          view.error = `Select an image generation profile in Settings, ${props.settings.settingsLabel}.`;
          return;
        }
        beginWork();
        view.imageGenerating = true;
        view.error = '';
        stopRequested = false;
        const controller = new AbortController();
        imageController = controller;
        try {
          const payload = { profile, prompt };
          if (view.ratio && !ratioLocked.value) payload.aspectRatio = view.ratio;
          const result = await httpApi.imagegenGenerate(
            payload,
            { signal: controller.signal }
          );
          if (disposed) return;
          const image = Array.isArray(result?.images) ? result.images[0] : null;
          if (!image || typeof image.base64 !== 'string' || !image.base64) {
            throw new Error('Image generation returned no image.');
          }
          const mime = image.mime || 'image/png';
          view.images.push({
            imageId: '',
            record: null,
            src: `data:${mime};base64,${image.base64}`,
            base64: image.base64,
            mime,
            width: Number.isInteger(image.width) ? image.width : 0,
            height: Number.isInteger(image.height) ? image.height : 0,
            prompt,
            profile
          });
          view.imageIndex = view.images.length - 1;
          view.promptText = prompt;
          view.promptEdited = false;
          applyImageDimensions();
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
        if (!hasAvailableConnections()) {
          view.error = 'No image generation connections are configured.';
          return;
        }
        const profileInfo = imagegenStatus.profiles.find(profile => (
          profile.name === props.settings.profile && profile.available !== false
        ));
        if (profileInfo?.params?.width && profileInfo?.params?.height) {
          view.profileWidth = profileInfo.params.width;
          view.profileHeight = profileInfo.params.height;
        }
        applyRatioPreview();
        const chat = getChat();
        const messages = getMessages();
        if (!chat || messages.length === 0) {
          view.error = 'Open a chat before generating an image.';
          return;
        }
        view.messageIndex = messages.length - 1;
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
          const context = await buildPromptContext(props.settings, chat, messages, messages.length - 1);
          if (disposed) return;
          if (!context) throw new Error(props.settings.promptHint);

          const requestOptions = imageTabPromptRequestOptions(context, chat);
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
          }, requestOptions);
          if (disposed) return;
          if (streamError) throw new Error(streamError);
          if (controller.signal.aborted) return;

          const prompt = cleanImagePrompt(generated, context.inlineTools);
          view.promptText = prompt;
          view.promptEdited = false;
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

      function openFullSize() {
        const image = currentImage.value;
        if (!image?.src) return;
        openImagePreview(image.src, 'Generated image');
      }

      async function toggleAttachment() {
        if (view.attaching || !currentImage.value || !props.settings.addToChat) return;
        const messages = getMessages();
        if (messages.length === 0 || view.messageIndex < 0) {
          view.error = 'Open a chat before adding an image.';
          return;
        }
        const image = currentImage.value;
        view.attaching = true;
        view.error = '';
        try {
          await ensureImageData(image);
          if (image.imageId) {
            await removeMessageImage(view.messageIndex, image.imageId);
            image.imageId = '';
            image.record = null;
            if (image.base64) image.src = `data:${image.mime};base64,${image.base64}`;
          } else {
            if (!image.base64) throw new Error('Image data is unavailable.');
            const record = await attachMessageImage(view.messageIndex, {
              base64: image.base64,
              mime: image.mime,
              width: image.width,
              height: image.height,
              prompt: image.prompt,
              profile: image.profile
            });
            image.imageId = record.id;
            image.record = record;
            image.mime = record.mime || image.mime;
            if (Number.isInteger(record.width)) image.width = record.width;
            if (Number.isInteger(record.height)) image.height = record.height;
          }
        } catch (error) {
          view.error = error.message || 'Failed to change the chat image.';
        } finally {
          view.attaching = false;
        }
      }

      function onPromptInput(event) {
        view.promptText = event.target.value;
        view.promptEdited = true;
      }

      function selectImage(index) {
        if (index < 0 || index >= view.images.length) return;
        view.imageIndex = index;
        if (!view.promptEdited) view.promptText = currentImage.value?.prompt || '';
        applyImageDimensions();
      }

      function previous() {
        if (!canGoPrevious.value) return;
        selectImage(view.imageIndex - 1);
      }

      async function nextOrGenerate() {
        if (!canGoNext.value) return;
        if (view.imageIndex < view.images.length - 1) {
          selectImage(view.imageIndex + 1);
          return;
        }
        await generateImage(view.promptText.trim());
      }

      function stopImage() {
        if (!view.imageGenerating) return;
        stopRequested = true;
        if (imageController) imageController.abort();
      }

      onMounted(() => {
        if (props.settings.browse) loadBrowseImages();
        else start();
      });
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
        currentAttached,
        toggleLabel,
        availableActions,
        actionBusy,
        aspectRatios,
        ratioLocked,
        toggleAspectRatio,
        toggleReasoning,
        openFullSize,
        toggleAttachment,
        runAction,
        onPromptInput,
        previous,
        nextOrGenerate,
        stopImage
      };
    },
    template: `
      <div class="tab-scroll image-tab">
        <section class="image-tab-image">
          <div class="image-tab-image-row">
            <button type="button" class="image-tab-nav image-tab-nav-prev" :disabled="!canGoPrevious" title="Previous image" aria-label="Previous image" @click="previous">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
            <div class="image-tab-frame">
              <div class="image-tab-canvas" :class="{ placeholder: !currentImage }" :style="canvasStyle">
                <button v-if="currentImage" type="button" class="image-tab-image-open" title="Open image" aria-label="Open image" @click="openFullSize">
                  <img :src="currentImage.src" alt="Generated image">
                </button>
                <empty-state v-else-if="!view.imageGenerating" icon="icon-tab-imagegen">No image yet.</empty-state>
                <div v-if="view.imageGenerating" class="image-tab-generating">
                  <span>Generating...</span>
                  <button type="button" class="btn btn-danger btn-sm" @click="stopImage">Stop</button>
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
            <div class="image-tab-prompt-tools">
              <div v-if="aspectRatios.length && !ratioLocked" class="image-tab-ratio-options" role="group" aria-label="Image aspect ratio">
                <button v-for="ratio in aspectRatios" :key="ratio" type="button" class="image-tab-ratio" :class="{ active: view.ratio === ratio }" :aria-pressed="view.ratio === ratio" :title="'Generate at ' + ratio" @click="toggleAspectRatio(ratio)">{{ ratio }}</button>
              </div>
              <button v-if="view.reasoningText" type="button" class="message-action reasoning-toggle" :class="{ open: view.reasoningOpen }" :aria-expanded="view.reasoningOpen" title="Toggle reasoning" @click="toggleReasoning">
                <span class="icon icon-chevron" aria-hidden="true"></span>
                <span>Reasoning</span>
              </button>
            </div>
          </div>
          <div class="image-tab-prompt-panel">
            <div v-if="view.reasoningOpen && view.reasoningText" class="reasoning-block image-tab-reasoning">
              <div class="markdown-content reasoning-body" v-html="renderedReasoning"></div>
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
          <div v-if="canAttach || availableActions.length" class="image-tab-actions">
            <button v-if="canAttach" type="button" class="btn btn-primary" :disabled="view.attaching" @click="toggleAttachment">{{ toggleLabel }}</button>
            <button v-for="action in availableActions" :key="action.id" type="button" class="btn btn-secondary" :disabled="actionBusy[action.id]" @click="runAction(action)">{{ actionBusy[action.id] ? (action.busyLabel || action.label) : action.label }}</button>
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
