import { formatHeaderLines, isPlainHttpUrl, parseFieldLines, serverKey } from './config.js';

export function createPanel({ settings, state, refreshTools, refreshServer }) {
  function idleStatus() {
    return { phase: 'idle', tools: [], error: '' };
  }

  return {
    name: 'McpSettingsPanel',
    data() {
      return {
        rows: [],
        refreshing: false,
        refreshingRows: {},
        rowSeed: 0
      };
    },
    created() {
      this.rows = settings.draft.servers.map(server => this.makeRow(server, false));
    },
    computed: {
      draftServers() {
        return settings.draft.servers;
      },
      ownerServers() {
        return state.ownerServers;
      },
      ownerError() {
        return state.ownerError;
      }
    },
    watch: {
      draftServers() {
        this.syncRows();
      }
    },
    methods: {
      makeRow(server, expanded) {
        this.rowSeed += 1;
        return {
          key: `mcp-row-${this.rowSeed}`,
          server,
          headers: formatHeaderLines(server.headers),
          expanded: expanded === true
        };
      },
      syncRows() {
        const expanded = this.rows.map(row => row.expanded);
        this.rows = settings.draft.servers.map((server, index) => this.makeRow(server, expanded[index] === true));
      },
      appliedServer(row) {
        if (!row.server.id) return null;
        return settings.applied.servers.find(server => server.id === row.server.id) || null;
      },
      fieldChanged(row, field) {
        const applied = this.appliedServer(row);
        if (!applied) return true;
        if (field === 'headers') return row.headers !== formatHeaderLines(applied.headers);
        if (field === 'timeout') return Number(row.server.timeout) !== applied.timeout;
        return String(row.server[field] ?? '') !== String(applied[field] ?? '');
      },
      isPlainHttp(url) {
        return isPlainHttpUrl(url);
      },
      statusOf(entity) {
        const server = entity.server || entity;
        if (!server.id) return idleStatus();
        const owner = entity.owner === true;
        return state.status[serverKey({ owner, id: server.id })] || idleStatus();
      },
      statusLabel(entity) {
        const server = entity.server || entity;
        const status = this.statusOf(entity);
        if (!server.id) return 'Not saved';
        if (status.phase === 'loading') return 'Connecting...';
        if (status.phase === 'error') return 'Connection failed';
        if (status.phase === 'ready') return 'Connected';
        return 'Not connected';
      },
      statusError(entity) {
        return this.statusOf(entity).error || '';
      },
      add() {
        settings.draft.servers.push({ id: '', name: '', transport: 'http', url: '', headers: {}, timeout: 180 });
        const server = settings.draft.servers[settings.draft.servers.length - 1];
        this.rows.push(this.makeRow(server, true));
      },
      toggle(row) {
        row.expanded = !row.expanded;
      },
      updateHeaders(row, event) {
        row.headers = event.target.value;
        row.server.headers = parseFieldLines(row.headers);
      },
      isRefreshing(key) {
        return this.refreshingRows[key] === true;
      },
      async refreshEntity(server, key) {
        if (!server || this.refreshingRows[key]) return;
        this.refreshingRows[key] = true;
        try {
          await refreshServer(server);
        } finally {
          this.refreshingRows[key] = false;
        }
      },
      refreshRow(row) {
        return this.refreshEntity(this.appliedServer(row), row.key);
      },
      async refresh() {
        if (this.refreshing) return;
        this.refreshing = true;
        try {
          await refreshTools();
        } finally {
          this.refreshing = false;
        }
      },
      remove(row) {
        const index = settings.draft.servers.indexOf(row.server);
        if (index === -1) return;
        settings.draft.servers.splice(index, 1);
        const rowIndex = this.rows.indexOf(row);
        if (rowIndex !== -1) this.rows.splice(rowIndex, 1);
      }
    },
    template: `
      <div class="mcp-panel">
        <div class="mcp-panel-intro">
          <p class="muted">
            Connect HTTP MCP servers and offer their tools to the model.
            Command servers are configured by the server owner in mcp.json.
            Enable the tools you want in the Tools tab after adding a server.
          </p>
          <div class="mcp-panel-actions">
            <icon-button
              icon="icon-refresh"
              label="Refresh tools"
              :title="refreshing ? 'Refreshing...' : 'Refresh tools'"
              :disabled="refreshing"
              @click="refresh"
            ></icon-button>
            <button type="button" class="btn btn-primary btn-sm" @click="add">Add server</button>
          </div>
        </div>

        <p v-if="ownerError" class="error mcp-server-error">Could not read the global MCP configuration: {{ ownerError }}</p>

        <template v-if="ownerServers.length">
          <span class="mcp-section-label">Global</span>
          <div v-for="server in ownerServers" :key="'owner:' + server.id" class="ui-card mcp-server">
            <div class="mcp-server-head">
              <div class="mcp-server-heading">
                <span class="mcp-server-name">{{ server.name }}</span>
                <span class="mcp-server-meta">{{ statusLabel(server) }}</span>
              </div>
              <div class="mcp-server-actions">
                <icon-button
                  icon="icon-refresh"
                  label="Refresh tools"
                  :title="isRefreshing('owner:' + server.id) ? 'Refreshing...' : 'Refresh tools'"
                  :disabled="isRefreshing('owner:' + server.id)"
                  @click="refreshEntity(server, 'owner:' + server.id)"
                ></icon-button>
              </div>
            </div>
            <p v-if="statusError(server)" class="error mcp-server-error">{{ statusError(server) }}</p>
            <details v-if="statusOf(server).tools && statusOf(server).tools.length" class="mcp-server-tools">
              <summary>
                <span class="icon icon-chevron mcp-tools-chevron" aria-hidden="true"></span>
                <span>{{ statusOf(server).tools.length }} tool{{ statusOf(server).tools.length === 1 ? '' : 's' }}</span>
              </summary>
              <ul>
                <li v-for="tool in statusOf(server).tools" :key="tool.name">{{ tool.name }}</li>
              </ul>
            </details>
          </div>
        </template>

        <span v-if="rows.length" class="mcp-section-label">Yours</span>

        <div v-for="row in rows" :key="row.key" class="ui-card mcp-server">
          <div class="mcp-server-head">
            <button type="button" class="mcp-server-toggle" :class="{ open: row.expanded }" :aria-expanded="row.expanded" @click="toggle(row)">
              <span class="icon icon-chevron mcp-server-chevron" aria-hidden="true"></span>
              <span class="mcp-server-heading">
                <span class="mcp-server-name">{{ row.server.name || 'New server' }}</span>
                <span class="mcp-server-meta">{{ statusLabel(row) }}</span>
              </span>
            </button>
            <div class="mcp-server-actions">
              <icon-button
                icon="icon-refresh"
                label="Refresh tools"
                :title="!appliedServer(row) ? 'Apply the server before refreshing' : (isRefreshing(row.key) ? 'Refreshing...' : 'Refresh tools')"
                :disabled="isRefreshing(row.key) || !appliedServer(row)"
                @click="refreshRow(row)"
              ></icon-button>
              <icon-button icon="icon-delete" label="Remove server" @click="remove(row)"></icon-button>
            </div>
          </div>

          <div v-show="row.expanded" class="mcp-server-body">
            <settings-field tag="label" label="Name" :changed="fieldChanged(row, 'name')">
              <input v-model.trim="row.server.name" type="text" maxlength="80" placeholder="Remote MCP" aria-label="Server name">
            </settings-field>

            <settings-field tag="label" label="URL" :changed="fieldChanged(row, 'url')">
              <template #head>
                <span v-if="isPlainHttp(row.server.url)" class="mcp-url-warning">Plain HTTP</span>
              </template>
              <input v-model.trim="row.server.url" type="url" placeholder="https://example.com/mcp" aria-label="Server URL">
            </settings-field>

            <settings-field tag="label" label="Headers" :changed="fieldChanged(row, 'headers')">
              <textarea :value="row.headers" rows="3" spellcheck="false" placeholder="Authorization: Bearer token" aria-label="Server headers" data-sensitive @input="updateHeaders(row, $event)"></textarea>
              <small>One Name: value per line.</small>
            </settings-field>

            <settings-field tag="label" label="Timeout" :changed="fieldChanged(row, 'timeout')">
              <slider-input v-model="row.server.timeout" :min="5" :max="600" :step="5" unit="s" input-label="Timeout in seconds"></slider-input>
            </settings-field>
          </div>

          <p v-if="statusError(row)" class="error mcp-server-error">{{ statusError(row) }}</p>

          <details v-if="statusOf(row).tools && statusOf(row).tools.length" class="mcp-server-tools">
            <summary>
              <span class="icon icon-chevron mcp-tools-chevron" aria-hidden="true"></span>
              <span>{{ statusOf(row).tools.length }} tool{{ statusOf(row).tools.length === 1 ? '' : 's' }}</span>
            </summary>
            <ul>
              <li v-for="tool in statusOf(row).tools" :key="tool.name">{{ tool.name }}</li>
            </ul>
          </details>
        </div>

        <empty-state v-if="!rows.length && !ownerServers.length" icon="icon-tab-tools" compact>No MCP servers yet.<template #hint>Add an HTTP server to offer its tools to the model.</template></empty-state>
      </div>
    `
  };
}
