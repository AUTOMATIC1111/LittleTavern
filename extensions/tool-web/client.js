const BASE = '/api/extensions/tool-web';
const GROUP = {
  id: 'web',
  name: 'Web',
  description: 'Search the web and read page text.',
  summary: 'Web search and page reading tools.'
};

async function post(path, body) {
  let response;
  try {
    response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch (error) {
    throw new Error(`Web request failed: ${error.message}`);
  }

  let payload = null;
  const type = response.headers.get('content-type') || '';
  if (type.includes('application/json')) payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.error || `${response.status} ${response.statusText}`);
  return payload;
}

const searchTool = {
  id: 'web_search',
  name: 'web_search',
  hidden: true,
  group: GROUP,
  description: 'Search the web and return result titles, URLs, and snippets. Use it to find pages, then read them with web_fetch. Results are only returned to you, not shown to the user.',
  summary: 'Search the web and return titles, URLs, and snippets.',
  pendingLabel: 'Searching the web',
  parameters: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description: 'Search query with the entities and details you need.'
      },
      limit: {
        type: 'integer',
        description: 'Maximum number of results, from 1 to 20.',
        minimum: 1,
        maximum: 20,
        default: 8
      }
    },
    required: ['query'],
    additionalProperties: false
  },
  async execute(args) {
    const query = typeof args?.query === 'string' ? args.query.trim() : '';
    if (!query) throw new Error('query is required');
    const result = await post('/search', { query, limit: args?.limit });
    return { content: result?.markdown || 'No results found.' };
  }
};

const fetchTool = {
  id: 'web_fetch',
  name: 'web_fetch',
  hidden: true,
  group: GROUP,
  description: 'Read a web page as plain text. Links are kept as markdown and tables as markdown tables. Long pages are returned in chunks; use offset to continue where the previous result stopped. Results are only returned to you, not shown to the user.',
  summary: 'Read a page as plain text with links and tables, in chunks.',
  pendingLabel: 'Reading page',
  parameters: {
    type: 'object',
    properties: {
      url: {
        type: 'string',
        description: 'HTTP or HTTPS address of the page to read.'
      },
      offset: {
        type: 'integer',
        description: 'Character position to start from in the page text.',
        minimum: 0,
        default: 0
      },
      max_chars: {
        type: 'integer',
        description: 'Maximum number of characters to return, from 1 to 100000.',
        minimum: 1,
        maximum: 100000,
        default: 20000
      }
    },
    required: ['url'],
    additionalProperties: false
  },
  async execute(args) {
    const url = typeof args?.url === 'string' ? args.url.trim() : '';
    if (!url) throw new Error('url is required');
    const result = await post('/fetch', { url, offset: args?.offset, max_chars: args?.max_chars });
    return { content: result?.content || '' };
  }
};

export function setup(api) {
  const disposers = [
    api.tools.register(searchTool),
    api.tools.register(fetchTool)
  ];
  return () => {
    for (const dispose of disposers) dispose();
  };
}
