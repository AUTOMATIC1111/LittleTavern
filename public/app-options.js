import { markRaw } from 'vue';
import { api as httpApi } from './http.js';
import { parseMarkdown } from './parser.js';
import { moveItem } from './primitives.js';
import {
  DEFAULT_LIFECYCLE_PROMPTS,
  FIELD_DEFINITIONS,
  ROLE_OPTIONS,
  substitute
} from './context.js';
import { MERGE_ADJACENT_OPTIONS, MERGE_SYSTEM_OPTIONS } from './merge-settings.js';
import { bindApp } from './extension-core/services.js';
import { declaredTabsReady, extensionsReady } from './extension-core/loader.js';
import { emit as emitExtensionEvent } from './extension-core/events.js';
import { actionButtons as registeredActionButtons, avatarProviders } from './extension-core/registry.js';
import { ACTION_PLACEMENTS, CORE_ACTION_BUTTONS, actionButtonEntries as resolveActionButtonEntries, actionButtonLayoutFromRows, actionButtonPlacementOptions as getActionButtonPlacementOptions, buildActionButtonCatalog } from './extension-core/buttons.js';
import { refreshImagegenStatus } from './extension-core/imagegen-status.js';
import { emptyCharacterForm, emptyProviderForm } from './forms.js';
import { isPlainObjectValue, messageImageRecords } from './chat-messages.js';
import {
  messageDate,
  messageDisplayText,
  messageGenerationOf,
  messageIsAssistant,
  messageIsSystem,
  messageIsUser,
  messageReasoningText,
  messageRenderParts,
  messageSpeakerOf
} from './message-view.js';
import { partialInlineToolPreview, visibleInlineToolText } from './inline-tools.js';
import { messageCharacterSpeaker, messageSpeakerSegments, speakerToolSchema, splitTextOnSpeaker } from './group-chat.js';
import { DEFAULT_UI_SETTINGS, FONT_SUBSETS, normalizeUiSettingValues } from './ui-settings-schema.js';
import { CORE_SETTINGS } from './settings.js';
import { setSystemReduceMotion } from './motion-preference.js';
import { createSettingsController, replaceObjectContents } from './settings-controller.js';
import { createGreetingImageStaging } from './greeting-image-staging.js';

import { extensionsMethods, extensionsComputed, extensionsWatch } from './app/extensions.js';
import { providersMethods, providersComputed, providersWatch } from './app/providers.js';
import { imagesMethods, imagesComputed } from './app/images.js';
import { contextMethods, contextComputed, contextWatch } from './app/context.js';
import { settingsMethods, settingsComputed, uiSettingsPayload } from './app/settings.js';
import { tabsMethods, tabsComputed, tabsWatch } from './app/tabs.js';
import { charactersMethods, charactersComputed, charactersWatch } from './app/characters.js';
import { chatMethods, chatComputed, chatWatch, warmChatFonts } from './app/chat.js';
import { generationMethods } from './app/generation.js';
import { filesMethods } from './app/files.js';
import { quickSettingsComputed, quickSettingsMethods } from './app/quick-settings.js';
import { imagegenProfileMethods } from './app/imagegen-profiles.js';
import { templatesMethods, templatesComputed, templatesWatch } from './app/templates.js';
import { shortcutsMethods, shortcutsWatch } from './app/shortcuts.js';
import { prefetchStartup } from './chat-prefetch.js';
import { promptProgress as promptProgressStore } from './prompt-progress.js';

const TOOL_RESULT_COLLAPSE = 4000;

function stripLeadingBlankLines(text) {
  return String(text ?? '').replace(/^(?:[ \t]*\r?\n)+/, '');
}

function actionCatalog(layout) {
  return buildActionButtonCatalog([...CORE_ACTION_BUTTONS, ...registeredActionButtons], layout);
}

function initialSmallScreen() {
  if (typeof window === 'undefined') return false;
  if (typeof window.matchMedia === 'function') return window.matchMedia('(max-width: 900px)').matches;
  return window.innerWidth <= 900;
}

export const appOptions = {
  data() {
    const wide = window.innerWidth > 900;
    const coreSettingsController = markRaw(createSettingsController({
      id: 'core-settings',
      initial: DEFAULT_UI_SETTINGS,
      fields: CORE_SETTINGS,
      normalize: normalizeUiSettingValues,
      save: async value => {
        const data = await httpApi.saveUiSettings(uiSettingsPayload(value));
        return data?.settings;
      }
    }));
    const greetingImageStaging = markRaw(createGreetingImageStaging({
      uploadImage: (characterId, file) => httpApi.uploadCharacterImage(characterId, file),
      deleteImage: (characterId, id) => httpApi.deleteCharacterImage(characterId, id)
    }));
    return {
      loading: true,
      error: '',
      lastErrorMessage: '',
      user: null,
      users: [],
      hiddenProfilesPresent: false,
      allowNewProfiles: false,
      allowNewProfilesDraft: null,
      adminUsers: [],
      adminDeletedUsers: [],
      adminUsersLoaded: false,
      adminUsersError: '',
      adminRoleDrafts: {},
      adminDeletedBusy: '',
      adminPermanentDeleteProfile: null,
      adminPermanentDeleteError: '',
      newUserName: '',
      newUserPassword: '',
      newUserPasswordConfirm: '',
      newUserAddSeraphina: true,
      newUserAddTutorialWisp: true,
      createProfileOpen: false,
      profileLoginOpen: false,
      profileLoginProfileId: '',
      profileLoginOriginalName: '',
      profileLoginOriginalHandle: '',
      profileLoginName: '',
      profileLoginPassword: '',
      profileLoginError: '',
      profileLoginBusy: false,
      profilePasswordDialog: '',
      profileHiddenDraft: null,
      profilePasswordDraft: null,
      profilePasswordCurrent: '',
      profilePasswordNew: '',
      profilePasswordConfirm: '',
      profilePasswordError: '',
      profilePasswordBusy: false,
      characters: [],
      personas: [],
      characterSource: 'active',
      deletedCharacterCount: 0,
      characterSearch: '',
      characterSort: 'updated-desc',
      characterOrderSeed: 1,
      characterPage: 1,
      characterPageCount: 1,
      characterTotal: 0,
      characterAllTotal: 0,
      characterLoadTimer: null,
      characterListToken: 0,
      personaFieldOptions: [
        { id: 'description', label: 'Description' },
        { id: 'personality', label: 'Personality' },
        { id: 'scenario', label: 'Scenario' },
        { id: 'mes_example', label: 'Example messages' },
        { id: 'system_prompt', label: 'System prompt' },
        { id: 'post_history_instructions', label: 'Post-history instructions' }
      ],
      selectedCharacter: null,
      chats: [],
      chatSearch: '',
      chatSearchResults: [],
      chatSearchResultQuery: '',
      chatSearchResultArchived: false,
      chatSearchLoading: false,
      chatSearchSeq: 0,
      chatSearchTimer: null,
      chatsArchiveOpen: false,
      archivedChats: [],
      archivedChatCount: 0,
      archivedChatsLoading: false,
      archivedChatsError: '',
      archivedChatsSeq: 0,
      selectedChat: null,
      chatHeader: null,
      chatRevision: null,
      groupCards: {},
      groupAddMode: false,
      groupAdding: false,
      draftSpeaker: null,
      draftStartSpeaker: null,
      chatWarnings: [],
      pendingDiagnostics: [],
      chatRequestError: null,
      messages: [],
      selectedMessageIndex: null,
      chatSearchTarget: null,
      chatSearchTargetTimer: null,
      messagePreviews: {},
      savedMessages: null,
      logprobChatCache: markRaw(new Map()),
      chatLoading: false,
      chatRevealPending: false,
      chatOpenSeq: 0,
      toolResultExpanded: {},
      followChatEnd: true,
      chatScrollDistance: 0,
      characterCard: null,
      characterAssets: new Map(),
      characterLorebook: null,
      characterLorebookOriginal: null,
      draftMessage: '',
      draftImages: [],
      composerDragOver: false,
      isGenerating: false,
      sendingMessage: false,
      streamingText: '',
      streamingReasoning: '',
      streamingParts: [],
      streamingHasContent: false,
      streamingSettled: false,
      draftReasoningOpen: false,
      draftReasoningOverride: false,
      swipeTargetIndex: null,
      draftStartedAt: null,
      generationStartedAt: null,
      generationController: null,
      chatConflict: null,
      conflictSaving: false,
      openReasoning: [],
      chatPanelOpen: wide,
      sidebarTab: 'chats',
      sidebarTabReturn: '',
      panelStateSettled: false,
      characterPanelOpen: wide,
      personaPanelOpen: false,
      toastPanelOpen: false,
      rightExtensionPanelId: '',
      rightPanelReturn: '',
      sidebarAnchor: null,
      panelMenuOpen: false,
      tabsCanScrollLeft: false,
      tabsCanScrollRight: false,
      portraitOpen: true,
      portraitTarget: 'character',
      portraitSpeaker: null,
      smallScreen: initialSmallScreen(),
      wasSmall: !wide,
      characterModalOpen: false,
      characterSaving: false,
      characterError: '',
      cardImporting: false,
      fileDragActive: false,
      fileImporting: false,
      fileDropCleanup: null,
      importHandlerCleanup: null,
      dropZoneLabel: '',
      avatarPendingFile: null,
      avatarPendingUrl: '',
      avatarRemovePending: false,
      avatarError: '',
      characterAvatarCrop: null,
      characterAvatarCropOriginal: null,
      avatarDrag: null,
      avatarPinch: null,
      avatarCropSuppressClick: false,
      avatarDragOver: false,
      imageSizes: {},
      newCharacterName: '',
      characterEditId: null,
      characterEditForm: emptyCharacterForm(),
      characterEditOriginal: null,
      greetingImageStaging,
      characterEditError: '',
      characterEditSaving: false,
      characterEditLoading: false,
      characterExporting: false,
      characterExportFormat: 'png',
      characterEditTab: 'main',
      characterGreetingIndex: 0,
      characterGreetingEditing: false,
      characterCreatorNotesEditing: false,
      characterTokenCounts: {},
      characterTokenPending: {},
      characterTokenProvider: null,
      characterTokenTimer: null,
      characterTokenRun: 0,
      referencePickMode: '',
      referencePickCharacterOnly: false,
      referencePickExcludeId: '',
      referencePickCharacter: null,
      referenceChats: [],
      referenceChatsLoading: false,
      referenceChatsError: '',
      referenceChatToken: 0,
      referencePickResolve: null,
      referencePickPrevious: null,
      activeTab: 'chat',
      temporaryTab: null,
      temporaryTabPrevious: 'chat',
      imageDialogOpen: false,
      imageDialogSrc: '',
      imageDialogAlt: '',
      persistedImages: new Map(),
      serverImages: new Set(),
      remoteImageMetadata: {},
      remoteImageCleanup: null,
      backends: [],
      backendsLoaded: false,
      providers: [],
      providerRoutes: {},
      providersLoaded: false,
      requestTypes: [],
      requestTypesLoaded: false,
      visionSupported: false,
      visionSupportLoaded: false,
      visionSupportLoading: false,
      activeProviderId: null,
      providerOriginalId: null,
      connectionControllers: new Map(),
      connectionFormController: null,
      connectionNewController: null,
      connectionFallbackForm: emptyProviderForm(),
      connectionParameterInvalid: {},
      providerContextOpen: false,
      providerParametersOpen: false,
      instructTemplates: [],
      instructTemplatesLoaded: false,
      instructTemplateError: '',
      instructTemplateDraft: null,
      instructTemplateBaseline: '',
      instructTemplateOriginalId: '',
      instructTemplateSelectedId: '',
      instructTemplateActiveId: '',
      instructTemplatePreview: null,
      instructTemplatePreviewError: '',
      instructTemplateProbeInfo: null,
      instructTemplateSaving: false,
      instructTemplateProbing: false,
      instructTemplatePreviewTimer: null,
      instructTemplateAutoProviderKey: '',
      instructTemplateAutoModel: '',
      providerApiKeyDirty: false,
      providerApiKeyCommitted: false,
      providerApiKeyLastCommitted: '',
      providerApiKeyVersion: 0,
      providerSaving: false,
      providerError: '',
      providerTesting: false,
      providerTestResult: null,
      providerTestError: '',
      extensionsList: [],
      extensionsDraft: {},
      extensionsError: '',
      extensionsSaving: false,
      toolsDraft: {},
      toolGroupsDraft: {},
      toolDetailsOpen: {},
      toolOverrides: {},
      toolOverridesCharacterId: null,
      toolSelectionOptions: [
        { id: 1, label: 'Enabled', icon: 'icon-tool-enabled' },
        { id: 2, label: 'Enabled for character', icon: 'icon-tool-enabled-character' },
        { id: 3, label: 'Disabled for character', icon: 'icon-tool-disabled-character' },
        { id: 4, label: 'Disabled', icon: 'icon-tool-disabled' }
      ],
      toolsLoaded: false,
      toolsError: '',
      settingsCategory: 'interface',
      settingsGroups: [
        { id: 'main', label: 'Main app' },
        { id: 'imagegen', label: 'Image generation' },
        { id: 'extensions', label: 'Extensions' }
      ],
      settingsCategories: [
        { id: 'interface', group: 'main', label: 'User interface', keywords: 'appearance ui font scale custom css window color quote italic portrait full-size image character tabs chat token tokens count counting approximate backend use backend char character editor' },
        { id: 'profile', group: 'main', label: 'Profile', keywords: 'profile account password lock login security session user hide hidden exclude list other username admin role roles create creation allow new profiles' },
        { id: 'fonts', group: 'main', label: 'Fonts', keywords: 'fonts font subsets subsets replacement override typeface writing systems latin cyrillic runic' },
        { id: 'chat', group: 'main', label: 'Chat', keywords: 'chat history auto load last message images chat width html render reasoning show stream streaming always hidden text styles formatted text color background monospace italic bold backticked code strikethrough quoted' },
        { id: 'chats', group: 'main', label: 'Chats', keywords: 'chats chat search message messages whole history last excerpt archive archived delete older than retention days cleanup' },
        { id: 'buttons', group: 'main', label: 'Buttons', keywords: 'buttons message hover hide actions placement layout drag order dropdown chatbox menu overflow max limit' },
        { id: 'tabs', group: 'main', label: 'Tabs', keywords: 'tabs top tabs topbar left right middle dropdown hide hidden order layout mobile logout overflow' },
        { id: 'shortcuts', group: 'main', label: 'Shortcuts', keywords: 'shortcuts keyboard keys keybindings bindings hotkeys rebind record combination' },
        { id: 'characters', group: 'main', label: 'Characters', keywords: 'characters character list page size paging per page notes html preview render' },
        { id: 'card-import', group: 'main', label: 'Card import', keywords: 'card cards import archive media image images assets unused discard keep limits max size count' },
        { id: 'card-export', group: 'main', label: 'Card export', keywords: 'card cards export spec version v2 v3 ccv2 ccv3 character png json charx archive greeting images inline strip risu tags avatar prefix zip' },
        { id: 'context', group: 'main', label: 'Context', keywords: 'context merge system role sections prompt builder lorebook lorebooks cache protection disruptive positioning depth insertion reasoning send back tokens' },
        { id: 'tools', group: 'main', label: 'Tools', keywords: 'tools tool calling function calls inline macros fallbacks' },
        { id: 'routing', group: 'main', label: 'Model routing', keywords: 'model routing request types connections connection override auxiliary' },
        { id: 'toast', group: 'main', label: 'Toast', keywords: 'toast toasts notification notifications error info animation duration speed' },
        { id: 'imagegen-connections', group: 'imagegen', label: 'Connections', keywords: 'image generation imagegen images connections backends provider checkpoint api url' },
        { id: 'imagegen', group: 'imagegen', label: 'Profiles', keywords: 'image generation imagegen images profiles connection checkpoint sampler diffusion' }
      ],
      fontSubsetOptions: FONT_SUBSETS,
      requiredFontSubsets: [],
      fontFamilies: [],
      textStyleRows: [
        { key: 'plain', label: 'Plain' },
        { key: 'quoted', label: 'Quoted' },
        { key: 'italic', label: 'Italic' },
        { key: 'bold', label: 'Bold' },
        { key: 'code', label: 'Backticked' },
        { key: 'strikethrough', label: 'Strikethrough' }
      ],
      textStyleSwatches: [
        '#000000',
        '#111111',
        '#1a1a1a',
        '#262626',
        '#3a3a3a',
        '#555555',
        '#777777',
        '#999999',
        '#c4c4c4',
        '#ffffff',
        '#ea8686',
        '#eac286',
        '#d6ea86',
        '#9aea86',
        '#86eaae',
        '#86eaea',
        '#86aeea',
        '#9a86ea',
        '#d686ea',
        '#ea86c2',
        '#df4949',
        '#dfa349',
        '#c1df49',
        '#67df49',
        '#49df85',
        '#49dfdf',
        '#4985df',
        '#6749df',
        '#c149df',
        '#df49a3',
        '#c72323',
        '#c78623',
        '#a7c723',
        '#44c723',
        '#23c765',
        '#23c7c7',
        '#2365c7',
        '#4423c7',
        '#a723c7',
        '#c72386',
        '#931a1a',
        '#93631a',
        '#7b931a',
        '#32931a',
        '#1a934b',
        '#1a9393',
        '#1a4b93',
        '#321a93',
        '#7b1a93',
        '#931a63',
        '#681212',
        '#684612',
        '#576812',
        '#236812',
        '#126835',
        '#126868',
        '#123568',
        '#231268',
        '#571268',
        '#681246'
      ],
      textStylePicker: null,
      settingsSaving: false,
      archivedCleanupCount: 0,
      archivedCleanupSeq: 0,
      fontCacheBusy: false,
      coreSettingsController,
      activeToasts: [],
      toastHistory: [],
      toastSeq: 0,
      uiSettingsError: '',
      systemReduceMotion: false,
      freezeActive: false,
      motionQuery: null,
      contextDoc: null,
      contextBaseline: null,
      contextLoadPromise: null,
      contextLoadFailed: false,
      contexts: [],
      contextActive: '',
      contextOriginalName: '',
      contextNameDraft: '',
      contextError: '',
      contextSaving: false,
      contextBlockOpen: {},
      contextPromptAutoOn: {},
      contextBuilderTab: 'layout',
      contextPreview: null,
      contextPreviewMode: 'core.generation',
      contextPreviewLoading: false,
      contextPreviewError: '',
      contextPreviewSeq: 0,
      contextPreviewTimer: 0,
      chatboxMenuOpen: false,
      messageMenuIndex: null,
      contextFields: FIELD_DEFINITIONS,
      mergeAdjacentOptions: MERGE_ADJACENT_OPTIONS,
      mergeSystemOptions: MERGE_SYSTEM_OPTIONS,
      contextRoleOptions: ROLE_OPTIONS,
      contextPromptDefinitions: DEFAULT_LIFECYCLE_PROMPTS
    };
  },
  provide() {
    return {
      quickPinController: {
        isPinned: id => this.isQuickPinned(id),
        toggle: id => this.toggleQuickPinned(id)
      }
    };
  },
  computed: {
    ...extensionsComputed,
    ...providersComputed,
    ...imagesComputed,
    ...contextComputed,
    ...settingsComputed,
    ...tabsComputed,
    ...templatesComputed,
    ...quickSettingsComputed,
    ...charactersComputed,
    ...chatComputed,
    uiSettings: {
      get() {
        return this.coreSettingsController.applied;
      },
      set(value) {
        this.coreSettingsController.replaceAll(value);
      }
    },
    settingsDraft: {
      get() {
        return this.coreSettingsController.draft;
      },
      set(value) {
        replaceObjectContents(this.coreSettingsController.draft, JSON.parse(JSON.stringify(value ?? {})));
      }
    },
    settingsBaseline() {
      return this.coreSettingsController.baseline;
    },
    promptProgress() {
      return promptProgressStore.current;
    },
    promptProgressVisible() {
      return this.uiSettings?.prefillProgress !== 'off' && this.promptProgress?.shown === true;
    },
    actionButtonCatalog() {
      return actionCatalog(this.uiSettings.actionButtons);
    },
    settingsActionButtonCatalog() {
      return actionCatalog(this.settingsDraft?.actionButtons || this.uiSettings.actionButtons);
    },
    settingsBaselineActionButtonCatalog() {
      return actionCatalog(this.settingsBaseline?.actionButtons || this.uiSettings.actionButtons);
    },
    profileLoginTitle() {
      const name = this.profileLoginName.trim();
      if (name) return `Log in as ${name}`;
      return this.profileLoginProfileId ? 'Log in' : 'Other user';
    },
    profileUsersSorted() {
      const loginTime = profile => {
        const time = Date.parse(profile.lastLoginAt || profile.createdAt || '');
        return Number.isNaN(time) ? 0 : time;
      };
      return this.users
        .filter(profile => !profile.hiddenFromLogin)
        .sort((left, right) => loginTime(right) - loginTime(left));
    },
    hasHiddenProfiles() {
      return this.hiddenProfilesPresent === true || this.users.some(profile => profile.hiddenFromLogin === true);
    },
    mobilePanelOpen() {
      return Boolean(this.chatPanelOpen || this.characterPanelOpen || this.personaPanelOpen || this.toastPanelOpen || this.rightExtensionPanelId);
    },
    panelMenuPanelOpen() {
      const leftPanel = this.chatPanelOpen && this.sidebarTab !== 'chats';
      const dropdownPanel = this.dropdownTabs.some(tab => this.topbarTabActive(tab));
      const stalePanel = (this.rightExtensionPanelId && !this.topbarAvailableTabIds.has(this.rightExtensionPanelId))
        || (this.toastPanelOpen && !this.topbarAvailableTabIds.has('toasts'))
        || (this.personaPanelOpen && !this.topbarAvailableTabIds.has('personas'));
      return Boolean(leftPanel || dropdownPanel || stalePanel);
    },
    composerActionContext() {
      const index = this.messages.length - 1;
      return { index, message: index >= 0 ? this.messages[index] : null };
    },
    composerActionEntries() {
      const context = this.composerActionContext;
      const visible = item => this.actionButtonItemVisible(item, context.message, context.index, 'chatbox');
      return resolveActionButtonEntries(this.actionButtonCatalog, 'chatbox', 'chatboxMenu', visible, this.uiSettings.chatboxMaxButtons);
    },
  },

  watch: {
    ...extensionsWatch,
    ...providersWatch,
    ...contextWatch,
    ...charactersWatch,
    ...chatWatch,
    ...templatesWatch,
    ...shortcutsWatch,
    ...tabsWatch,
    activeTab(value, previous) {
      if (value === 'templates') this.loadInstructTemplates();
      if (value === 'context-builder' && this.contextBuilderTab === 'preview') this.refreshContextPreview();
      emitExtensionEvent('tabChanged', { tab: value, previousTab: previous });
    },
    chatPanelOpen: {
      flush: 'sync',
      handler(value) {
        if (value) this.moveSidebarAnchorTo('right');
      }
    },
    rightPanelOpenId: {
      flush: 'sync',
      handler(value) {
        if (value) this.moveSidebarAnchorTo('left');
      }
    },
    portraitVisible: {
      flush: 'sync',
      handler(value) {
        if (value) this.moveSidebarAnchorTo('right');
      }
    },
    'uiSettings.fontScale'() {
      this.scheduleTabsScrollState();
    },
    temporaryTab() {
      this.scheduleTabsScrollState();
    },
    draftMessage(value) {
      emitExtensionEvent('composerChanged', { text: String(value ?? '') });
      this.saveChatDraft(value);
    }
  },
  beforeCreate() {
    bindApp(this);
  },
  async mounted() {
    window.addEventListener('keydown', this.handleKeydown);
    window.addEventListener('resize', this.handleResize);
    document.addEventListener('click', this.handleDocumentClick);
    this.setupFileDrop();
    this.remoteImageCleanup = this.trackRemoteImageMetadata();
    this.smallScreen = this.isSmallScreen();
    this.bindCoreSettingsController();
    this.motionQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
    this.motionQueryListener = () => this.applyMotionPreference();
    this.motionQuery?.addEventListener?.('change', this.motionQueryListener);
    this.systemReduceMotion = Boolean(this.motionQuery?.matches);
    setSystemReduceMotion(this.systemReduceMotion);
    refreshImagegenStatus().catch(() => {});
    await this.refreshSession();
    this.scheduleTabsScrollState();
  },
  async beforeUnmount() {
    window.removeEventListener('keydown', this.handleKeydown);
    window.removeEventListener('resize', this.handleResize);
    document.removeEventListener('click', this.handleDocumentClick);
    this.fileDropCleanup?.();
    this.importHandlerCleanup?.();
    this.remoteImageCleanup?.();
    this.motionQuery?.removeEventListener?.('change', this.motionQueryListener);
    this.coreSettingsController?.dispose();
    if (this.characterLoadTimer) clearTimeout(this.characterLoadTimer);
    if (this.instructTemplatePreviewTimer) clearTimeout(this.instructTemplatePreviewTimer);
    if (this.contextPreviewTimer) clearTimeout(this.contextPreviewTimer);
    await this.flushConnectionControllers();
    this.clearPendingAvatarUpload();
    this.greetingImageStaging.release();
  },
  methods: {
    ...extensionsMethods,
    ...providersMethods,
    ...imagesMethods,
    ...contextMethods,
    ...settingsMethods,
    ...templatesMethods,
    ...charactersMethods,
    ...chatMethods,
    ...generationMethods,
    ...filesMethods,
    ...quickSettingsMethods,
    ...imagegenProfileMethods,
    ...shortcutsMethods,
    ...tabsMethods,
    isSmallScreen() {
      return window.matchMedia('(max-width: 900px)').matches;
    },
    resizeAutosizeTextareas() {
      const elements = this.$el?.querySelectorAll('textarea.auto-grow') ?? [];
      for (const element of elements) {
        if (typeof element.autosize === 'function') element.autosize();
      }
    },
    updateTabsScrollState() {
      const element = this.$refs.tabsEl;
      if (!element) {
        this.tabsCanScrollLeft = false;
        this.tabsCanScrollRight = false;
        return;
      }
      const max = element.scrollWidth - element.clientWidth;
      this.tabsCanScrollLeft = element.scrollLeft > 1;
      this.tabsCanScrollRight = max > 1 && element.scrollLeft < max - 1;
    },
    scheduleTabsScrollState() {
      this.$nextTick(() => this.updateTabsScrollState());
    },
    onTabsScroll() {
      this.updateTabsScrollState();
    },
    handleResize() {
      this.scheduleTabsScrollState();
      const small = this.isSmallScreen();
      this.smallScreen = small;
      if (!small) this.panelMenuOpen = false;
      if (small === this.wasSmall) return;
      this.wasSmall = small;
      if (small) {
        this.chatPanelOpen = false;
        this.characterPanelOpen = false;
        this.personaPanelOpen = false;
        this.toastPanelOpen = false;
        this.rightExtensionPanelId = '';
        return;
      }
      this.chatPanelOpen = true;
      if (!this.characterPanelOpen && !this.personaPanelOpen && !this.toastPanelOpen && !this.rightExtensionPanelId) this.characterPanelOpen = true;
    },
    actionButtonItemVisible(item, message, index, area) {
      if (item.core) return item.always === true || (index >= 0 && index === this.lastCharacterMessageIndex);
      if (!item.when) return true;
      try {
        return Boolean(item.when({ message, index, area }));
      } catch (error) {
        console.error(`Action button check failed for ${item.id}`, error);
        return false;
      }
    },
    messageActionEntries(message, index) {
      const visible = item => this.actionButtonItemVisible(item, message, index, 'message');
      return resolveActionButtonEntries(this.actionButtonCatalog, 'message', 'messageMenu', visible, this.uiSettings.messageMaxButtons);
    },
    actionButtonPlacementOptions(item) {
      return getActionButtonPlacementOptions(item);
    },
    setActionButtonPlacement(item, placement) {
      if (item.kind === 'dropdown' || placement === 'chatboxMenu' || placement === 'messageMenu' || !ACTION_PLACEMENTS.has(placement)) return;
      const rows = this.settingsActionButtonCatalog.map(row => ({
        ...row,
        placement: row.id === item.id ? placement : row.placement
      }));
      this.settingsDraft = { ...this.settingsDraft, actionButtons: actionButtonLayoutFromRows(rows) };
    },
    settingsActionButtonChanged(item) {
      const current = this.settingsActionButtonCatalog.findIndex(row => row.id === item.id);
      const baselineIndex = this.settingsBaselineActionButtonCatalog.findIndex(row => row.id === item.id);
      const baseline = this.settingsBaselineActionButtonCatalog.find(row => row.id === item.id);
      return current !== baselineIndex || !baseline || baseline.placement !== item.placement;
    },
    reorderActionButtons({ from, to }) {
      const rows = [...this.settingsActionButtonCatalog];
      moveItem(rows, from, to);
      this.settingsDraft = { ...this.settingsDraft, actionButtons: actionButtonLayoutFromRows(rows) };
    },
    toggleChatboxMenu() {
      this.chatboxMenuOpen = !this.chatboxMenuOpen;
      this.messageMenuIndex = null;
    },
    toggleMessageMenu(index) {
      this.messageMenuIndex = this.messageMenuIndex === index ? null : index;
      this.chatboxMenuOpen = false;
    },
    closeActionMenus() {
      this.chatboxMenuOpen = false;
      this.messageMenuIndex = null;
    },
    triggerDropdownAction(event) {
      const button = event.currentTarget?.parentElement?.querySelector('button');
      if (button && !button.disabled) button.click();
    },
    handleDocumentClick(event) {
      if (!event.target?.closest?.('.action-dropdown')) this.closeActionMenus();
      if (this.panelMenuOpen && !event.target?.closest?.('.topbar-panel-menu, .topbar-menu-toggle')) this.closePanelMenu();
    },
    handleKeydown(event) {
      if (event.key === 'Escape') {
        if (this.panelMenuOpen) {
          this.closePanelMenu();
          return;
        }
        if (this.characterModalOpen) {
          this.closeCharacterModal();
          return;
        }
        if (this.profilePasswordDialog) {
          this.closeProfilePasswordDialog();
          return;
        }
        if (this.profileLoginOpen) {
          this.closeProfileLogin();
          return;
        }
        if (this.createProfileOpen) {
          this.closeCreateProfile();
          return;
        }
        if (this.groupAddMode) {
          this.groupAddMode = false;
          return;
        }
      }
      if (this.handleShortcutKeydown(event)) event.preventDefault();
    },
    markdownAssetImageResolver(images, sourceForImage, options = {}) {
      const {
        disabled = false,
        openControl = true,
        fallbackAssets = null,
        fallbackSource = null
      } = options;
      const map = new Map();
      for (const image of Array.isArray(images) ? images : []) {
        if (typeof image?.assetUri === 'string' && image.assetUri) map.set(image.assetUri, image);
      }
      const fallback = fallbackAssets instanceof Map && fallbackAssets.size > 0 ? fallbackAssets : null;
      if (map.size === 0 && !fallback) return null;
      return assetUri => {
        const image = map.get(assetUri);
        if (image) {
          const src = sourceForImage(image);
          if (!src) return null;
          return {
            src,
            fullsize: image.fullsize === true,
            modelVisible: image.modelVisible === true,
            modelControl: this.visionSupported === true,
            openControl,
            disabled
          };
        }
        const asset = fallback?.get(assetUri);
        if (!asset) return null;
        const src = typeof fallbackSource === 'function' ? fallbackSource(asset) : '';
        if (!src) return null;
        return { src, static: true };
      };
    },
    messageAssetImageResolver(message) {
      return this.markdownAssetImageResolver(
        messageImageRecords(message),
        image => this.messageImageSrc(image),
        {
          disabled: this.messageImageActionsDisabled(),
          fallbackAssets: this.characterAssets,
          fallbackSource: image => this.characterAssetImageSrc(image)
        }
      );
    },
    renderMarkdown(text, options = {}) {
      return parseMarkdown(text, {
        images: this.uiSettings.allowImages,
        html: this.uiSettings.renderChatHtml,
        imageMetadata: this.remoteImageMetadata,
        resolveAssetImage: options.resolveAssetImage || null
      });
    },
    substituteNames(text, message = null) {
      const groupNames = this.isGroupChat
        ? this.groupParticipants.map(participant => participant.name).filter(Boolean)
        : [];
      let characterName = this.selectedCharacter?.name || 'Character';
      if (message && !messageIsUser(message)) {
        const speaker = messageSpeakerOf(message);
        if (speaker?.name) characterName = speaker.name;
      }
      return substitute(text, characterName, this.activeUserName, null, groupNames);
    },
    renderMessage(message, streaming = false) {
      const raw = this.canonicalMessageDisplayParts(message).filter(part => part?.type === 'text').map(part => part.text).join('');
      const text = this.substituteNames(raw, message);
      const visible = messageIsUser(message) ? text : visibleInlineToolText(text, this.inlineTools, { final: !streaming });
      return this.renderMarkdown(stripLeadingBlankLines(visible), {
        resolveAssetImage: this.messageAssetImageResolver(message)
      });
    },
    messageImageActionsDisabled() {
      return Boolean(this.isGenerating || this.extensionBusy || this.chatLoading || this.chatConflict);
    },
    renderPartText(part, streaming = false, message = null) {
      const text = visibleInlineToolText(this.substituteNames(part?.text ?? '', message), this.inlineTools, { final: !streaming });
      return this.renderMarkdown(stripLeadingBlankLines(text), {
        resolveAssetImage: message ? this.messageAssetImageResolver(message) : null
      });
    },
    toolResultKey(index, part, partIndex) {
      return `${index}:${part?.streamingIndex ?? partIndex}`;
    },
    toolResultText(part) {
      return String(part?.display || part?.result || part?.error || '');
    },
    toolResultLong(part) {
      return this.toolResultText(part).length > TOOL_RESULT_COLLAPSE;
    },
    toolResultOpen(index, part, partIndex) {
      return this.toolResultExpanded[this.toolResultKey(index, part, partIndex)] === true;
    },
    toolResultShown(part, index, partIndex) {
      const text = this.toolResultText(part);
      if (text.length <= TOOL_RESULT_COLLAPSE || this.toolResultOpen(index, part, partIndex)) return text;
      return '';
    },
    toolResultToggleLabel(part, index, partIndex) {
      if (this.toolResultOpen(index, part, partIndex)) return 'Show less';
      const size = this.toolResultText(part).length;
      return size >= 1024 ? `Show ${Math.round(size / 1024)} KB` : `Show ${size} chars`;
    },
    toggleToolResult(index, part, partIndex) {
      const key = this.toolResultKey(index, part, partIndex);
      if (this.toolResultExpanded[key] === true) delete this.toolResultExpanded[key];
      else this.toolResultExpanded[key] = true;
    },
    renderReasoning(message) {
      return this.renderMarkdown(this.substituteNames(this.messageReasoning(message), message), {
        resolveAssetImage: this.messageAssetImageResolver(message)
      });
    },
    messageReasoning(message) {
      return messageReasoningText(message);
    },
    messageDate(message) {
      return messageDate(message);
    },
    messageSwipeIndex(message) {
      const index = Array.isArray(message?.swipes) ? message.swipes.findIndex(swipe => swipe.id === message.activeSwipeId) : -1;
      return index < 0 ? 0 : index;
    },
    messageSwipeNumber(message) {
      return this.messageSwipeIndex(message) + 1;
    },
    messageSwipeLabel(message) {
      return `${this.messageSwipeNumber(message)} of ${Array.isArray(message?.swipes) ? message.swipes.length : 0}`;
    },
    messageParts(message) {
      return messageRenderParts(message);
    },
    inlineFlowSkipped(part, message, index) {
      if (!part || part.type !== 'tool') return false;
      if (part.partial === true && this.inlineDisplayTool(part)) return true;
      if (this.inlineDisplayComponent(part, message, index)) return false;
      if (Array.isArray(part.images) && part.images.length > 0) return false;
      if (Array.isArray(part.imageIds) && part.imageIds.length > 0) return false;
      if (part.pending === true && this.resolveToolBody(part, message, index)) return false;
      const tool = this.availableTools.find(item => item.name === part.name);
      if (part.hidden === true || !tool || tool.hidden === true) return true;
      if (tool.stripFromDisplay === true && !tool.component) {
        return !this.resolveToolBody(part, message, index);
      }
      return false;
    },
    inlineDisplayRows(parts, message, index) {
      const list = Array.isArray(parts) ? parts : [];
      const rows = [];
      const isText = part => part?.type === 'text';
      const isFlow = part => isText(part) || Boolean(this.inlineDisplayComponent(part, message, index));
      const skipped = part => this.inlineFlowSkipped(part, message, index);
      let cursor = 0;
      while (cursor < list.length) {
        if (skipped(list[cursor])) {
          cursor += 1;
          continue;
        }
        const start = cursor;
        if (isFlow(list[cursor])) {
          let end = cursor;
          let hasInline = false;
          const items = [];
          while (end < list.length) {
            const current = list[end];
            if (skipped(current)) {
              end += 1;
              continue;
            }
            if (!isFlow(current)) break;
            if (!isText(current)) hasInline = true;
            items.push({
              part: current,
              partIndex: current?.displayIndex ?? current?.streamingIndex ?? end
            });
            end += 1;
          }
          if (hasInline) {
            rows.push({ type: 'flow', key: `flow-${start}`, items });
            cursor = end;
            continue;
          }
        }
        const part = list[cursor];
        rows.push({
          type: 'part',
          key: `part-${cursor}`,
          part,
          partIndex: part?.displayIndex ?? part?.streamingIndex ?? cursor
        });
        cursor += 1;
      }
      return rows;
    },
    toolPartHidden(part) {
      if (!part || part.type !== 'tool') return false;
      if (part.hidden === true) return true;
      const tool = this.availableTools.find(item => item.name === part.name);
      if (!tool) return true;
      return tool.hidden === true;
    },
    inlineToolPartShowsContent(part) {
      if (!part || part.type !== 'tool' || part.inline !== true) return true;
      const tool = this.availableTools.find(item => item.name === part.name);
      const strippedEmpty = Boolean(tool && tool.stripFromDisplay === true && !tool.component);
      const hidden = part.hidden === true || !tool || tool.hidden === true || strippedEmpty;
      if (!hidden) return true;
      if (part.error) return true;
      if (Array.isArray(part.images) && part.images.length > 0) return true;
      if (Array.isArray(part.imageIds) && part.imageIds.length > 0) return true;
      return Boolean(tool && tool.component);
    },
    canonicalMessageDisplayParts(message) {
      const projected = messageRenderParts(message) || [];
      const messageIndex = Array.isArray(this.messages) ? this.messages.indexOf(message) : -1;
      const output = [];
      const pushText = text => {
        if (!text) return;
        const last = output[output.length - 1];
        if (last && last.type === 'text') {
          last.text += text;
          return;
        }
        output.push({ type: 'text', text });
      };
      let trimLeading = true;
      projected.forEach((part, index) => {
        if (part?.type === 'text') {
          const preview = partialInlineToolPreview(part.text, this.inlineTools);
          const visibleText = preview
            ? visibleInlineToolText(part.text, this.inlineTools, { final: false })
            : part.text;
          for (const piece of splitTextOnSpeaker(visibleText)) {
            if (piece.type === 'tool') {
              output.push({
                ...piece,
                hidden: true,
                displayIndex: index
              });
              continue;
            }
            const text = piece.text;
            if (trimLeading) {
              const source = String(text ?? '');
              const trimmed = source.replace(/^(?:[ \t]*\r?\n)+/, '');
              if (!trimmed) continue;
              pushText(trimmed);
              trimLeading = false;
              continue;
            }
            pushText(text);
          }
          if (preview) {
            output.push({ ...preview.part, displayIndex: index });
            trimLeading = false;
          }
          return;
        }
        if (part?.type === 'tool' && part.inline === true) {
          const speaker = part.name === 'speaker';
          if (!speaker && !this.inlineToolPartShowsContent(part)) return;
          output.push({ ...part, displayIndex: index });
          if (!part.hidden) trimLeading = false;
          return;
        }
        if (part?.type === 'reasoning') {
          if (messageIndex < 0 || this.isReasoningOpen(messageIndex)) {
            output.push({ ...part, displayIndex: index });
          }
          return;
        }
        output.push({ ...part, displayIndex: index });
        trimLeading = false;
      });
      return output;
    },
    messageDisplayParts(message) {
      return this.canonicalMessageDisplayParts(message);
    },
    messageSpeakerEntry(index) {
      return this.messageSpeakerChain[index] || null;
    },
    messageRenderSegments(message, index) {
      if (this.swipeTargetIndex === index) return this.streamingSpeakerSegments;
      return this.messageSegments(message, index);
    },
    messageSegments(message, index) {
      if (!message || messageIsUser(message) || messageIsSystem(message)) {
        return [{ speaker: null, parts: null, message, isLast: true }];
      }
      if (this.resolveMessageBody(message, index)) {
        if (!this.isGroupChat) return [{ speaker: null, parts: null, message, isLast: true }];
        const bodyEntry = this.messageSpeakerEntry(index);
        return [{
          speaker: this.speakerInfo(bodyEntry?.first || bodyEntry?.start || this.groupParticipants[0] || null),
          parts: null,
          message,
          isLast: true
        }];
      }
      const display = this.messageDisplayParts(message) || [];
      const parts = display.length > 0 ? display : splitTextOnSpeaker(messageDisplayText(message));
      if (!this.isGroupChat && !parts.some(part => part?.type === 'tool' && part.name === 'speaker')) {
        return [{ speaker: null, parts: null, message, isLast: true }];
      }
      const entry = this.isGroupChat ? this.messageSpeakerEntry(index) : null;
      const initialSpeaker = this.isGroupChat
        ? (entry?.first || entry?.start || this.groupParticipants[0] || null)
        : (this.groupParticipants[0] || null);
      const segments = messageSpeakerSegments(message, {
        parts,
        participants: this.groupParticipants,
        initialSpeaker,
        userSpeaker: this.userSpeaker,
        characterSpeaker: messageCharacterSpeaker(message, this.groupParticipants, initialSpeaker)
      });
      return segments.map((segment, segmentIndex) => ({
        speaker: this.speakerInfo(segment.speaker),
        parts: segment.parts,
        isLast: segmentIndex === segments.length - 1,
        message
      }));
    },
    extensionAvatarUrl(context) {
      for (const provider of avatarProviders) {
        try {
          const url = provider(context);
          if (typeof url === 'string' && url) return url;
        } catch (error) {
          console.error('Extension avatar provider failed', error);
        }
      }
      return null;
    },
    segmentAvatarUrl(segment, index) {
      if (!segment) return null;
      if (segment.speaker?.user === true) return segment.speaker.avatarUrl || this.openChatPersona?.avatarUrl || null;
      const characterId = segment.speaker
        ? (segment.speaker.id || null)
        : (this.isGroupChat ? null : this.openChatCharacter?.id);
      const override = this.extensionAvatarUrl({
        segment,
        message: segment.message || null,
        speaker: segment.speaker || null,
        characterId,
        index
      });
      if (override) return override;
      if (segment.speaker) return segment.speaker.avatarUrl;
      if (this.isUserMessage(segment.message)) return this.userMessageAvatar(segment.message);
      return null;
    },
    segmentHasAvatar(segment, index) {
      return Boolean(this.segmentAvatarUrl(segment, index));
    },
    segmentName(segment) {
      if (!segment) return '';
      if (segment.speaker) return segment.speaker.name;
      return this.messageName(segment.message);
    },
    segmentIsUser(segment) {
      return segment?.speaker?.user === true || this.isUserMessage(segment?.message);
    },
    segmentIsPrimary(segment) {
      return Boolean(segment?.speaker && segment.speaker.user !== true && segment.speaker.id === this.openChatCharacter?.id);
    },
    firstTextPartIndex(message) {
      const parts = this.messageParts(message);
      if (!parts) return -1;
      return parts.findIndex(part => part.type === 'text');
    },
    toolArgumentsText(part) {
      const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
      if (!raw) return '';
      try {
        const parsed = JSON.parse(raw);
        if (isPlainObjectValue(parsed)) {
          return Object.entries(parsed)
            .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
            .join(', ');
        }
      } catch {}
      return raw;
    },
    messageNumber(index) {
      return String(index + 1).padStart(3, '0');
    },
    messageDuration(message) {
      const swipe = Array.isArray(message?.swipes)
        ? (message.swipes.find(item => item.id === message.activeSwipeId) || message.swipes[0])
        : null;
      if (!swipe?.startedAt || !swipe?.finishedAt) return '';
      const start = new Date(swipe.startedAt).getTime();
      const end = new Date(swipe.finishedAt).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
      return `${((end - start) / 1000).toFixed(1)}s`;
    },
    messageModel(message) {
      const generation = messageGenerationOf(message);
      return typeof generation?.model === 'string' ? generation.model : '';
    },
    isReasoningOpen(index) {
      const open = this.openReasoning[index];
      return open === undefined ? this.uiSettings.reasoningMode === 'always' : Boolean(open);
    },
    toggleReasoning(index) {
      this.openReasoning[index] = !this.isReasoningOpen(index);
    },
    toggleStreamingReasoning() {
      this.draftReasoningOverride = true;
      this.draftReasoningOpen = !this.draftReasoningOpen;
    },
    hasMessageReasoning(index) {
      if (this.swipeTargetIndex === index) return Boolean(this.streamingReasoning);
      return Boolean(this.messageReasoning(this.messages[index]));
    },
    hasStreamingReasoning() {
      return this.streamingParts.some(part => part.type === 'reasoning' && String(part.text || '').trim());
    },
    isMessageReasoningOpen(index) {
      if (this.swipeTargetIndex === index) return this.draftReasoningOpen;
      return this.isReasoningOpen(index);
    },
    toggleMessageReasoning(index) {
      if (this.swipeTargetIndex === index) {
        this.toggleStreamingReasoning();
        return;
      }
      this.toggleReasoning(index);
    },
    messageBodyRenderer(message, index) {
      return this.extensionMessageBodyRenderers.find(item => item.when(message, index)) || null;
    },
    messageBodyPartAware(message, index) {
      return this.messageBodyRenderer(message, index)?.parts === true;
    },
    resolveMessageBody(message, index) {
      return this.messageBodyRenderer(message, index)?.component || null;
    },
    resolveToolBody(part, message, index) {
      if (!part) return null;
      const renderer = this.extensionToolBodyRenderers.find(item => item.when(message, index, part));
      if (renderer) return renderer.component;
      if (part.error) return null;
      if (this.toolPartHidden(part) && !part.pending) return null;
      const tool = this.availableTools.find(item => item.name === part.name);
      return tool && tool.component ? tool.component : null;
    },
    inlineDisplayTool(part) {
      if (!part || part.type !== 'tool' || part.inline !== true) return null;
      const tool = this.availableTools.find(item => item.name === part.name);
      if (!tool || tool.inlineDisplay !== true || !tool.component) return null;
      return tool;
    },
    inlineDisplayComponent(part, message, index) {
      if (!part || part.type !== 'tool' || part.partial === true || this.toolPartHidden(part)) return null;
      if (!this.inlineDisplayTool(part)) return null;
      return this.resolveToolBody(part, message, index);
    },
    resolveReasoningBody(message, index) {
      const renderer = this.extensionReasoningBodyRenderers.find(item => item.when(message, index));
      return renderer ? renderer.component : null;
    },
    messageName(message) {
      if (messageIsUser(message)) return this.activeUserName;
      const speaker = messageSpeakerOf(message);
      return speaker?.name || message?.name || this.openChatCharacter?.name || 'Character';
    },
    initial(name) {
      const text = String(name || '?').trim();
      return (text.charAt(0) || '?').toUpperCase();
    },
    isCharacterMessage(message) {
      return messageIsAssistant(message);
    },
    isUserMessage(message) {
      return messageIsUser(message);
    },
    isSystemMessage(message) {
      return messageIsSystem(message);
    },
    userMessageAvatar(message) {
      if (!this.isUserMessage(message)) return null;
      return this.openChatPersona?.avatarUrl || null;
    },
    messageAvatar(message, index) {
      if (!this.isCharacterMessage(message)) return null;
      const override = this.extensionAvatarUrl({
        message,
        characterId: this.openChatCharacter?.id,
        index
      });
      return override || this.openChatAvatarUrl;
    },
    chatPreview(chat, characterName = '') {
      const groupNames = Array.isArray(chat?.groupCharacters)
        ? chat.groupCharacters.map(participant => participant.name || participant.id).filter(Boolean)
        : [];
      const text = substitute(chat?.lastMessage ?? '', characterName || this.selectedCharacter?.name || 'Character', this.activeUserName, null, groupNames);
      const tools = this.inlineTools.some(tool => tool.name === 'speaker')
        ? this.inlineTools
        : [...this.inlineTools, speakerToolSchema];
      return visibleInlineToolText(text, tools, { final: true });
    },
    formatDate(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString();
    },
    greetingPreviewDate() {
      return this.formatDate(new Date());
    },
    formatToastTime(value) {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return String(value);
      return date.toLocaleString([], {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });
    },
    requestTypeRoute(llmRequestType) {
      const routes = this.providerRoutes;
      if (!routes || typeof routes !== 'object') return null;
      return routes[llmRequestType] || null;
    },
    requestTypeProvider(llmRequestType = 'chat') {
      const route = this.requestTypeRoute(llmRequestType);
      if (route?.provider) {
        const routed = this.providers.find(provider => provider.id === route.provider);
        if (routed) return routed;
      }
      return this.providers.find(provider => provider.id === this.activeProviderId) || this.providers[0] || null;
    },
    requestTypeModel(llmRequestType = 'chat') {
      const route = this.requestTypeRoute(llmRequestType);
      const provider = this.requestTypeProvider(llmRequestType);
      if (route?.model && route.provider === provider?.id) return route.model;
      return provider?.defaultModel || '';
    },
    currentTokenProvider() {
      return this.requestTypeProvider('chat');
    },
    async refreshSession() {
      this.loading = true;
      this.error = '';
      try {
        const [me, users] = await Promise.all([httpApi.me(), httpApi.users()]);
        this.user = me.user;
        this.users = users.users;
        this.hiddenProfilesPresent = users.hasHiddenProfiles === true;
        this.allowNewProfiles = users.allowNewProfiles === true;
        if (this.user) {
          const adminLoad = this.isAdmin ? this.loadAdminUsers() : Promise.resolve();
          const startupLoads = Promise.all([
            this.loadContext(),
            this.loadTools(),
            this.loadInstructTemplates(),
            this.ensureBackendInfo(),
            adminLoad
          ]);
          startupLoads.catch(() => {});
          await this.loadUiSettings();
          warmChatFonts().catch(() => {});
          this.restorePanelState();
          this.restoreCharacterListPrefs();
          this.restoreCharacterExportFormat();
          const charactersLoaded = this.loadCharacters();
          charactersLoaded.catch(() => {});
          const autoLoadLastChat = this.uiSettings.autoLoadLastChat === true;
          const savedChat = autoLoadLastChat ? this.readLastChat() : null;
          const restoreChat = Boolean(savedChat);
          const preselectFirst = autoLoadLastChat && !restoreChat;
          this.chatLoading = restoreChat || preselectFirst;
          if (savedChat) {
            prefetchStartup(savedChat.characterId, savedChat.group ? '' : savedChat.name, {
              chat: () => httpApi.chat(savedChat.characterId, savedChat.name),
              card: () => httpApi.character(savedChat.characterId).then(data => data?.character || null),
              chats: () => httpApi.chats(savedChat.characterId)
            });
          }
          await declaredTabsReady();
          if (!restoreChat && !preselectFirst) this.settlePanelState();
          this.loading = false;
          try {
            if (restoreChat) {
              await charactersLoaded;
              await extensionsReady();
              await this.restoreLastChat();
            }
            if (autoLoadLastChat && !this.selectedCharacter) {
              await charactersLoaded;
              await extensionsReady();
              const first = this.characters[0];
              if (first) await this.selectCharacter(first, true);
            }
            await startupLoads;
            await charactersLoaded;
          } finally {
            if (restoreChat || preselectFirst) {
              this.chatLoading = false;
              try {
                await extensionsReady();
              } finally {
                this.settlePanelState();
              }
            }
          }
        }
      } catch (error) {
        this.error = error.message;
      } finally {
        this.loading = false;
      }
    },
    openCreateProfile() {
      if (!this.profileCreationAllowed) return;
      this.error = '';
      this.newUserName = '';
      this.newUserPassword = '';
      this.newUserPasswordConfirm = '';
      this.newUserAddSeraphina = true;
      this.newUserAddTutorialWisp = true;
      this.createProfileOpen = true;
    },
    closeCreateProfile() {
      this.createProfileOpen = false;
      this.newUserName = '';
      this.newUserPassword = '';
      this.newUserPasswordConfirm = '';
      this.newUserAddSeraphina = true;
      this.newUserAddTutorialWisp = true;
      this.error = '';
    },
    async createUser() {
      if (!this.newUserName) return;
      this.error = '';
      if (this.newUserPassword !== this.newUserPasswordConfirm) {
        this.error = 'Passwords do not match';
        return;
      }
      try {
        await httpApi.createUser(this.newUserName, this.newUserPassword || undefined, {
          addSeraphina: this.newUserAddSeraphina === true,
          addTutorialWisp: this.newUserAddTutorialWisp === true
        });
        window.location.reload();
      } catch (error) {
        this.error = error.serverMessage || error.message;
      }
    },
    async selectUser(profile) {
      this.error = '';
      if (profile?.hasPassword) {
        this.openProfileLogin(profile);
        return;
      }
      this.closeProfileLogin();
      try {
        await httpApi.selectUser(profile.id);
        window.location.reload();
      } catch (error) {
        this.error = error.serverMessage || error.message;
      }
    },
    openProfileLogin(profile = null) {
      this.profileLoginOpen = true;
      this.profileLoginProfileId = profile?.id || '';
      this.profileLoginOriginalName = profile?.name || '';
      this.profileLoginOriginalHandle = profile?.handle || '';
      this.profileLoginName = profile?.name || '';
      this.profileLoginPassword = '';
      this.profileLoginError = '';
    },
    closeProfileLogin() {
      this.profileLoginOpen = false;
      this.profileLoginProfileId = '';
      this.profileLoginOriginalName = '';
      this.profileLoginOriginalHandle = '';
      this.profileLoginName = '';
      this.profileLoginPassword = '';
      this.profileLoginError = '';
    },
    openOtherProfile() {
      this.openProfileLogin();
    },
    async submitProfileLogin() {
      if (this.profileLoginBusy) return;
      this.profileLoginError = '';
      const username = this.profileLoginName.trim();
      if (!username) {
        this.profileLoginError = 'User name is required';
        return;
      }
      const normalized = username.toLowerCase();
      const selectedMatch = Boolean(this.profileLoginProfileId) && (
        normalized === this.profileLoginOriginalName.toLowerCase()
        || (Boolean(this.profileLoginOriginalHandle) && normalized === this.profileLoginOriginalHandle.toLowerCase())
      );
      if (selectedMatch && !this.profileLoginPassword) {
        this.profileLoginError = 'Password is required';
        return;
      }
      this.profileLoginBusy = true;
      try {
        if (selectedMatch) await httpApi.selectUser(this.profileLoginProfileId, this.profileLoginPassword);
        else await httpApi.selectUserByName(username, this.profileLoginPassword);
        window.location.reload();
      } catch (error) {
        this.profileLoginError = error.serverMessage || error.message;
        this.profileLoginPassword = '';
      } finally {
        this.profileLoginBusy = false;
      }
    },
    async switchProfile() {
      if (this.extensionBusy) return;
      try {
        await httpApi.logout();
      } catch {}
      window.location.reload();
    },
  }
};
