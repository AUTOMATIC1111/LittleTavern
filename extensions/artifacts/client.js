import {
  createArtifactResolver,
  describeArtifactObjects,
  describeArtifactTags,
  objectAliases,
  parseArtifact
} from './format.js';

const TOOL_ID = 'artifact';
const TOOL_NAME = 'artifact';
const PARAMETER = 'content';
const CATALOG_URL = '/api/extensions/artifacts/catalog';

const EXAMPLE = `<artifact>
receipt: thermal, crumpled
# STARLIGHT DINER
2x Black Coffee          $6.00
1x Cherry Pie            $5.50
------------------------------
TOTAL                   $11.50
footer: Thank you, come again!
</artifact>`;

const injectedStyles = new Map();

function injectStyle(className, css) {
  if (!className || !css || injectedStyles.has(className)) return;
  if (typeof document === 'undefined') return;

  const style = document.createElement('style');
  style.dataset.artifactSkin = className;
  style.textContent = css;
  document.head.appendChild(style);
  injectedStyles.set(className, style);
}

function clearInjectedStyles() {
  for (const style of injectedStyles.values()) {
    style.remove?.();
  }
  injectedStyles.clear();
}

function description(objectList, tagList) {
  return `Place an in-world artifact such as a note, receipt, sign, screen, tag, ticket, or label. The user sees it rendered as one physical object.

Write one inline macro in the shape shown in the example. First line: object id, then optional tags after a colon. Tags are visual hints for color, material, wear, typeface, or mood. Prefer the tag words listed below; other obvious words are matched approximately. If no skin fits a tag, the closest one is used.

The title, body, and footer are all part of the object itself, as if it were being photographed: the title is its heading, the body its main text, and the footer its final printed or displayed line. The title and footer are optional; omit either if the object wouldn't have one. When present, the footer must be text the object would actually carry: fine print, totals, serial numbers, dates, addresses, disclaimers, sign-offs, or the equivalent. It must never describe, label, caption, or explain the object, its origin, its condition, or its significance to the reader. The title follows the same rule: it must be a heading printed on the object, not a label for it. No invisible narrator: if a line would only make sense as a note beside the object or a message from the author, it does not belong in the artifact at all.

Second line: optional title, only when it starts with "# ".
Last line: optional footer, only when it starts with "footer: ".
Everything between is the body. Spaces and line breaks are preserved, so align columns with spaces. Do not use Markdown, code fences, tables, or images. Keep artifacts short, under about 15 lines.
Do not repeat the artifact text in your reply, and do not use the title or footer for narration or commentary.

Objects:
${objectList}

Tags: ${tagList}`;
}

function artifactContent(part) {
  const raw = typeof part?.arguments === 'string' ? part.arguments.trim() : '';
  if (!raw) return '';
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      if (typeof value.content === 'string') return value.content;
      if (typeof value.artifact === 'string') return value.artifact;
      if (typeof value.text === 'string') return value.text;
    }
  } catch {}
  return raw;
}

function createArtifactCard({ aliases, resolver, styles }) {
  return {
    props: ['part'],
    computed: {
      artifact() {
        const content = artifactContent(this.part);
        const parsed = parseArtifact(content, aliases);
        const seed = this.part?.callId || parsed.candidate || parsed.type || '';
        const skin = resolver.resolve(parsed, seed);
        return { ...parsed, skin };
      },
      visible() {
        return Boolean(this.artifact.header || this.artifact.body || this.artifact.footer);
      }
    },
    watch: {
      'artifact.skin': {
        immediate: true,
        handler(skin) {
          injectStyle(skin, styles.get(skin));
        }
      }
    },
    template: `
      <div v-if="visible" class="artifact-message">
        <div class="artifact" :class="artifact.skin">
          <div class="artifact__surface">
            <div v-if="artifact.header" class="artifact__header">{{ artifact.header }}</div>
            <div v-if="artifact.body" class="artifact__body">{{ artifact.body }}</div>
            <div v-if="artifact.footer" class="artifact__footer">{{ artifact.footer }}</div>
          </div>
        </div>
      </div>
    `
  };
}

export function createArtifactTool(catalog) {
  const objects = Array.isArray(catalog?.objects) ? catalog.objects : [];
  const skins = Array.isArray(catalog?.skins) ? catalog.skins : [];
  const tagSynonyms = catalog?.tagSynonyms && typeof catalog.tagSynonyms === 'object' ? catalog.tagSynonyms : {};
  const aliases = objectAliases(objects);
  const resolver = createArtifactResolver(objects, skins, tagSynonyms);
  const styles = new Map(skins.map(skin => [skin.className, skin.css]));

  return {
    id: TOOL_ID,
    name: TOOL_NAME,
    inline: true,
    blockBreak: true,
    description: description(describeArtifactObjects(objects), describeArtifactTags(skins)),
    summary: 'Place an in-world artifact rendered as a themed object in the chat.',
    pendingLabel: 'Placing artifact',
    parameters: {
      type: 'object',
      properties: {
        [PARAMETER]: {
          type: 'string',
          description: 'Object and tags line, optional # title, plain-text body, optional footer: line.'
        }
      },
      required: [PARAMETER],
      additionalProperties: false
    },
    inlineExample: EXAMPLE,
    component: createArtifactCard({ aliases, resolver, styles }),
    preview() {
      return { content: '', display: '' };
    },
    execute() {
      return { content: '', display: '' };
    }
  };
}

async function fetchCatalog() {
  const response = await fetch(CATALOG_URL, { headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error(`Artifact catalog request failed with ${response.status}`);
  return response.json();
}

export async function setup(api) {
  let catalog;
  try {
    catalog = await fetchCatalog();
  } catch (error) {
    console.error('Failed to load the artifact catalog', error);
    return () => {};
  }

  if (!Array.isArray(catalog?.skins) || catalog.skins.length === 0) return () => {};
  const dispose = api.tools.register(createArtifactTool(catalog));
  return () => {
    dispose();
    clearInjectedStyles();
  };
}
