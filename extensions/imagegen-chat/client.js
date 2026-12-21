import { reactive } from 'vue';
import { DEFAULT_ASPECT_RATIOS, aspectRatioList } from './aspect-ratios.js';

const DEFAULT_PROMPT = 'Describe the current scene as a concise image generation prompt. Focus on the character appearance, pose, expression, clothing, setting, lighting, and mood. Use comma-separated visual phrases. Do not include dialogue, explanations, markdown, or quotation marks.';

const state = reactive({
  profile: '',
  toolProfile: '',
  aspectRatios: [],
  available: false,
  profilesLoading: false,
  profilesError: ''
});

function selectedToolProfile() {
  return state.toolProfile || state.profile;
}

export async function setup(api, extension) {
  const profiles = reactive([]);
  let profilesPromise = null;

  const settingsDraft = await api.settings.define({
    id: extension.id,
    defaults: { profile: '', toolProfile: '', aspectRatios: DEFAULT_ASPECT_RATIOS },
    normalize: value => ({
      profile: typeof value.profile === 'string' ? value.profile : '',
      toolProfile: typeof value.toolProfile === 'string' ? value.toolProfile : '',
      aspectRatios: aspectRatioList(
        typeof value.aspectRatios === 'string' ? value.aspectRatios : DEFAULT_ASPECT_RATIOS
      ).join(', ')
    }),
    fields: [
      {
        path: 'profile',
        label: 'Profile',
        type: 'text',
        emptyLabel: 'Select a profile',
        emptyText: 'No image generation profiles. Create one in Settings > Image generation > Profiles.',
        hint: 'Used by the Generate Image button in the chat composer.',
        loadOptions: async () => {
          await loadProfiles();
          if (state.profilesError) throw new Error(state.profilesError);
          return profileOptions();
        }
      },
      {
        path: 'toolProfile',
        label: 'Tool profile',
        type: 'text',
        emptyLabel: 'Use profile above',
        emptyText: 'No image generation profiles. Create one in Settings > Image generation > Profiles.',
        hint: 'Used by the generate_image tool. Leave empty to use the profile above.',
        loadOptions: async () => {
          await loadProfiles();
          if (state.profilesError) throw new Error(state.profilesError);
          return profileOptions();
        }
      },
      {
        path: 'aspectRatios',
        label: 'Aspect ratio buttons',
        type: 'text',
        placeholder: '16:9, 4:3, 1:1',
        hint: 'Comma-separated ratios offered above the image prompt in the IMG tab. Leave empty to use only the profile resolution.'
      }
    ],
    onApply(value) {
      state.profile = value.profile;
      state.toolProfile = value.toolProfile;
      state.aspectRatios = aspectRatioList(value.aspectRatios);
    }
  });
  state.profile = settingsDraft.applied.profile;
  state.toolProfile = settingsDraft.applied.toolProfile;
  state.aspectRatios = aspectRatioList(settingsDraft.applied.aspectRatios);

  const imagePromptMode = api.context.registerMode({
    mode: 'inspect',
    label: 'Image prompt',
    description: 'Turns the recent chat into an image generation prompt.',
    async build({ messages, targetIndex, instruction, instructionRole } = {}) {
      const index = Number.isInteger(targetIndex) ? targetIndex : (messages?.length || 0) - 1;
      if (index < 0) return null;
      const prompt = api.context.prompt('imagegen-chat.prompt');
      const text = String(instruction ?? prompt.text ?? '').trim();
      if (!text) return null;
      const context = await api.context.forMessage(index, {
        includeTarget: true,
        mode: 'inspect',
        skipStored: true,
        appendPrompt: text,
        appendRole: instructionRole || prompt.role,
        appendCategory: 'image-tab'
      });
      return { ...context, requestType: 'image-prompt' };
    }
  });

  try {
    await api.imagegen.refresh();
  } catch {}

  async function loadProfiles() {
    if (profilesPromise) return profilesPromise;
    profilesPromise = (async () => {
      state.profilesLoading = true;
      state.profilesError = '';
      try {
        await api.imagegen.refresh();
        const available = api.imagegen.profiles()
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
    })();
    try {
      return await profilesPromise;
    } finally {
      profilesPromise = null;
    }
  }

  function profileOptions() {
    return profiles.map(profile => ({ id: profile.name, label: profile.name }));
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
        <button type="button" class="btn btn-danger btn-sm" :disabled="cancelling" @click="cancel">{{ cancelling ? 'Cancelling...' : 'Cancel' }}</button>
      </div>
    `
  };

  function registerImageTool() {
    return api.tools.register({
      id: 'generate_image',
      name: 'generate_image',
      inline: true,
      description: 'Generate an image with the image generation profile configured for this chat and attach it to your reply. Use this when the user asks for a picture or when showing the scene would help. Provide a detailed visual prompt covering subject, appearance, pose, expression, clothing, setting, lighting, framing, and mood. The image is shown to the user automatically, so do not describe it as a link or mention that you are generating it.',
      summary: 'Generate an image and attach it to the reply.',
      inlineExample: '<generate_image>A weathered detective under a flickering streetlamp, rainy noir street, cinematic lighting</generate_image>',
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
        if (!profile) throw new Error('Select an image generation profile in Settings > Image generation > Generation.');
        const prompt = String(args?.prompt ?? '').trim();
        if (!prompt) throw new Error('An image prompt is required.');
        const controller = new AbortController();
        if (context?.callId) imageJobs.set(context.callId, controller);
        const externalSignal = context?.signal;
        const abortFromExternal = () => controller.abort();
        if (externalSignal instanceof AbortSignal) {
          if (externalSignal.aborted) controller.abort();
          else externalSignal.addEventListener('abort', abortFromExternal, { once: true });
        }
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
              height: image.height,
              prompt,
              profile
            }]
          };
        } catch (error) {
          if (error?.name === 'AbortError') {
            return { content: 'Image generation was cancelled by the user.', display: '' };
          }
          throw error;
        } finally {
          if (externalSignal instanceof AbortSignal) externalSignal.removeEventListener('abort', abortFromExternal);
          if (context?.callId) imageJobs.delete(context.callId);
        }
      }
    });
  }

  const GenerateImageButton = {
    template: `
      <button type="button" class="action-btn imagegen-chat-button" :disabled="disabled" title="Generate image" aria-label="Generate image" @click="run">
        <span class="icon icon-tab-imagegen" aria-hidden="true"></span>
      </button>
    `,
    computed: {
      disabled() {
        return !state.available || api.activity.busy.value;
      }
    },
    methods: {
      run() {
        const instruction = api.context.prompt('imagegen-chat.prompt');
        api.ui.openImageTab({
          profile: state.profile,
          instruction: instruction.text,
          instructionRole: instruction.role,
          settingsLabel: 'Image gen - chat',
          promptHint: 'Set the image prompt in the Context builder tab.',
          addToChat: true,
          auto: true,
          contextMode: imagePromptMode
        });
      }
    }
  };

  const disposers = [
    imagePromptMode.dispose,
    api.ui.registerActionButton({ id: 'imagegen-chat.button', component: GenerateImageButton, scope: 'last', menu: false, label: 'Generate image', description: 'Generates an image from the recent chat.', icon: 'icon-tab-imagegen', order: 130, when: () => state.available && api.imagegen.available.value }),
    api.ui.registerImageTabAspectRatios(() => state.aspectRatios),
    api.context.registerPrompt({
      id: 'imagegen-chat.prompt',
      label: 'Prompt for generating image in chat',
      description: 'Prompt used to turn the recent chat into an image prompt before generating.',
      role: 'system',
      text: DEFAULT_PROMPT,
      order: 10
    }),
    api.ui.registerSettingsPanel({ extension, settings: settingsDraft, order: 30, group: 'imagegen', label: 'Generation' }),
    settingsDraft.dispose,
    registerImageTool(),
    api.events.on('chatOpened', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    }),
    api.events.on('chatClosed', () => {
      for (const controller of imageJobs.values()) controller.abort();
      imageJobs.clear();
      state.available = false;
    }),
    api.events.on('generationCanceled', () => {
      for (const controller of imageJobs.values()) controller.abort();
    }),
    api.events.on('messagesChanged', payload => {
      state.available = Array.isArray(payload.messages) && payload.messages.length > 0;
    })
  ];

  return () => {
    for (const dispose of disposers) dispose();
  };
}
