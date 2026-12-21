import { resolveSpeaker, speakerSegments, splitTextOnSpeaker } from '@tavern/group-chat';
import { messageIsUser, messageSpeakerOf, swipeReasoningText } from '@tavern/message-view';
import { projectSwipeDisplay, projectSwipeRenderParts } from '@tavern/message-projections';

function countWords(text) {
  const matches = String(text ?? '').match(/[\p{L}\p{N}]+/gu);
  return matches ? matches.length : 0;
}

function objectValue(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

export function swipeOverviewEntries(message) {
  const swipes = Array.isArray(message?.swipes) ? message.swipes : [];
  return swipes.map((swipe, index) => {
    const text = swipe ? projectSwipeDisplay(swipe).text : '';
    const parts = swipe ? projectSwipeRenderParts(swipe) : [];
    const reasoning = swipeReasoningText(swipe);
    const speaker = objectValue(swipe?.speaker);
    const generation = objectValue(swipe?.generation);
    const date = swipe?.finishedAt || swipe?.createdAt || message?.createdAt || '';
    return {
      index,
      text: String(text ?? ''),
      parts: parts.length > 0 ? parts : null,
      words: countWords(text),
      date: typeof date === 'string' ? date : '',
      speaker: typeof speaker?.name === 'string' ? speaker.name : '',
      speakerId: typeof speaker?.id === 'string' ? speaker.id : '',
      model: typeof generation?.model === 'string' ? generation.model : '',
      reasoning
    };
  });
}

export function currentSwipeIndex(message) {
  const swipes = Array.isArray(message?.swipes) ? message.swipes : [];
  if (swipes.length === 0) return 0;
  const index = swipes.findIndex(swipe => swipe.id === message.activeSwipeId);
  return index < 0 ? 0 : index;
}

export function swipeEntrySpeakerParts(entry) {
  const parts = Array.isArray(entry?.parts) && entry.parts.length > 0 ? entry.parts : null;
  if (!parts) return splitTextOnSpeaker(entry?.text ?? '');
  if (!parts.some(part => part?.type === 'text' && String(part.text ?? '').includes('<speaker'))) return parts;
  const output = [];
  for (const part of parts) {
    if (part?.type === 'tool' && part.inline === true && part.name === 'speaker') continue;
    if (part?.type === 'text') output.push(...splitTextOnSpeaker(part.text));
    else output.push(part);
  }
  return output;
}

export function swipeEntrySpeakerSegments(entry, participants, initialSpeaker = null, options = {}) {
  return speakerSegments(swipeEntrySpeakerParts(entry), initialSpeaker, participants, options);
}

export function swipeCounterIndex(target) {
  const counter = target && typeof target.closest === 'function' ? target.closest('.swipes') : null;
  if (!counter || typeof counter.closest !== 'function') return null;
  const article = counter.closest('[data-message-index]');
  if (!article || typeof article.getAttribute !== 'function') return null;
  const index = Number(article.getAttribute('data-message-index'));
  return Number.isInteger(index) && index >= 0 ? index : null;
}

export function swipeEntryBlocks(entry, cleanText = text => text) {
  const blocks = [];
  let buffer = '';
  const flushText = () => {
    if (!buffer) return;
    const text = String(cleanText(buffer) ?? '').trim();
    buffer = '';
    if (text) blocks.push({ type: 'text', text });
  };
  if (Array.isArray(entry?.parts) && entry.parts.length > 0) {
    entry.parts.forEach((part, partIndex) => {
      if (!part || typeof part !== 'object') return;
      if (part.type === 'text') {
        buffer += String(part.text ?? '');
        return;
      }
      if (part.type !== 'tool' || part.hidden === true) return;
      flushText();
      blocks.push({ type: 'tool', part, partIndex });
    });
  } else {
    buffer = String(entry?.text ?? '');
  }
  flushText();
  return blocks;
}

export const swipeOverviewTemplate = `
  <div class="tab-scroll swipe-overview">
    <header class="swipe-overview-head">
      <div class="swipe-overview-title">
        <h2>Swipes</h2>
        <span v-if="entries.length" class="badge badge-plain">{{ entries.length }}</span>
      </div>
      <p v-if="message" class="swipe-overview-subline">{{ summary }}</p>
    </header>

    <empty-state v-if="!entries.length" icon="icon-swipe-overview">This message no longer has swipes.</empty-state>

    <div v-else class="swipe-overview-list">
      <article
        v-for="entry in renderedEntries"
        :key="entry.index"
        :ref="'swipe' + entry.index"
        class="message swipe-overview-message"
        :class="{ current: entry.index === currentIndex }"
        @click="selectEntry($event, entry.index)"
      >
        <template v-for="(segment, segmentIndex) in entry.segments" :key="segmentIndex">
          <div class="message-gutter" :class="{ 'message-segment-gap': segmentIndex > 0 }">
            <span class="avatar" :class="{ 'avatar-image': showAvatar(segment), 'avatar-user': segment.user }">
              <img v-if="showAvatar(segment)" :src="avatarUrl(segment)" alt="" @error="markAvatarFailed(segment)">
              <template v-else>{{ avatarInitial(segment) }}</template>
            </span>
            <div v-if="segmentIndex === 0" class="message-gutter-meta">
              <span class="message-number">#{{ messageNumber }}</span>
              <div class="swipe-nav">
                <span aria-hidden="true"></span>
                <div class="swipes" :aria-label="(entry.index + 1) + ' of ' + entries.length">
                  <span>{{ entry.index + 1 }}</span>
                  <hr class="swipe-rule" aria-hidden="true">
                  <span>{{ entries.length }}</span>
                </div>
                <span aria-hidden="true"></span>
                <button
                  v-if="entries.length > 1"
                  type="button"
                  class="swipe-overview-delete"
                  title="Delete this swipe"
                  aria-label="Delete this swipe"
                  :disabled="busy"
                  @click.stop="remove(entry.index)"
                >
                  <span class="icon icon-delete" aria-hidden="true"></span>
                </button>
              </div>
            </div>
          </div>

          <div class="message-main" :class="{ 'message-segment-gap': segmentIndex > 0 }">
            <header class="message-header">
              <span class="message-name">{{ segment.name }}</span>
              <template v-if="segmentIndex === 0">
                <extension-anchor name="message.name.after" :message="message" :index="index"></extension-anchor>
                <span class="message-time">{{ formatDate(entry.date) }}</span>
              </template>
            </header>

            <template v-if="segmentIndex === 0">
              <details v-if="entry.reasoning" class="swipe-overview-reasoning">
                <summary>
                  <span class="icon icon-chevron" aria-hidden="true"></span>
                  <span>Reasoning</span>
                </summary>
                <div class="reasoning-block">
                  <div class="markdown-content reasoning-body" v-html="entry.reasoningHtml"></div>
                </div>
              </details>
            </template>

            <template v-for="(block, blockIndex) in segment.blocks" :key="blockIndex">
              <div v-if="block.type === 'text'" class="markdown-content message-body" v-html="block.html"></div>
              <component
                v-else
                :is="block.component"
                :part="block.part"
                :part-index="block.partIndex"
                :message="message"
                :index="index"
                :message-number="index"
                v-bind="block.bindings"
              ></component>
            </template>
          </div>
        </template>
      </article>
    </div>
  </div>
`;

export async function setup(api) {
  const SwipeOverviewTab = {
    props: ['index'],
    template: swipeOverviewTemplate,
    data() {
      return {
        selecting: null,
        deleting: null,
        failedAvatars: {}
      };
    },
    mounted() {
      this.$nextTick(() => this.scrollToCurrent());
    },
    computed: {
      message() {
        const messages = api.messages.get();
        if (!Array.isArray(messages) || !Number.isInteger(this.index)) return null;
        return messages[this.index] || null;
      },
      entries() {
        return swipeOverviewEntries(this.message);
      },
      renderedEntries() {
        const tools = new Map(api.tools.list().map(tool => [tool.name, tool]));
        return this.entries.map(entry => {
          const segments = this.entrySegments(entry, tools);
          return {
            ...entry,
            segments,
            name: segments[0]?.name || this.entryName(entry),
            reasoningHtml: entry.reasoning ? api.ui.renderMarkdown(entry.reasoning) : ''
          };
        });
      },
      currentIndex() {
        return currentSwipeIndex(this.message);
      },
      messageNumber() {
        return String(this.index + 1).padStart(3, '0');
      },
      chat() {
        return api.chat.get();
      },
      participants() {
        const chat = this.chat;
        const characters = Array.isArray(chat?.characters) ? chat.characters : [];
        if (characters.length > 0) return characters;
        if (chat?.characterId) {
          return [{ id: chat.characterId, name: chat.characterName || chat.characterId, aliases: [] }];
        }
        return [];
      },
      busy() {
        return api.activity.busy.value || this.deleting !== null;
      },
      summary() {
        const speaker = this.entryName({ speaker: '' });
        return `${speaker} · message #${this.messageNumber} · ${this.entries.length} swipes`;
      }
    },
    methods: {
      entryBlocks(entry, tools) {
        return swipeEntryBlocks(entry, text => api.tools.stripInline(text))
          .map(block => {
            if (block.type === 'text') return { ...block, html: api.ui.renderMarkdown(block.text) };
            const tool = tools.get(block.part.name);
            if (!tool?.component) return null;
            const preview = Boolean(tool.component.props && tool.component.props.preview);
            return {
              ...block,
              component: tool.component,
              bindings: preview ? { preview: true } : {}
            };
          })
          .filter(Boolean);
      },
      entrySegments(entry, tools) {
        const initial = this.initialSpeaker(entry);
        const chat = api.chat.get();
        const userName = chat?.userName;
        const userSpeaker = userName ? { id: '', name: userName, user: true } : null;
        return swipeEntrySpeakerSegments(entry, this.participants, initial, { userName, userSpeaker }).map(segment => {
          const user = segment.speaker?.user === true;
          const name = segment.speaker?.name || this.entryName(entry);
          return {
            id: this.speakerIdFor(segment.speaker),
            name,
            user,
            avatarUrl: user ? (chat?.userAvatarUrl || '') : '',
            blocks: this.entryBlocks({ ...entry, parts: segment.parts }, tools)
          };
        });
      },
      initialSpeaker(entry) {
        if (messageIsUser(this.message)) return null;
        const stored = messageSpeakerOf(this.message);
        const source = String(entry?.speaker || entry?.speakerId || stored?.name || this.message?.name || '').trim();
        if (!source) return null;
        return resolveSpeaker(source, this.participants);
      },
      speakerIdFor(speaker) {
        if (!speaker) return '';
        const participants = this.participants;
        if (speaker.id) {
          const byId = participants.find(item => item.id === speaker.id);
          if (byId) return byId.id;
        }
        const name = String(speaker.name || '').trim();
        if (!name) return '';
        const match = participants.find(item => (
          item.name === name || (Array.isArray(item.aliases) && item.aliases.includes(name))
        ));
        return match?.id || '';
      },
      entryName(entry) {
        const speaker = typeof entry?.speaker === 'string' ? entry.speaker.trim() : '';
        if (speaker) return speaker;
        const stored = messageSpeakerOf(this.message)?.name;
        const name = typeof stored === 'string' && stored.trim() ? stored.trim() : (typeof this.message?.name === 'string' ? this.message.name.trim() : '');
        if (name) return name;
        return this.chat?.characterName || 'Character';
      },
      avatarKey(segment) {
        return segment?.avatarUrl || segment?.id || 'unknown';
      },
      avatarUrl(segment) {
        if (segment?.avatarUrl) return segment.avatarUrl;
        return segment?.id ? `/api/characters/${encodeURIComponent(segment.id)}/avatar` : '';
      },
      showAvatar(segment) {
        return Boolean(this.avatarUrl(segment)) && !this.failedAvatars[this.avatarKey(segment)];
      },
      markAvatarFailed(segment) {
        const key = this.avatarKey(segment);
        this.failedAvatars = { ...this.failedAvatars, [key]: true };
      },
      avatarInitial(segment) {
        return String(segment?.name || '').trim().charAt(0).toUpperCase() || '?';
      },
      formatDate(value) {
        if (!value) return '';
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) return String(value);
        return date.toLocaleString();
      },
      scrollToCurrent() {
        const ref = this.$refs[`swipe${this.currentIndex}`];
        const element = Array.isArray(ref) ? ref[0] : ref;
        if (element && typeof element.scrollIntoView === 'function') {
          element.scrollIntoView({ block: 'nearest' });
        }
      },
      selectEntry(event, swipeIndex) {
        const target = event.target;
        if (target && typeof target.closest === 'function' && target.closest('a, button, summary, input, select, textarea, label, details')) {
          return;
        }
        const selection = typeof window !== 'undefined' && typeof window.getSelection === 'function'
          ? window.getSelection()
          : null;
        if (selection && !selection.isCollapsed && String(selection.toString()).trim()) return;
        this.choose(swipeIndex);
      },
      async choose(swipeIndex) {
        if (this.selecting !== null || this.deleting !== null || api.activity.busy.value) return;
        if (swipeIndex === this.currentIndex) return;
        const message = api.messages.get()[this.index];
        if (!message || !Array.isArray(message.swipes)) return;
        if (swipeIndex < 0 || swipeIndex >= message.swipes.length) return;
        this.selecting = swipeIndex;
        try {
          await api.messages.selectSwipe(this.index, swipeIndex);
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          this.selecting = null;
        }
      },
      async remove(swipeIndex) {
        if (this.deleting !== null || this.selecting !== null || api.activity.busy.value) return;
        const message = api.messages.get()[this.index];
        if (!message || !Array.isArray(message.swipes) || message.swipes.length < 2) return;
        if (swipeIndex < 0 || swipeIndex >= message.swipes.length) return;
        this.deleting = swipeIndex;
        try {
          await api.messages.deleteSwipe(this.index, swipeIndex);
        } catch (error) {
          api.ui.notify(error.message);
        } finally {
          this.deleting = null;
        }
      }
    }
  };

  function openSwipeTab(index) {
    api.ui.openTemporaryTab({
      label: 'Swipes',
      icon: 'icon-swipe-overview',
      component: SwipeOverviewTab,
      props: { index }
    });
  }

  function openFromCounter(event) {
    const index = swipeCounterIndex(event.target);
    if (index === null) return;
    openSwipeTab(index);
  }

  document.addEventListener('click', openFromCounter);

  return () => {
    document.removeEventListener('click', openFromCounter);
  };
}
