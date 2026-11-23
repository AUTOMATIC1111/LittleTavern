import { buildChanges } from './diff.js';
import { fieldValue, fieldsFor, readFields, readTool, replaceTool, setTool, systemPrompt } from './fields.js';

const AVATAR_NOTE = 'The attached image is the character avatar. It is added as visual context and represents how the user sees the character.';

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(blob);
  });
}

async function avatarImageDataUrl(url, signal) {
  const value = String(url ?? '').trim();
  if (!value) return '';
  if (/^data:image\//i.test(value)) return value;
  try {
    const response = await fetch(value, { cache: 'no-store', signal });
    if (!response.ok) return '';
    const blob = await response.blob();
    if (!String(blob?.type || '').startsWith('image/')) return '';
    return await blobToDataUrl(blob);
  } catch {
    return '';
  }
}

function createComponent(api) {
  return {
    name: 'AiEditTab',
    props: {
      form: { type: Object, required: true },
      original: { type: Object, default: null },
      reasoningMode: { type: String, default: 'streaming' },
      avatarUrl: { type: String, default: '' }
    },
    data() {
      return {
        request: '',
        fieldIds: ['description', 'personality', 'scenario', 'mes_example'],
        showAvatar: true,
        running: false,
        reasoning: '',
        reasoningOverride: null,
        text: '',
        timeline: [],
        changes: null,
        error: '',
        notice: '',
        controller: null
      };
    },
    computed: {
      fieldOptions() {
        return fieldsFor(this.form).map(field => ({ id: field.id, label: field.label }));
      },
      selectedFields() {
        const fields = fieldsFor(this.form);
        return fields.filter(field => this.fieldIds.includes(field.id));
      },
      canRun() {
        return !this.running
          && String(this.request ?? '').trim().length > 0
          && this.selectedFields.length > 0;
      },
      hasReasoning() {
        return this.timeline.some(item => item.type === 'reasoning' && String(item.text ?? '').trim());
      },
      reasoningOpen() {
        if (this.reasoningOverride !== null) return this.reasoningOverride;
        return this.reasoningMode === 'always' || (this.reasoningMode === 'streaming' && this.running);
      },
      visibleTimeline() {
        return this.timeline.filter(item => item.type !== 'reasoning' || this.reasoningOpen);
      }
    },
    watch: {
      form() {
        this.resetEdit();
      },
      reasoningMode() {
        this.reasoningOverride = null;
      }
    },
    methods: {
      resetEdit() {
        this.controller?.abort();
        this.controller = null;
        this.running = false;
        this.request = '';
        this.reasoning = '';
        this.reasoningOverride = null;
        this.text = '';
        this.timeline = [];
        this.changes = null;
        this.error = '';
        this.notice = '';
      },
      stopEdit() {
        this.controller?.abort();
      },
      selectAll() {
        if (this.running) return;
        this.fieldIds = fieldsFor(this.form).map(field => field.id);
      },
      clearSelection() {
        if (this.running) return;
        this.fieldIds = [];
      },
      toggleReasoning() {
        this.reasoningOverride = !this.reasoningOpen;
      },
      renderMarkdown(text) {
        return api.ui.renderMarkdown(text);
      },
      argumentsPreview(value) {
        const raw = String(value ?? '').trim();
        if (!raw) return '';
        let values;
        try {
          const parsed = JSON.parse(raw);
          values = parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? Object.values(parsed)
            : [parsed];
        } catch {
          values = [raw];
        }
        const text = values
          .filter(item => item !== undefined && item !== null)
          .map(item => (typeof item === 'string' ? item : JSON.stringify(item)).replace(/\s+/g, ' ').trim())
          .filter(Boolean)
          .join(', ');
        if (!text) return '';
        return text.length > 50 ? `${text.slice(0, 50)}...` : text;
      },
      appendTimeline(type, text) {
        if (!text) return;
        const last = this.timeline[this.timeline.length - 1];
        if (last && last.type === type) {
          last.text += text;
          return;
        }
        this.timeline.push({ type, text });
      },
      pushTool(part) {
        this.timeline.push({
          type: 'tool',
          callId: part.callId,
          name: part.name,
          arguments: part.arguments || '',
          argumentsPreview: this.argumentsPreview(part.arguments),
          status: 'Running',
          error: '',
          result: ''
        });
      },
      updateTool(part) {
        const call = this.timeline.find(item => item.type === 'tool' && item.callId === part.callId);
        const value = {
          type: 'tool',
          callId: part.callId,
          name: part.name,
          arguments: part.arguments || '',
          argumentsPreview: this.argumentsPreview(part.arguments),
          status: part.error ? 'Failed' : 'Done',
          error: part.error || '',
          result: part.error || part.display || part.result || ''
        };
        if (call) Object.assign(call, value);
        else this.timeline.push(value);
      },
      async runEdit() {
        if (this.running) return;
        const request = String(this.request ?? '').trim();
        if (!request) {
          this.error = 'Write an edit request first.';
          return;
        }
        const selected = this.selectedFields;
        if (selected.length === 0) {
          this.error = 'Select at least one part to edit.';
          return;
        }

        this.error = '';
        this.notice = '';
        this.changes = null;
        this.reasoning = '';
        this.reasoningOverride = null;
        this.text = '';
        this.timeline = [];
        this.running = true;

        const base = {};
        const values = {};
        for (const field of selected) {
          const value = fieldValue(field, this.form);
          base[field.id] = value;
          values[field.id] = value;
        }

        const allFields = readFields(this.form);
        const tools = [
          readTool(this.form, values, allFields),
          setTool(selected, values),
          replaceTool(selected, values)
        ];
        const toolMap = new Map(tools.map(tool => [tool.name, tool]));
        const controller = new AbortController();
        this.controller = controller;
        api.activity.begin('aiedit');
        const removeCancel = api.activity.registerCancel(() => controller.abort());
        let avatarDataUrl = '';
        if (this.showAvatar && this.avatarUrl) {
          try {
            const support = await api.providers.visionSupport();
            if (support?.vision === true) avatarDataUrl = await avatarImageDataUrl(this.avatarUrl, controller.signal);
          } catch {}
          if (controller.signal.aborted) {
            removeCancel();
            api.activity.end('aiedit');
            this.running = false;
            this.controller = null;
            return;
          }
        }
        const userContent = avatarDataUrl
          ? [
              { type: 'text', text: `${request}\n\n${AVATAR_NOTE}` },
              { type: 'image_url', image_url: { url: avatarDataUrl } }
            ]
          : request;
        const conversation = [
          { role: 'system', content: systemPrompt(this.form, values, allFields) },
          { role: 'user', content: userContent }
        ];

        try {
          let rounds = 0;
          let callCounter = 0;
          while (true) {
            const pending = new Map();
            let roundText = '';
            let roundReasoning = '';
            await api.generate.stream(conversation, {
              signal: controller.signal,
              tools: tools.map(tool => tool.definition),
              onEvent: event => {
                if (event.type === 'delta') {
                  roundText += event.text;
                  this.text += event.text;
                  this.appendTimeline('text', event.text);
                  return;
                }
                if (event.type === 'reasoning') {
                  roundReasoning += event.text;
                  this.reasoning += event.text;
                  this.appendTimeline('reasoning', event.text);
                  return;
                }
                if (event.type === 'tool_call') {
                  const index = Number.isInteger(event.index) ? event.index : 0;
                  let call = pending.get(index);
                  if (!call) {
                    call = { index, id: '', name: '', arguments: '' };
                    pending.set(index, call);
                  }
                  if (typeof event.id === 'string' && event.id) call.id = event.id;
                  if (typeof event.name === 'string' && event.name) call.name = event.name;
                  if (typeof event.argumentsDelta === 'string') call.arguments += event.argumentsDelta;
                  return;
                }
                if (event.type === 'error') throw new Error(event.error || 'Generation failed');
              }
            });

            const calls = [...pending.values()]
              .filter(call => call.name)
              .sort((left, right) => left.index - right.index);
            if (calls.length === 0) break;

            rounds += 1;
            if (rounds > 8) {
              this.error = 'Tool call limit reached.';
              break;
            }

            for (const call of calls) {
              if (!call.id) call.id = `call-${Date.now()}-${++callCounter}`;
            }

            const assistantMessage = {
              role: 'assistant',
              content: roundText || null,
              tool_calls: calls.map(call => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: call.arguments || '{}' }
              }))
            };
            if (roundReasoning.trim()) assistantMessage.reasoning_content = roundReasoning;
            conversation.push(assistantMessage);

            for (const call of calls) {
              const tool = toolMap.get(call.name);
              let result = '';
              let display = '';
              let toolError = '';
              this.pushTool({ callId: call.id, name: call.name, arguments: call.arguments });
              if (!tool) {
                toolError = `Unknown tool: ${call.name}`;
                result = `Error: ${toolError}`;
                display = result;
              } else {
                try {
                  const args = call.arguments.trim() ? JSON.parse(call.arguments) : {};
                  const output = await tool.execute(args);
                  result = String(output?.content ?? output?.display ?? '');
                  display = result;
                } catch (error) {
                  toolError = error?.message || 'Tool failed';
                  result = `Error: ${toolError}`;
                  display = result;
                }
              }
              conversation.push({ role: 'tool', tool_call_id: call.id, content: result });
              this.updateTool({
                callId: call.id,
                name: call.name,
                arguments: call.arguments,
                result,
                display,
                error: toolError
              });
            }
          }

          if (controller.signal.aborted) return;
          this.changes = buildChanges(selected, base, values);
          if (this.changes.length === 0) this.notice = 'The model did not change any selected field.';
        } catch (error) {
          if (!controller.signal.aborted) this.error = error?.message || 'AI edit failed';
        } finally {
          removeCancel();
          api.activity.end('aiedit');
          this.running = false;
          this.controller = null;
        }
      },
      acceptChanges() {
        if (!this.changes || this.changes.length === 0) return;
        for (const change of this.changes) {
          if (Number.isInteger(change.greetingIndex)) {
            if (change.greetingIndex === 0) {
              this.form.first_mes = change.after;
            } else if (change.greetingIndex - 1 < this.form.alternate_greetings.length) {
              this.form.alternate_greetings[change.greetingIndex - 1] = change.after;
            }
            continue;
          }
          this.form[change.id] = change.after;
        }
        this.changes = null;
        this.notice = 'Changes applied. Save the card to keep them.';
      },
      rejectChanges() {
        this.changes = null;
        this.notice = '';
      }
    },
    template: `
      <div class="ai-edit">
        <label class="ui-card">
          <div class="field-head">
            <span>Request</span>
          </div>
          <textarea v-autosize v-model="request" rows="3" aria-label="AI edit request" placeholder="Describe what should change..." :disabled="running"></textarea>
        </label>
        <div class="ui-card ai-edit-fields">
          <div class="ai-edit-fields-head">
            <span class="persona-field-title">Allow editing</span>
            <div class="ai-edit-select-actions">
              <button type="button" class="btn btn-ghost btn-sm" :disabled="running" @click="selectAll">Select all</button>
              <button type="button" class="btn btn-ghost btn-sm" :disabled="running" @click="clearSelection">Clear</button>
            </div>
          </div>
          <div class="ai-edit-field-list">
            <label v-for="field in fieldOptions" :key="field.id" class="checkbox">
              <input v-model="fieldIds" type="checkbox" :value="field.id" :disabled="running">
              <span>{{ field.label }}</span>
            </label>
          </div>
          <label v-if="avatarUrl" class="checkbox ai-edit-avatar-toggle">
            <input v-model="showAvatar" type="checkbox" :disabled="running">
            <span>Show avatar to the model.</span>
          </label>
        </div>
        <div class="ai-edit-actions">
          <button v-if="!running" type="button" class="btn btn-secondary" :disabled="!canRun" @click="runEdit">Edit with AI</button>
          <button v-if="running" type="button" class="btn btn-ghost btn-sm" @click="stopEdit">Stop</button>
        </div>
        <p v-if="error" class="error">{{ error }}</p>
        <details open class="ai-edit-section">
          <summary class="section-heading">Output</summary>
          <div class="ai-edit-section-body">
            <button v-if="hasReasoning" type="button" class="message-action reasoning-toggle ai-edit-reasoning-toggle" :class="{ open: reasoningOpen }" :aria-expanded="reasoningOpen" title="Toggle reasoning" @click="toggleReasoning">
              <span class="icon icon-chevron" aria-hidden="true"></span>
              <span>Reasoning</span>
            </button>
            <div v-if="visibleTimeline.length" class="ai-edit-progress">
              <template v-for="(item, index) in visibleTimeline" :key="index">
                <div v-if="item.type === 'reasoning'" class="reasoning-block">
                  <div class="reasoning-header"><span>Reasoning</span></div>
                  <div class="markdown-content reasoning-body" v-html="renderMarkdown(item.text)"></div>
                </div>
                <div v-else-if="item.type === 'text'" class="markdown-content ai-edit-response" v-html="renderMarkdown(item.text)"></div>
                <details v-else class="ai-tool" :class="{ 'tool-error': item.error }">
                  <summary>{{ item.name }}{{ item.argumentsPreview ? ' (' + item.argumentsPreview + ')' : '' }}</summary>
                  <div class="ai-tool-body">
                    <div class="ai-tool-label">Arguments</div>
                    <pre class="ai-tool-code">{{ item.arguments || '{}' }}</pre>
                    <div class="ai-tool-label">Result</div>
                    <pre class="ai-tool-code">{{ item.result || '' }}</pre>
                  </div>
                </details>
              </template>
            </div>
          </div>
        </details>
        <details open class="ai-edit-section">
          <summary class="section-heading">Results</summary>
          <div class="ai-edit-section-body">
            <p v-if="notice" class="muted">{{ notice }}</p>
            <div v-if="changes" class="ai-edit-diff">
              <p v-if="changes.length === 0" class="muted">No changes were proposed.</p>
              <template v-else>
                <div v-for="change in changes" :key="change.id" class="ai-diff-block">
                  <div class="ai-diff-title">{{ change.label }}</div>
                  <div class="ai-diff-lines">
                    <div v-for="(line, index) in change.lines" :key="index" class="ai-diff-line" :class="'ai-diff-' + line.type">{{ line.type === 'gap' ? '...' : (line.text || ' ') }}</div>
                  </div>
                </div>
                <div class="ai-diff-actions">
                  <button type="button" class="btn btn-primary" @click="acceptChanges">Accept</button>
                  <button type="button" class="btn btn-ghost btn-sm" @click="rejectChanges">Reject</button>
                </div>
              </template>
            </div>
          </div>
        </details>
      </div>
    `
  };
}

export { createComponent };

export async function setup(api) {
  return api.ui.registerCharacterEditTab({
    id: 'aiedit',
    label: 'AI edit',
    description: 'Revise this card with an AI assistant.',
    icon: 'icon-char-ai',
    component: createComponent(api),
    order: 100
  });
}
