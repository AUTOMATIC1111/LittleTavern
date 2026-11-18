import { computed, onBeforeUnmount, onMounted, reactive } from 'vue';

const DEFAULT_PROMPT = 'Describe the current scene as a concise image generation prompt. Focus on the character appearance, pose, expression, clothing, setting, lighting, and mood. Use comma-separated visual phrases. Do not include dialogue, explanations, markdown, or quotation marks.';
const ROLES = new Set(['system', 'user', 'assistant']);

const state = reactive({
  profile: '',
  toolProfile: '',
  prompt: DEFAULT_PROMPT,
  promptRole: 'system',
  available: false,
  profilesLoading: false,
  profilesError: ''
});

function selectedToolProfile() {
  return state.toolProfile || state.profile;
}

function cleanPrompt(value) {
  let text = String(value ?? '').trim();
  text = text.replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim();
  text = text.replace(/^(?:image\s+)?prompt\s*:\s*/i, '').trim();
  text = text.replace(/^["'“”`]+|["'“”`]+$/g, '').trim();
  return text.replace(/\s+/g, ' ').slice(0, 2000);
}

export async function setup(api, extension) {
  const profiles = reactive([]);

  try {
    const stored = await api.storage.get(extension.id);
    if (typeof stored.profile === 'string') state.profile = stored.profile;
    if (typeof stored.toolProfile === 'string') state.toolProfile = stored.toolProfile;
    if (typeof stored.prompt === 'string') state.prompt = stored.prompt;
    if (ROLES.has(stored.promptRole)) state.promptRole = stored.promptRole;
  } catch (error) {
    console.error('Failed to load image generation chat settings', error);
  }

  async function saveStorage() {
    await api.storage.set(extension.id, {
      profile: state.profile,
      toolProfile: state.toolProfile,
      prompt: state.prompt,
      promptRole: state.promptRole
    });
  }

  async function setProfile(name) {
    const previous = state.profile;
    state.profile = name;
    try {
      await saveStorage();
    } catch (error) {
      state.profile = previous;
      api.ui.notify(error.message);
    }
  }

  async function setToolProfile(name) {
    const previous = state.toolProfile;
    state.toolProfile = name;
    try {
      await saveStorage();
    } catch (error) {
      state.toolProfile = previous;
      api.ui.notify(error.message);
    }
  }

  async function savePrompt() {
    try {
      await saveStorage();
    } catch (error) {
      api.ui.notify(error.message);
    }
  }

  async function loadProfiles() {
    if (state.profilesLoading) return;
    state.profilesLoading = true;
    state.profilesError = '';
    try {
      const response = await fetch('/api/imagegen/profiles', { cache: 'no-store' });
      const data = await response.json().catch(() => null);
      if (!response.ok) throw new Error(data?.error || 'Failed to load image profiles');
      const available = (Array.isArray(data?.profiles) ? data.profiles : [])
        .filter(profile => profile.available !== false)
        .map(profile => ({
          name: profile.name,
          width: Number.isInteger(profile.params?.width) ? profile.params.width : 0,
          height: Number.isInteger(profile.params?.height) ? profile.params.height : 0
        }));
      profiles.splice(0, profiles.length, ...available);
    } catch (error) {
      state.profilesError = error.message;
    } finally {
      state.profilesLoading = false;
    }
  }

  const imageJobs = new Map();

  const ImageGeneratingBadge = {
    props: ['part'],
    data() {
      return { cancelling: false };
    },
    methods: {
      cancel() {
        if (this.cancelling) return;
        const controller = imageJobs.get(this.part.callId);
        if (!controller) return;
        this.cancelling = true;
        controller.abort();
      }
    },
    template: `
      <div v-if="part.pending" class="imagegen-chat-progress" role="status">
        <span class="imagegen-chat-spinner" aria-hidden="true"></span>
        <span>{{ part.pendingLabel || 'Generating image...' }}</span>
        <button type="button" class="imagegen-chat-progress-cancel" :disabled="cancelling" @click="cancel">{{ cancelling ? 'Cancelling...' : 'Cancel' }}</button>
      </div>
    `
  };

  function registerImageTool() {
    return api.tools.register({
      id: 'generate_image',
      name: 'generate_image',
      description: 'Generate an image with the image generation profile configured for this chat and attach it to your reply. Use this when the user asks for a picture or when showing the scene would help. Provide a detailed visual prompt covering subject, appearance, pose, expression, clothing, setting, lighting, framing, and mood. The image is shown to the user automatically, so do not describe it as a link or mention that you are generating it.',
      summary: 'Generate an image and attach it to the reply.',
      pendingLabel: 'Generating image...',
      component: ImageGeneratingBadge,
      hidden: true,
      parameters: {
        type: 'object',
        properties: {
          prompt: {
            type: 'string',
            description: 'Detailed image generation prompt with visual details of the scene.'
          }
        },
        required: ['prompt'],
        additionalProperties: false
      },
      async execute(args, context) {
        const profile = selectedToolProfile();
        if (!profile) throw new Error('Select an image generation profile in Settings, Image gen - chat.');
        const prompt = String(args?.prompt ?? '').trim();
        if (!prompt) throw new Error('An image prompt is required.');
        const controller = new AbortController();
        if (context?.callId) imageJobs.set(context.callId, controller);
        try {
          const result = await api.imagegen.generate({ profile, prompt }, { signal: controller.signal });
          const image = Array.isArray(result?.images) ? result.images[0] : null;
          if (!image || typeof image.base64 !== 'string' || !image.base64) {
            throw new Error('Image generation returned no image.');
          }
          return {
            content: 'Image generated and attached to the message.',
            display: '',
            images: [{
              base64: image.base64,
              mime: image.mime || 'image/png',
              width: image.width,
              height: image.height
            }]
          };
        } catch (error) {
          if (error?.name === 'AbortError') {
            return { content: 'Image generation was cancelled by the user.', display: '' };
          }
          throw error;
        } finally {
          if (context?.callId) imageJobs.delete(context.callId);
        }
      }
    });
  }

  const ImageTab = {
    name: 'ImagegenChatTab',
    setup() {
      const view = reactive({
        promptText: '',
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
        notice: '',
        error: ''
      });

      let textController = null;
      let imageController = null;
      let disposed = false;
      let stopRequested = false;
      let activityActive = false;

      const currentImage = computed(() => view.images[view.imageIndex] || null);
      const renderedReasoning = computed(() => api.ui.renderMarkdown(view.reasoningText));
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
        api.activity.begin('imagegen-chat');
        activityActive = true;
      }

      function endWork() {
        if (!activityActive) return;
        api.activity.end('imagegen-chat');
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
        view.notice = '';
        view.error = '';
        stopRequested = false;
        const controller = new AbortController();
        imageController = controller;
        try {
          const result = await api.imagegen.generate(
            { profile: state.profile, prompt },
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
          if (stopRequested || error?.name === 'AbortError') {
            view.notice = 'Image generation stopped.';
          } else {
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
        if (!state.profile) {
          view.error = 'Select an image generation profile in Settings, Image gen - chat.';
          return;
        }
        await loadProfiles();
        const profileInfo = profiles.find(profile => profile.name === state.profile);
        if (profileInfo?.width && profileInfo?.height) {
          view.expectedWidth = profileInfo.width;
          view.expectedHeight = profileInfo.height;
        }
        const chat = api.chat.get();
        const messages = api.messages.get();
        if (!chat || messages.length === 0) {
          view.error = 'Open a chat before generating an image.';
          return;
        }
        const instruction = state.prompt.trim();
        if (!instruction) {
          view.error = 'Set the image prompt in the Context Builder tab.';
          return;
        }

        beginWork();
        view.textGenerating = true;
        view.textEditable = false;
        view.notice = '';
        view.error = '';
        view.reasoningText = '';
        view.reasoningOpen = false;
        const controller = new AbortController();
        textController = controller;
        let streamError = '';
        let sawText = false;
        let lastType = '';

        try {
          const context = await api.context.forMessage(messages.length - 1, {
            includeTarget: true,
            mode: 'inspect',
            skipStored: true,
            appendPrompt: instruction,
            appendRole: state.promptRole,
            appendCategory: 'imagegen-chat'
          });
          if (disposed) return;

          let generated = '';
          await api.generate.stream(context.messages, {
            signal: controller.signal,
            onEvent(event) {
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
            }
          });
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
          if (error?.name === 'AbortError') {
            view.notice = 'Prompt generation cancelled.';
          } else {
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
        const messages = api.messages.get();
        if (messages.length === 0) {
          view.error = 'Open a chat before adding an image.';
          return;
        }
        view.attaching = true;
        view.notice = '';
        view.error = '';
        try {
          await api.messages.attachImage(messages.length - 1, {
            base64: currentImage.value.base64,
            mime: currentImage.value.mime,
            width: currentImage.value.width,
            height: currentImage.value.height
          });
          view.notice = 'Image added to chat.';
        } catch (error) {
          view.error = error.message || 'Failed to add image to chat.';
        } finally {
          view.attaching = false;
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
        view.notice = 'Stopping image generation...';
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
        toggleReasoning,
        attachCurrentImage,
        onPromptInput,
        previous,
        nextOrGenerate,
        stopImage
      };
    },
    template: `
      <div class="imagegen-chat-tab">
        <section class="imagegen-chat-tab-image">
          <div class="imagegen-chat-image-row">
            <button type="button" class="imagegen-chat-nav imagegen-chat-nav-prev" :disabled="!canGoPrevious" title="Previous image" aria-label="Previous image" @click="previous">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
            <div class="imagegen-chat-frame">
              <div class="imagegen-chat-canvas" :class="{ placeholder: !currentImage }" :style="canvasStyle">
                <img v-if="currentImage" :src="currentImage.src" alt="Generated image">
                <p v-else-if="!view.imageGenerating" class="muted">No image yet.</p>
                <div v-if="view.imageGenerating" class="imagegen-chat-generating">
                  <span>Generating...</span>
                  <button type="button" class="imagegen-chat-stop" @click="stopImage">Stop</button>
                </div>
              </div>
            </div>
            <span v-if="view.images.length" class="imagegen-chat-count">{{ view.imageIndex + 1 }} / {{ view.images.length }}</span>
            <button type="button" class="imagegen-chat-nav imagegen-chat-nav-next" :disabled="!canGoNext" :title="view.imageIndex >= view.images.length - 1 ? 'Generate another image' : 'Next image'" aria-label="Next image" @click="nextOrGenerate">
              <span class="icon icon-chevron" aria-hidden="true"></span>
            </button>
          </div>
        </section>
        <section class="imagegen-chat-tab-prompt">
          <div class="imagegen-chat-prompt-head">
            <label class="imagegen-chat-prompt-label" for="imagegen-chat-prompt">Image prompt</label>
            <button v-if="view.reasoningText" type="button" class="message-action reasoning-toggle" :class="{ open: view.reasoningOpen }" :aria-expanded="view.reasoningOpen" title="Toggle reasoning" @click="toggleReasoning">
              <span class="icon icon-chevron" aria-hidden="true"></span>
              <span>Reasoning</span>
            </button>
          </div>
          <div class="imagegen-chat-prompt-panel">
            <div v-if="view.reasoningOpen && view.reasoningText" class="reasoning-block imagegen-chat-reasoning">
              <div class="reasoning-body" v-html="renderedReasoning"></div>
            </div>
            <textarea
              id="imagegen-chat-prompt"
              v-model="view.promptText"
              rows="8"
              class="imagegen-chat-prompt-text"
              :readonly="!view.textEditable"
              :placeholder="view.textGenerating ? 'Generating...' : ''"
              aria-label="Image prompt"
              @input="onPromptInput"
            ></textarea>
          </div>
          <div class="imagegen-chat-attach-row">
            <button type="button" class="imagegen-chat-attach" :disabled="!currentImage || view.attaching" @click="attachCurrentImage">{{ view.attaching ? 'Adding...' : 'Add to chat' }}</button>
          </div>
          <p v-if="view.notice" class="muted">{{ view.notice }}</p>
          <p v-if="view.error" class="error">{{ view.error }}</p>
        </section>
      </div>
    `
  };

  const GenerateImageButton = {
    template: `
      <button type="button" class="imagegen-chat-button" :disabled="disabled" title="Generate image" aria-label="Generate image" @click="run">
        <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M19.6 2.8c.9-.6 2 .2 1.6 1.2l-5.8 9.2-3.6-3.6L19.6 2.8Z"></path>
          <path d="M10.8 10.6l3.6 3.6c-.4 2.2-1.8 4-4 4.8-2.4.8-5.2.3-7-1.4 1.6-.4 2.6-1.4 3-3 .5-2 2.2-3.6 4.4-4Z"></path>
          <path d="M6.5 3l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"></path>
          <path d="M18.5 15l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7.7-1.8Z"></path>
        </svg>
      </button>
    `,
    computed: {
      disabled() {
        return !state.available || api.activity.busy.value;
      }
    },
    methods: {
      run() {
        api.ui.openTemporaryTab({
          label: 'IMG',
          icon: 'icon-imagegen-chat-tab',
          component: ImageTab
        });
      }
    }
  };

  const ProfileSettingsPanel = {
    template: `
      <div class="imagegen-chat-settings">
        <label class="settings-field">
          <span class="settings-field-head"><span>Profile</span></span>
          <select :value="state.profile" :disabled="loading" aria-label="Chat image generation profile" @change="choose">
            <option value="">Select a profile</option>
            <option v-for="profile in profiles" :key="profile.name" :value="profile.name">{{ profile.name }}</option>
          </select>
          <small>Used by the Generate Image button in the chat composer.</small>
        </label>
        <label class="settings-field">
          <span class="settings-field-head"><span>Tool profile</span></span>
          <select :value="state.toolProfile" :disabled="loading" aria-label="Image tool profile" @change="chooseTool">
            <option value="">Use profile above</option>
            <option v-for="profile in profiles" :key="profile.name" :value="profile.name">{{ profile.name }}</option>
          </select>
          <small>Used by the generate_image tool. Leave empty to use the profile above.</small>
        </label>
        <p v-if="error" class="error">{{ error }}</p>
        <p v-else-if="!loading && !profiles.length" class="muted">No image generation profiles. Create one in Image gen - profiles.</p>
      </div>
    `,
    computed: {
      state() {
        return state;
      },
      profiles() {
        return profiles;
      },
      loading() {
        return state.profilesLoading;
      },
      error() {
        return state.profilesError;
      }
    },
    methods: {
      choose(event) {
        setProfile(event.target.value);
      },
      chooseTool(event) {
        setToolProfile(event.target.value);
      }
    },
    mounted() {
      loadProfiles();
    }
  };

  const PromptSection = {
    template: `
      <article class="context-prompt">
        <div class="context-handle" aria-hidden="true"></div>
        <div class="context-prompt-main">
          <div class="context-prompt-head">
            <span class="context-prompt-title" title="Prompt used to turn the recent chat into an image prompt before generating.">Prompt for generating image in chat</span>
            <span class="spacer"></span>
            <div class="context-role-group" role="group" aria-label="Role">
              <button v-for="role in roles" :key="role" type="button" class="context-role-button" :class="{ active: state.promptRole === role }" :aria-pressed="state.promptRole === role" @click="setRole(role)">{{ roleLabel(role) }}</button>
            </div>
            <button type="button" class="context-remove" title="Reset to default" aria-label="Reset to default" @click="reset">
              <span class="icon icon-delete" aria-hidden="true"></span>
            </button>
          </div>
          <textarea v-autosize class="context-block-text" :value="state.prompt" rows="3" aria-label="Prompt for generating image in chat" @input="update" @change="save"></textarea>
        </div>
      </article>
    `,
    computed: {
      state() {
        return state;
      },
      roles() {
        return ['system', 'user', 'assistant'];
      }
    },
    methods: {
      roleLabel(role) {
        return role.charAt(0).toUpperCase() + role.slice(1);
      },
      setRole(role) {
        state.promptRole = role;
        savePrompt();
      },
      update(event) {
        state.prompt = event.target.value;
      },
      save() {
        savePrompt();
      },
      reset() {
        state.prompt = DEFAULT_PROMPT;
        state.promptRole = 'system';
        savePrompt();
      }
    }
  };

  const disposers = [
    api.ui.registerActionButton({ id: 'imagegen-chat.button', component: GenerateImageButton, scope: 'last', menu: false, label: 'Generate image', icon: 'icon-imagegen-chat-tab', order: 10 }),
    api.ui.registerAnchor({ anchor: 'context.prompts.after', id: 'imagegen-chat.prompt', component: PromptSection, order: 10 }),
    api.ui.registerSettingsPanel({ extension, component: ProfileSettingsPanel, order: 30 }),
    registerImageTool(),
    api.events.on('chatOpened', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('chatClosed', () => {
      state.available = false;
    }),
    api.events.on('messagesChanged', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
