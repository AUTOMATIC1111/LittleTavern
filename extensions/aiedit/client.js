import { buildChanges } from './diff.js';
import { fieldValue, fieldsFor, readFields, readTool, replaceTool, setTool, systemPrompt } from './fields.js';

function createComponent(api) {
  return {
    name: 'AiEditTab',
    props: {
      form: { type: Object, required: true },
      original: { type: Object, default: null },
      reasoningMode: { type: String, default: 'streaming' }
    },
    data() {
      return {
        request: '',
        fieldIds: ['description', 'personality', 'scenario', 'mes_example'],
        running: false,
        reasoning: '',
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
      visibleTimeline() {
        const showReasoning = this.reasoningMode === 'always' || (this.reasoningMode === 'streaming' && this.running);
        return this.timeline.filter(item => item.type !== 'reasoning' || showReasoning);
      }
    },
    watch: {
      form() {
        this.resetEdit();
      }
    },
    methods: {
      resetEdit() {
        this.controller?.abort();
        this.controller = null;
        this.running = false;
        this.request = '';
        this.reasoning = '';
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
        const conversation = [
          { role: 'system', content: systemPrompt(this.form, values, allFields) },
          { role: 'user', content: request }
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
        <label>
          <div class="field-head">
            <span>Request</span>
          </div>
          <textarea v-autosize v-model="request" rows="3" aria-label="AI edit request" placeholder="Describe what should change..." :disabled="running"></textarea>
        </label>
        <div class="ai-edit-fields">
          <div class="ai-edit-fields-head">
            <span class="persona-field-title">Apply to</span>
            <div class="ai-edit-select-actions">
              <button type="button" class="ghost" :disabled="running" @click="selectAll">Select all</button>
              <button type="button" class="ghost" :disabled="running" @click="clearSelection">Clear</button>
            </div>
          </div>
          <div class="ai-edit-field-list">
            <label v-for="field in fieldOptions" :key="field.id" class="checkbox">
              <input v-model="fieldIds" type="checkbox" :value="field.id" :disabled="running">
              <span>{{ field.label }}</span>
            </label>
          </div>
        </div>
        <div class="ai-edit-actions">
          <button v-if="!running" type="button" class="secondary-button" :disabled="!canRun" @click="runEdit">Edit with AI</button>
          <button v-if="running" type="button" class="ghost" @click="stopEdit">Stop</button>
        </div>
        <p v-if="error" class="error">{{ error }}</p>
        <details open class="ai-edit-section">
          <summary>Output</summary>
          <div class="ai-edit-section-body">
            <div v-if="visibleTimeline.length" class="ai-edit-progress">
              <template v-for="(item, index) in visibleTimeline" :key="index">
                <div v-if="item.type === 'reasoning'" class="reasoning-block">
                  <div class="reasoning-header"><span>Reasoning</span></div>
                  <div class="reasoning-body" v-html="renderMarkdown(item.text)"></div>
                </div>
                <div v-else-if="item.type === 'text'" class="ai-edit-response">{{ item.text }}</div>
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
          <summary>Results</summary>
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
                  <button type="button" class="primary-button" @click="acceptChanges">Accept</button>
                  <button type="button" class="ghost" @click="rejectChanges">Reject</button>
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
