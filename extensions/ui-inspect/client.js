import { inspectAtlas, searchAtlasPage } from './atlas.js';
import { buildUiAtlas } from './ui-atlas.js';

const UI_SEARCH_TOOL_ID = 'ui_search';
const UI_INSPECT_TOOL_ID = 'ui_inspect';
const UI_TOOL_GROUP = {
  id: 'ui',
  name: 'UI inspection',
  description: 'Search and inspect the application interface.',
  summary: 'Search and inspect app UI labels and elements.'
};

function formatAtlasSearch(query, page) {
  const label = JSON.stringify(String(query ?? ''));
  if (page.total === 0) return `No matches for ${label}.`;
  if (page.results.length === 0) {
    return `No matches for ${label} at offset ${page.offset} (${page.total} total). Use a smaller offset.`;
  }
  const start = page.offset + 1;
  const end = page.offset + page.results.length;
  const lines = [`Matches ${start}-${end} of ${page.total} for ${label}:`, ''];
  for (const item of page.results) lines.push(`${item.text}: \`${item.selector}\``);
  if (end < page.total) lines.push('', `Showing ${start}-${end} of ${page.total}. Use offset=${end} for more.`);
  return lines.join('\n');
}

export function setup(api) {
  const disposers = [
    api.ui.registerAtlasBuilder(rootVm => buildUiAtlas(rootVm)),
    api.tools.register({
      id: UI_SEARCH_TOOL_ID,
      name: UI_SEARCH_TOOL_ID,
      hidden: true,
      group: UI_TOOL_GROUP,
      description: 'Search the user interface text, labels, tooltips, settings, and controls across the app, including tabs and dialogs that are not currently open. Returns matching snippets with unique CSS selectors. Use ui_inspect to see one selector\'s rendered HTML.',
      summary: 'Search app UI labels and controls and return CSS selectors.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'JavaScript regular expression pattern to search for in UI text.'
          },
          flags: {
            type: 'string',
            description: 'Regular expression flags. Defaults to i.',
            default: 'i'
          },
          offset: {
            type: 'integer',
            minimum: 0,
            default: 0,
            description: 'Number of matches to skip for paging.'
          },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: 30,
            default: 10,
            description: 'Maximum number of matches to return.'
          }
        },
        required: ['query'],
        additionalProperties: false
      },
      async execute(args) {
        const query = typeof args?.query === 'string' ? args.query : '';
        if (!query.trim()) throw new Error('query is required');
        const html = await api.ui.buildAtlasHtml();
        const page = searchAtlasPage(query, {
          html,
          regex: true,
          flags: typeof args?.flags === 'string' ? args.flags : undefined,
          offset: args?.offset,
          limit: args?.limit
        });
        return { content: formatAtlasSearch(query, page) };
      }
    }),
    api.tools.register({
      id: UI_INSPECT_TOOL_ID,
      name: UI_INSPECT_TOOL_ID,
      hidden: true,
      group: UI_TOOL_GROUP,
      description: 'Return the rendered HTML of one UI element by a unique CSS selector from ui_search, including current field values with sensitive password, secret, and API key values removed, plus a bounded amount of surrounding text.',
      summary: 'Inspect one UI element\'s rendered HTML by CSS selector.',
      parameters: {
        type: 'object',
        properties: {
          selector: {
            type: 'string',
            description: 'Unique CSS selector previously returned by ui_search.'
          },
          maxChars: {
            type: 'integer',
            minimum: 200,
            maximum: 16000,
            default: 4000,
            description: 'Maximum number of HTML characters to return.'
          },
          contextChars: {
            type: 'integer',
            minimum: 0,
            maximum: 500,
            default: 120,
            description: 'Number of surrounding text characters to include on each side.'
          }
        },
        required: ['selector'],
        additionalProperties: false
      },
      async execute(args) {
        const selector = typeof args?.selector === 'string' ? args.selector.trim() : '';
        if (!selector) throw new Error('selector is required');
        const html = await api.ui.buildAtlasHtml();
        return {
          content: inspectAtlas(selector, {
            html,
            maxChars: args?.maxChars,
            contextChars: args?.contextChars
          })
        };
      }
    })
  ];
  return () => {
    for (const dispose of disposers.reverse()) dispose();
  };
}
