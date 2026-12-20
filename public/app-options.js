import { markRaw } from 'vue';
import { api as httpApi } from './http.js';
import { parseMarkdown } from './parser.js';
import { reasoningOf, moveItem } from './primitives.js';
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
import { isPlainObjectValue } from './chat-messages.js';
import { parseInlineToolCalls, syncInlineToolParts, visibleInlineToolText } from './inline-tools.js';
import { messageCharacterSpeaker, speakerSegmentText, speakerSegments, speakerToolSchema, splitTextOnSpeaker } from './group-chat.js';
import { DEFAULT_UI_SETTINGS, FONT_SUBSETS, normalizeUiSettingValues } from './ui-settings-schema.js';
import { CORE_SETTINGS } from './settings.js';
import { setSystemReduceMotion } from './motion-preference.js';
import { createSettingsController, replaceObjectContents } from './settings-controller.js';

import { extensionsMethods, extensionsComputed, extensionsWatch } from './app/extensions.js';
import { providersMethods, providersComputed, providersWatch } from './app/providers.js';
import { imagesMethods, imagesComputed } from './app/images.js';
import { contextMethods, contextComputed, contextWatch } from './app/context.js';
import { settingsMethods, settingsComputed, uiSettingsPayload } from './app/settings.js';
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
      adminUsersLoaded: false,
      adminUsersError: '',
      adminRoleDrafts: {},
      newUserName: '',
      newUserPassword: '',
      newUserPasswordConfirm: '',
      newUserAddSeraphina: true,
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
      chatRequestError: null,
      messages: [],
      selectedMessageIndex: null,
      chatSearchTarget: null,
      chatSearchTargetTimer: null,
      messagePreviews: {},
      savedMessages: null,
      chatLoading: false,
      chatRevealPending: false,
      chatOpenSeq: 0,
      toolResultExpanded: {},
      followChatEnd: true,
      chatScrollDistance: 0,
      characterCard: null,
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
      panelStateSettled: false,
      characterPanelOpen: wide,
      personaPanelOpen: false,
      toastPanelOpen: false,
      rightExtensionPanelId: '',
      panelMenuOpen: false,
      tabsCanScrollLeft: false,
      tabsCanScrollRight: false,
      portraitOpen: true,
      portraitTarget: 'character',
      portraitSpeaker: null,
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
      characterEditError: '',
      characterEditSaving: false,
      characterEditLoading: false,
      characterExporting: false,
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
        { id: 'shortcuts', group: 'main', label: 'Shortcuts', keywords: 'shortcuts keyboard keys keybindings bindings hotkeys rebind record combination' },
        { id: 'characters', group: 'main', label: 'Characters', keywords: 'characters character list page size paging per page notes html preview render' },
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
      return Boolean(leftPanel || this.rightExtensionPanelId || this.toastPanelOpen || this.personaPanelOpen);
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
    activeTab(value) {
      if (value === 'templates') this.loadInstructTemplates();
      if (value === 'context-builder' && this.contextBuilderTab === 'preview') this.refreshContextPreview();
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
    renderMarkdown(text) {
      return parseMarkdown(text, {
        images: this.uiSettings.allowImages,
        html: this.uiSettings.renderChatHtml,
        imageMetadata: this.remoteImageMetadata
      });
    },
    substituteNames(text) {
      const groupNames = this.isGroupChat
        ? this.groupParticipants.map(participant => participant.name).filter(Boolean)
        : [];
      return substitute(text, this.selectedCharacter?.name || 'Character', this.activeUserName, null, groupNames);
    },
    renderMessage(message, streaming = false) {
      const text = this.substituteNames(message?.mes ?? '');
      const visible = message?.is_user ? text : visibleInlineToolText(text, this.inlineTools, { final: !streaming });
      return this.renderMarkdown(stripLeadingBlankLines(visible));
    },
    renderPartText(part, streaming = false) {
      const text = visibleInlineToolText(this.substituteNames(part?.text ?? ''), this.inlineTools, { final: !streaming });
      return this.renderMarkdown(stripLeadingBlankLines(text));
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
      return this.renderMarkdown(this.substituteNames(this.messageReasoning(message)));
    },
    messageReasoning(message) {
      return reasoningOf(message);
    },
    messageParts(message) {
      const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
      if (parts.length > 0) return parts;
      if (!message || message.is_user || message.is_system || typeof message.mes !== 'string' || !message.mes.includes('<')) return null;
      if (parseInlineToolCalls(message.mes, this.inlineTools).length === 0) return null;
      const derived = syncInlineToolParts([{ type: 'text', text: message.mes }], this.inlineTools);
      return derived.some(part => part.type === 'tool') ? derived : null;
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
      const hidden = part.hidden === true || !tool || tool.hidden === true;
      if (!hidden) return true;
      if (part.error) return true;
      if (Array.isArray(part.images) && part.images.length > 0) return true;
      return Boolean(tool && tool.component);
    },
    messageDisplayParts(message) {
      const parts = this.messageParts(message);
      if (!parts) return null;
      const inline = [];
      parts.forEach((part, index) => {
        if (part?.type === 'tool' && part.inline === true) inline.push({ part, index });
      });
      if (inline.length === 0 && !parts.some(part => part?.type === 'text' && String(part.text ?? '').includes('<speaker'))) {
        return parts.map((part, index) => ({ ...part, displayIndex: index }));
      }
      const tools = new Map(this.inlineTools.map(tool => [tool.name, tool]));
      if (!tools.has('speaker')) tools.set('speaker', speakerToolSchema);
      const queues = new Map();
      for (const entry of inline) {
        if (!tools.has(entry.part.name)) tools.set(entry.part.name, null);
        if (!queues.has(entry.part.name)) queues.set(entry.part.name, []);
        queues.get(entry.part.name).push(entry);
      }
      const used = new Set();
      const output = [];
      let buffer = '';
      let bufferIndex = -1;
      let visibleStart = false;
      let trimStart = false;
      const pushText = (text, index) => {
        if (!text) return;
        if (String(text).trim()) visibleStart = true;
        const last = output[output.length - 1];
        if (last && last.type === 'text') {
          last.text += text;
          return;
        }
        output.push({ type: 'text', text, displayIndex: index });
      };
      const take = name => {
        const queue = queues.get(name);
        const entry = queue && queue.length > 0 ? queue.shift() : null;
        if (entry) used.add(entry);
        return entry;
      };
      const dropStartWhitespace = () => {
        if (!trimStart) return;
        const firstText = output.findIndex(part => part.type === 'text');
        if (firstText !== -1 && !String(output[firstText].text ?? '').trim()) output.splice(firstText, 1);
      };
      const flush = () => {
        if (!buffer) {
          bufferIndex = -1;
          return;
        }
        const text = buffer;
        const index = bufferIndex;
        buffer = '';
        bufferIndex = -1;
        const calls = parseInlineToolCalls(text, tools);
        if (calls.length === 0) {
          pushText(text, index);
          return;
        }
        let cursor = 0;
        for (const call of calls) {
          pushText(text.slice(cursor, call.start), index);
          const entry = take(call.name);
          const shown = entry
            ? (this.inlineToolPartShowsContent(entry.part) || entry.part.name === 'speaker')
            : call.name === 'speaker';
          if (entry) {
            if (shown) output.push({ ...entry.part, displayIndex: entry.index });
          } else if (call.name === 'speaker') {
            output.push({
              type: 'tool',
              inline: true,
              hidden: true,
              name: 'speaker',
              arguments: JSON.stringify(call.arguments),
              displayIndex: index
            });
          }
          if (shown) {
            dropStartWhitespace();
            visibleStart = true;
            trimStart = false;
          } else if (!visibleStart) {
            trimStart = true;
          }
          cursor = call.end;
        }
        pushText(text.slice(cursor), index);
      };
      parts.forEach((part, index) => {
        if (part?.type === 'text') {
          if (!buffer) bufferIndex = index;
          buffer += String(part.text ?? '');
          return;
        }
        if (part?.type === 'tool' && part.inline === true) {
          if (part.hidden === true && !visibleStart && !String(buffer).trim()) trimStart = true;
          return;
        }
        flush();
        dropStartWhitespace();
        output.push({ ...part, displayIndex: index });
        visibleStart = true;
        trimStart = false;
      });
      flush();
      for (const entry of inline) {
        if (used.has(entry)) continue;
        output.push({ ...entry.part, displayIndex: entry.index });
      }
      if (trimStart) {
        const firstText = output.findIndex(part => part.type === 'text');
        if (firstText !== -1) {
          const text = String(output[firstText].text ?? '').replace(/^\s+/, '');
          if (text) output[firstText] = { ...output[firstText], text };
          else output.splice(firstText, 1);
        }
      }
      return output;
    },
    messageSpeakerEntry(index) {
      return this.messageSpeakerChain[index] || null;
    },
    messageRenderSegments(message, index) {
      if (this.swipeTargetIndex === index) return this.streamingSpeakerSegments;
      return this.messageSegments(message, index);
    },
    messageSegments(message, index) {
      if (!message || message.is_user || message.is_system) {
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
      const display = this.messageDisplayParts(message);
      const parts = display || splitTextOnSpeaker(message.mes);
      if (!this.isGroupChat && !parts.some(part => part?.type === 'tool' && part.name === 'speaker')) {
        return [{ speaker: null, parts: null, message, isLast: true }];
      }
      const entry = this.isGroupChat ? this.messageSpeakerEntry(index) : null;
      const initialSpeaker = this.isGroupChat
        ? (entry?.first || entry?.start || this.groupParticipants[0] || null)
        : (this.groupParticipants[0] || null);
      const hadStoredParts = Array.isArray(message.extra?.parts) && message.extra.parts.length > 0;
      const segments = speakerSegments(parts, initialSpeaker, this.groupParticipants, {
        userSpeaker: this.userSpeaker,
        characterSpeaker: messageCharacterSpeaker(message, this.groupParticipants, initialSpeaker)
      });
      return segments.map((segment, segmentIndex) => {
        const isLast = segmentIndex === segments.length - 1;
        const text = speakerSegmentText(segment);
        return {
          speaker: this.speakerInfo(segment.speaker),
          parts: segment.parts,
          isLast,
          message: {
            ...message,
            name: segment.speaker?.name || message.name,
            mes: text,
            extra: {
              ...(message.extra || {}),
              ...(hadStoredParts ? { parts: segment.parts } : {}),
              ...(segmentIndex === 0 ? {} : { reasoning: undefined })
            }
          }
        };
      });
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
      if (segment.speaker?.user === true) return segment.speaker.avatarUrl || this.activePersona?.avatarUrl || null;
      const characterId = segment.speaker
        ? (segment.speaker.id || null)
        : (this.isGroupChat ? null : this.selectedCharacter?.id);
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
      return Boolean(segment?.speaker && segment.speaker.user !== true && segment.speaker.id === this.selectedCharacter?.id);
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
      if (!message?.gen_started || !message?.gen_finished) return '';
      const start = new Date(message.gen_started).getTime();
      const end = new Date(message.gen_finished).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
      return `${((end - start) / 1000).toFixed(1)}s`;
    },
    messageModel(message) {
      const direct = typeof message?.extra?.model === 'string' ? message.extra.model : '';
      if (direct) return direct;
      const swipeIndex = Number.isInteger(message?.swipe_id) ? message.swipe_id : 0;
      const info = Array.isArray(message?.swipe_info) ? message.swipe_info[swipeIndex] : null;
      return typeof info?.extra?.model === 'string' ? info.extra.model : '';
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
    resolveReasoningBody(message, index) {
      const renderer = this.extensionReasoningBodyRenderers.find(item => item.when(message, index));
      return renderer ? renderer.component : null;
    },
    messageName(message) {
      if (message?.is_user) return this.activeUserName;
      if (message?.name) return message.name;
      return 'Character';
    },
    initial(name) {
      const text = String(name || '?').trim();
      return (text.charAt(0) || '?').toUpperCase();
    },
    isCharacterMessage(message) {
      return Boolean(message) && !message.is_user && !message.is_system;
    },
    isUserMessage(message) {
      return Boolean(message) && message.is_user && !message.is_system;
    },
    userMessageAvatar(message) {
      if (!this.isUserMessage(message)) return null;
      return this.activePersona?.avatarUrl || null;
    },
    messageAvatar(message, index) {
      if (!this.isCharacterMessage(message)) return null;
      const override = this.extensionAvatarUrl({
        message,
        characterId: this.selectedCharacter?.id,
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
      this.createProfileOpen = true;
    },
    closeCreateProfile() {
      this.createProfileOpen = false;
      this.newUserName = '';
      this.newUserPassword = '';
      this.newUserPasswordConfirm = '';
      this.newUserAddSeraphina = true;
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
          addSeraphina: this.newUserAddSeraphina === true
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
