export default {
  name: 'ChatMessage',
  props: {
    message: { type: Object, required: true },
    index: { type: Number, required: true },
    selected: { type: Boolean, default: false },
    menuOpen: { type: Boolean, default: false },
    last: { type: Boolean, default: false }
  },
  computed: {
    app() {
      return this.$root;
    },
    segments() {
      return this.app.messageRenderSegments(this.message, this.index);
    },
    groupMessage() {
      return this.app.isGroupChat && this.app.isCharacterMessage(this.message);
    },
    chatArchived() {
      return this.app.isArchivedChat;
    },
    messageNumberText() {
      return this.app.messageNumber(this.index);
    },
    messageDurationText() {
      return this.app.messageDuration(this.message);
    },
    messageModelText() {
      return this.app.messageModel(this.message);
    },
    hasReasoning() {
      return this.app.hasMessageReasoning(this.index);
    },
    reasoningOpen() {
      return this.app.isMessageReasoningOpen(this.index);
    },
    actionEntries() {
      return this.app.messageActionEntries(this.message, this.index);
    },
    actionsDisabled() {
      const app = this.app;
      return Boolean(app.isGenerating || app.extensionBusy || app.chatLoading || app.chatConflict || app.chatBlocked);
    },
    swipesDisabled() {
      return Boolean(this.app.isGenerating || this.app.chatConflict);
    },
    swipeDeleteDisabled() {
      const app = this.app;
      return Boolean(app.isGenerating || app.extensionBusy || app.chatLoading || app.chatConflict);
    },
    streaming() {
      return this.app.swipeTargetIndex === this.index;
    }
  },
  template: `
    <article :data-message-index="index" class="message" :class="{ user: app.isUserMessage(message), system: app.isSystemMessage(message), 'group-message': groupMessage, 'is-selected': selected, 'is-last': last }">
      <template v-for="(segment, segmentIndex) in segments" :key="segmentIndex">
        <div class="message-gutter" :class="{ 'message-segment-gap': segmentIndex > 0 }">
          <template v-if="segment.speaker">
            <button v-if="app.segmentIsPrimary(segment)" type="button" class="avatar avatar-button" :class="{ 'avatar-image': app.segmentHasAvatar(segment, index) }" title="Toggle character image" aria-label="Toggle character image" @click="app.toggleCharacterPortrait">
              <img v-if="app.segmentHasAvatar(segment, index)" :src="app.segmentAvatarUrl(segment, index)" :style="app.avatarImageStyle(segment.speaker, app.segmentAvatarUrl(segment, index))" @load="app.rememberImageSize" alt="">
              <template v-else>{{ app.initial(segment.speaker.name) }}</template>
            </button>
            <button v-else type="button" class="avatar avatar-button" :class="{ 'avatar-image': app.segmentHasAvatar(segment, index), 'avatar-user': app.segmentIsUser(segment) }" :title="segment.speaker.name" :aria-label="segment.speaker.name" @click="app.toggleSpeakerPortrait(segment.speaker)">
              <img v-if="app.segmentHasAvatar(segment, index)" :src="app.segmentAvatarUrl(segment, index)" :style="app.avatarImageStyle(segment.speaker, app.segmentAvatarUrl(segment, index))" @load="app.rememberImageSize" alt="">
              <template v-else>{{ app.initial(segment.speaker.name) }}</template>
            </button>
          </template>
          <template v-else>
            <button v-if="app.isCharacterMessage(segment.message)" type="button" class="avatar avatar-button" :class="{ 'avatar-image': app.messageAvatar(segment.message, index) }" title="Toggle character image" aria-label="Toggle character image" @click="app.toggleCharacterPortrait">
              <img v-if="app.messageAvatar(segment.message, index)" :src="app.messageAvatar(segment.message, index)" :style="app.avatarImageStyle(app.openChatCharacter, app.messageAvatar(segment.message, index))" @load="app.rememberImageSize" alt="">
              <template v-else>{{ app.initial(app.messageName(segment.message)) }}</template>
            </button>
            <button v-else-if="app.isUserMessage(segment.message) && app.openChatPersona" type="button" class="avatar avatar-button" :class="{ 'avatar-image': app.userMessageAvatar(segment.message) }" title="Toggle persona image" aria-label="Toggle persona image" @click="app.togglePersonaPortrait">
              <img v-if="app.userMessageAvatar(segment.message)" :src="app.userMessageAvatar(segment.message)" :style="app.avatarImageStyle(app.openChatPersona, app.userMessageAvatar(segment.message))" @load="app.rememberImageSize" alt="">
              <template v-else>{{ app.initial(app.messageName(segment.message)) }}</template>
            </button>
            <span v-else class="avatar" aria-hidden="true">{{ app.initial(app.messageName(segment.message)) }}</span>
          </template>
          <template v-if="segmentIndex === 0">
            <div class="message-gutter-meta">
              <span class="message-number">#{{ messageNumberText }}</span>
              <span v-if="messageDurationText" class="message-duration">{{ messageDurationText }}</span>
              <div v-if="message.swipes && message.swipes.length > 1" class="swipe-nav">
                <button type="button" class="message-action swipe-step swipe-prev" title="Previous swipe" aria-label="Previous swipe" :disabled="swipesDisabled" @click="app.switchSwipe(index, -1)">
                  <span class="icon icon-chevron" aria-hidden="true"></span>
                </button>
                <div class="swipes" :aria-label="app.messageSwipeLabel(message)">
                  <span>{{ app.messageSwipeNumber(message) }}</span>
                  <hr class="swipe-rule" aria-hidden="true">
                  <span>{{ message.swipes.length }}</span>
                </div>
                <button type="button" class="message-action swipe-step swipe-next" title="Next swipe" aria-label="Next swipe" :disabled="swipesDisabled" @click="app.switchSwipe(index, 1)">
                  <span class="icon icon-chevron" aria-hidden="true"></span>
                </button>
                <button v-if="!chatArchived" type="button" class="message-action swipe-step swipe-delete" title="Delete current swipe" aria-label="Delete current swipe" :disabled="swipeDeleteDisabled" @click="app.deleteSwipe(index)">
                  <span class="icon icon-delete" aria-hidden="true"></span>
                </button>
              </div>
            </div>
          </template>
        </div>
        <div class="message-main" :class="{ 'message-segment-gap': segmentIndex > 0 }">
          <header class="message-header" :title="segmentIndex === 0 ? messageModelText || null : null">
            <template v-if="segmentIndex === 0">
              <extension-anchor name="message.header.before" :message="message" :index="index"></extension-anchor>
            </template>
            <span class="message-name">{{ app.segmentName(segment) }}</span>
            <template v-if="segmentIndex === 0">
              <extension-anchor name="message.name.after" :message="message" :index="index"></extension-anchor>
              <span class="message-time">{{ app.formatDate(app.messageDate(message)) }}</span>
              <extension-anchor name="message.time.after" :message="message" :index="index"></extension-anchor>
              <button v-if="hasReasoning" type="button" class="message-action reasoning-toggle" :class="{ open: reasoningOpen }" :aria-expanded="reasoningOpen" title="Toggle reasoning" @click="app.toggleMessageReasoning(index)">
                <span class="icon icon-chevron" aria-hidden="true"></span>
                <span>Reasoning</span>
              </button>
              <div v-if="!chatArchived" class="message-actions" :class="{ 'hover-hidden': app.uiSettings.hideMessageButtons }">
                <template v-for="item in actionEntries" :key="item.id">
                  <div v-if="item.kind === 'dropdown'" class="action-dropdown">
                    <button type="button" class="message-action action-dropdown-toggle" :class="{ open: menuOpen }" :aria-expanded="menuOpen" title="More actions" aria-label="More actions" @click.stop="app.toggleMessageMenu(index)">
                      <span class="icon icon-actions-dropdown" aria-hidden="true"></span>
                    </button>
                    <div v-if="menuOpen" class="action-dropdown-menu" @click.stop>
                      <div v-for="child in item.items" :key="child.id" class="action-dropdown-item">
                        <button v-if="child.core" type="button" class="message-action" :title="child.label" :aria-label="child.label" :disabled="actionsDisabled" @click="app.generateSwipe(index); app.closeActionMenus()">
                          <span class="icon icon-regenerate" aria-hidden="true"></span>
                        </button>
                        <component v-else :is="child.component" :message="message" :index="index" @click="app.closeActionMenus"></component>
                        <span class="action-dropdown-text" @click="app.triggerDropdownAction($event)">{{ child.label }}</span>
                      </div>
                    </div>
                  </div>
                  <button v-else-if="item.core" type="button" class="message-action" title="Generate new swipe" aria-label="Generate new swipe" :disabled="actionsDisabled" @click="app.generateSwipe(index)">
                    <span class="icon icon-regenerate" aria-hidden="true"></span>
                  </button>
                  <component v-else :is="item.component" :message="message" :index="index"></component>
                </template>
              </div>
            </template>
          </header>

          <extension-anchor v-if="segmentIndex === 0" name="message.body.before" :message="message" :index="index"></extension-anchor>
          <template v-if="streaming">
            <template v-if="segment.parts.length">
              <template v-for="row in app.inlineDisplayRows(segment.parts, segment.message, index)" :key="row.key">
                <inline-tool-body v-if="row.type === 'flow'" :items="row.items" :message="segment.message" :index="index" :streaming="true"></inline-tool-body>
                <template v-else>
                  <div v-if="row.part.type === 'reasoning' && app.draftReasoningOpen && String(row.part.text ?? '').trim()" class="reasoning-block">
                    <div class="markdown-content reasoning-body" v-html="app.renderPartText(row.part, true, segment.message)"></div>
                  </div>
                  <div v-else-if="row.part.type === 'text'" class="markdown-content message-body">
                    <div v-for="(blockHtml, blockIndex) in row.part.blocks" :key="blockIndex" v-html="blockHtml"></div>
                    <div v-if="row.part.draft" v-html="row.part.draft"></div>
                  </div>
                  <component v-else-if="row.part.type === 'tool' && (!app.toolPartHidden(row.part) || row.part.pending) && app.resolveToolBody(row.part, segment.message, index)" :is="app.resolveToolBody(row.part, segment.message, index)" :part="row.part" :part-index="row.partIndex" :message="segment.message" :index="index" :message-number="index"></component>
                  <div v-else-if="row.part.type === 'tool' && !app.toolPartHidden(row.part)" class="message-tool" :class="{ 'tool-error': row.part.error }">
                    <div class="message-tool-head">
                      <span class="message-tool-name">{{ row.part.name }}</span>
                      <span class="message-tool-args">{{ app.toolArgumentsText(row.part) }}</span>
                      <button v-if="app.toolResultLong(row.part)" type="button" class="btn btn-ghost btn-sm message-tool-toggle" @click="app.toggleToolResult(index, row.part, row.partIndex)">{{ app.toolResultToggleLabel(row.part, index, row.partIndex) }}</button>
                    </div>
                    <div v-if="app.toolResultShown(row.part, index, row.partIndex)" class="markdown-content message-tool-result" v-html="app.renderMarkdown(app.toolResultShown(row.part, index, row.partIndex))"></div>
                  </div>
                  <div v-if="row.part.type === 'tool' && row.part.images && row.part.images.length" class="message-images">
                    <div v-for="(image, imageIndex) in row.part.images" :key="imageIndex" class="message-image">
                      <button type="button" class="message-image-open" title="Open image" aria-label="Open image" @click="app.openStreamingImage(image)">
                        <img :src="app.streamingImageSrc(image)" alt="Generated image">
                      </button>
                    </div>
                  </div>
                </template>
              </template>
            </template>
            <div v-else-if="segmentIndex === 0 && !app.streamingParts.length" class="message-thinking">
              <prompt-progress v-if="app.promptProgressVisible" :progress="app.promptProgress" :mode="app.uiSettings.prefillProgress"></prompt-progress>
              <span v-else class="thinking-dots" role="status" aria-label="Thinking"><span></span><span></span><span></span></span>
            </div>
          </template>
          <template v-else>
            <template v-if="app.resolveMessageBody(segment.message, index)">
              <div v-if="segmentIndex === 0 && app.isReasoningOpen(index) && app.messageReasoning(segment.message)" class="reasoning-block">
                <component v-if="app.resolveReasoningBody(segment.message, index)" :is="app.resolveReasoningBody(segment.message, index)" :message="segment.message" :index="index"></component>
                <div v-else class="markdown-content reasoning-body" v-html="app.renderReasoning(segment.message)"></div>
              </div>
              <template v-if="app.messageBodyPartAware(segment.message, index) && app.messageParts(segment.message)">
                <template v-for="(part, partIndex) in app.messageParts(segment.message)" :key="partIndex">
                  <component v-if="part.type === 'text'" :is="app.resolveMessageBody(segment.message, index)" :message="segment.message" :index="index" :part="part" :part-index="partIndex"></component>
                  <component v-else-if="part.type === 'tool' && part.inline !== true && app.resolveToolBody(part, segment.message, index)" :is="app.resolveToolBody(part, segment.message, index)" :part="part" :part-index="partIndex" :message="segment.message" :index="index" :message-number="index"></component>
                  <div v-else-if="part.type === 'tool' && part.inline !== true && !app.toolPartHidden(part)" class="message-tool" :class="{ 'tool-error': part.error }">
                    <div class="message-tool-head">
                      <span class="message-tool-name">{{ part.name }}</span>
                      <span class="message-tool-args">{{ app.toolArgumentsText(part) }}</span>
                      <button v-if="app.toolResultLong(part)" type="button" class="btn btn-ghost btn-sm message-tool-toggle" @click="app.toggleToolResult(index, part, partIndex)">{{ app.toolResultToggleLabel(part, index, partIndex) }}</button>
                    </div>
                    <div v-if="app.toolResultShown(part, index, partIndex)" class="markdown-content message-tool-result" v-html="app.renderMarkdown(app.toolResultShown(part, index, partIndex))"></div>
                  </div>
                  <message-images v-if="part.type === 'tool' && app.inlineImages(part, segment.message).length" :images="app.inlineImages(part, segment.message)" :disabled="app.messageImageActionsDisabled()" :src-for="app.messageImageSrc" :show-model="app.visionSupported" @open="app.openMessageImage(index, $event)" @toggle-fullsize="app.toggleMessageImageFullsize(index, $event.id)" @toggle-model="app.toggleMessageImageModelVisible(index, $event.id)" @remove="app.removeMessageImage(index, $event.id)"></message-images>
                </template>
              </template>
              <template v-else-if="app.messageParts(segment.message)">
                <template v-for="(part, partIndex) in app.messageParts(segment.message)" :key="partIndex">
                  <component v-if="part.type === 'text' && partIndex === app.firstTextPartIndex(segment.message)" :is="app.resolveMessageBody(segment.message, index)" :message="segment.message" :index="index"></component>
                  <component v-else-if="part.type === 'tool' && !app.toolPartHidden(part) && app.resolveToolBody(part, segment.message, index)" :is="app.resolveToolBody(part, segment.message, index)" :part="part" :part-index="partIndex" :message="segment.message" :index="index" :message-number="index"></component>
                  <div v-else-if="part.type === 'tool' && !app.toolPartHidden(part)" class="message-tool" :class="{ 'tool-error': part.error }">
                    <div class="message-tool-head">
                      <span class="message-tool-name">{{ part.name }}</span>
                      <span class="message-tool-args">{{ app.toolArgumentsText(part) }}</span>
                      <button v-if="app.toolResultLong(part)" type="button" class="btn btn-ghost btn-sm message-tool-toggle" @click="app.toggleToolResult(index, part, partIndex)">{{ app.toolResultToggleLabel(part, index, partIndex) }}</button>
                    </div>
                    <div v-if="app.toolResultShown(part, index, partIndex)" class="markdown-content message-tool-result" v-html="app.renderMarkdown(app.toolResultShown(part, index, partIndex))"></div>
                  </div>
                  <message-images v-if="part.type === 'tool' && app.inlineImages(part, segment.message).length" :images="app.inlineImages(part, segment.message)" :disabled="app.messageImageActionsDisabled()" :src-for="app.messageImageSrc" :show-model="app.visionSupported" @open="app.openMessageImage(index, $event)" @toggle-fullsize="app.toggleMessageImageFullsize(index, $event.id)" @toggle-model="app.toggleMessageImageModelVisible(index, $event.id)" @remove="app.removeMessageImage(index, $event.id)"></message-images>
                </template>
              </template>
              <component v-if="app.firstTextPartIndex(segment.message) < 0" :is="app.resolveMessageBody(segment.message, index)" :message="segment.message" :index="index"></component>
            </template>
            <template v-else-if="app.messageParts(segment.message)">
              <template v-for="row in app.inlineDisplayRows(segment.parts && segment.parts.length ? segment.parts : app.messageDisplayParts(segment.message), segment.message, index)" :key="row.key">
                <inline-tool-body v-if="row.type === 'flow'" :items="row.items" :message="segment.message" :index="index"></inline-tool-body>
                <template v-else>
                  <div v-if="row.part.type === 'reasoning' && app.isReasoningOpen(index) && String(row.part.text ?? '').trim()" class="reasoning-block">
                    <div class="markdown-content reasoning-body" v-html="app.renderPartText(row.part, false, segment.message)"></div>
                  </div>
                  <div v-else-if="row.part.type === 'text'" class="markdown-content message-body" v-html="app.renderPartText(row.part, false, segment.message)"></div>
                  <component v-else-if="row.part.type === 'tool' && !app.toolPartHidden(row.part) && app.resolveToolBody(row.part, segment.message, index)" :is="app.resolveToolBody(row.part, segment.message, index)" :part="row.part" :part-index="row.partIndex" :message="segment.message" :index="index" :message-number="index"></component>
                  <div v-else-if="row.part.type === 'tool' && !app.toolPartHidden(row.part)" class="message-tool" :class="{ 'tool-error': row.part.error }">
                    <div class="message-tool-head">
                      <span class="message-tool-name">{{ row.part.name }}</span>
                      <span class="message-tool-args">{{ app.toolArgumentsText(row.part) }}</span>
                      <button v-if="app.toolResultLong(row.part)" type="button" class="btn btn-ghost btn-sm message-tool-toggle" @click="app.toggleToolResult(index, row.part, row.partIndex)">{{ app.toolResultToggleLabel(row.part, index, row.partIndex) }}</button>
                    </div>
                    <div v-if="app.toolResultShown(row.part, index, row.partIndex)" class="markdown-content message-tool-result" v-html="app.renderMarkdown(app.toolResultShown(row.part, index, row.partIndex))"></div>
                  </div>
                  <message-images v-if="row.part.type === 'tool' && app.inlineImages(row.part, segment.message).length" :images="app.inlineImages(row.part, segment.message)" :disabled="app.messageImageActionsDisabled()" :src-for="app.messageImageSrc" :show-model="app.visionSupported" @open="app.openMessageImage(index, $event)" @toggle-fullsize="app.toggleMessageImageFullsize(index, $event.id)" @toggle-model="app.toggleMessageImageModelVisible(index, $event.id)" @remove="app.removeMessageImage(index, $event.id)"></message-images>
                </template>
              </template>
            </template>
            <template v-else>
              <div v-if="segmentIndex === 0 && app.isReasoningOpen(index) && app.messageReasoning(segment.message)" class="reasoning-block">
                <component v-if="app.resolveReasoningBody(segment.message, index)" :is="app.resolveReasoningBody(segment.message, index)" :message="segment.message" :index="index"></component>
                <div v-else class="markdown-content reasoning-body" v-html="app.renderReasoning(segment.message)"></div>
              </div>
              <div class="markdown-content message-body" v-html="app.renderMessage(segment.message)"></div>
            </template>
          </template>
          <extension-anchor v-if="segment.isLast" name="message.body.after" :message="message" :index="index"></extension-anchor>
          <message-images v-if="segment.isLast && app.messageBottomImages(message).length" :images="app.messageBottomImages(message)" :disabled="app.messageImageActionsDisabled()" :src-for="app.messageImageSrc" :show-model="app.visionSupported" @open="app.openMessageImage(index, $event)" @toggle-fullsize="app.toggleMessageImageFullsize(index, $event.id)" @toggle-model="app.toggleMessageImageModelVisible(index, $event.id)" @remove="app.removeMessageImage(index, $event.id)"></message-images>
        </div>
      </template>
    </article>
  `
};
