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
const ANIMATION_DECLARATION = /(?:^|[;{])\s*(?:-webkit-)?(?:animation|transition)(?:-[a-z-]+)?\s*:/i;
const SMIL_ANIMATION = /%3Canimate|%3Cset|<animate|<set\b/i;
const SVG_DATA_URI = /url\(\s*(["'])data:image\/svg\+xml([^,]*),([\s\S]*?)\1\s*\)/gi;

function freezeRule(className) {
  const selector = `body.freeze .artifact.${className}`;
  return `${selector}, ${selector}::before, ${selector}::after, ${selector} *, ${selector} *::before, ${selector} *::after { animation: none !important; transition: none !important; }`;
}

export function stripSmil(css) {
  return css.replace(SVG_DATA_URI, (match, quote, parameters, body) => {
    let svg;
    try {
      svg = decodeURIComponent(body);
    } catch {
      return match;
    }
    if (!/<animate|<set\b/i.test(svg)) return match;
    const stripped = svg
      .replace(/<animate(?:Transform|Motion|Color)?\b[^>]*\/>/gi, '')
      .replace(/<set\b[^>]*\/>/gi, '')
      .replace(/<animate(?:Transform|Motion|Color)?\b[^>]*>[\s\S]*?<\/animate(?:Transform|Motion|Color)?>/gi, '')
      .replace(/<set\b[^>]*>[\s\S]*?<\/set>/gi, '');
    if (stripped === svg) return match;
    return `url(${quote}data:image/svg+xml${parameters},${encodeURIComponent(stripped)}${quote})`;
  });
}

function freezeActive() {
  return typeof document !== 'undefined' && Boolean(document.body?.classList?.contains('freeze'));
}

function injectStyle(className, css) {
  if (!className || !css || injectedStyles.has(className)) return;
  if (typeof document === 'undefined') return;

  const animated = ANIMATION_DECLARATION.test(css);
  const raw = document.createElement('style');
  raw.dataset.artifactSkin = className;
  raw.textContent = animated ? `${css}\n${freezeRule(className)}` : css;
  document.head.appendChild(raw);

  let frozen = null;
  if (SMIL_ANIMATION.test(css)) {
    const stripped = stripSmil(css);
    if (stripped !== css) {
      frozen = document.createElement('style');
      frozen.dataset.artifactSkin = className;
      frozen.dataset.artifactFrozen = '';
      frozen.textContent = `${stripped}\n${freezeRule(className)}`;
      const freeze = freezeActive();
      raw.disabled = freeze;
      frozen.disabled = !freeze;
      document.head.appendChild(frozen);
    }
  }

  injectedStyles.set(className, { raw, frozen });
}

function syncFrozenStyles(freeze) {
  for (const record of injectedStyles.values()) {
    if (!record.frozen) continue;
    record.raw.disabled = freeze;
    record.frozen.disabled = !freeze;
  }
}

function clearInjectedStyles() {
  for (const record of injectedStyles.values()) {
    record.raw.remove?.();
    record.frozen?.remove?.();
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
  const freezeListener = () => syncFrozenStyles(freezeActive());
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('tavern:freeze', freezeListener);
  }
  return () => {
    dispose();
    if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
      window.removeEventListener('tavern:freeze', freezeListener);
    }
    clearInjectedStyles();
  };
}
