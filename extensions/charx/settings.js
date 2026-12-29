export const DEFAULT_CHARX_SETTINGS = Object.freeze({
  maxArchiveMb: 256,
  maxImageMb: 32,
  unusedMedia: 'keep',
  maxAssets: 5000,
  maxTotalMb: 512,
  rewriteRisuTags: true,
  greetingImages: 'inline',
  risuImageTags: 'markdown',
  archiveLayout: 'zip'
});

function boundedInteger(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.round(number)));
}

export function normalizeCharxSettings(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return {
    maxArchiveMb: boundedInteger(source.maxArchiveMb, DEFAULT_CHARX_SETTINGS.maxArchiveMb, 1, 1024),
    maxImageMb: boundedInteger(source.maxImageMb, DEFAULT_CHARX_SETTINGS.maxImageMb, 1, 512),
    unusedMedia: source.unusedMedia === 'discard' ? 'discard' : 'keep',
    maxAssets: boundedInteger(source.maxAssets, DEFAULT_CHARX_SETTINGS.maxAssets, 1, 20000),
    maxTotalMb: boundedInteger(source.maxTotalMb, DEFAULT_CHARX_SETTINGS.maxTotalMb, 1, 2048),
    rewriteRisuTags: source.rewriteRisuTags !== false,
    greetingImages: source.greetingImages === 'strip' ? 'strip' : 'inline',
    risuImageTags: source.risuImageTags === 'risu' ? 'risu' : 'markdown',
    archiveLayout: source.archiveLayout === 'prefixed' ? 'prefixed' : 'zip'
  };
}

export const CHARX_IMPORT_SETTING_FIELDS = Object.freeze([
  {
    path: 'maxArchiveMb',
    type: 'integer',
    label: 'Max .charx archive size',
    min: 1,
    max: 1024,
    step: 1,
    unit: 'MB',
    default: DEFAULT_CHARX_SETTINGS.maxArchiveMb,
    description: 'Maximum upload size for .charx character card archives.',
    keywords: 'card import charx risu archive limit cap maximum size megabytes'
  },
  {
    path: 'maxImageMb',
    type: 'integer',
    label: 'Max single .charx image size',
    min: 1,
    max: 512,
    step: 1,
    unit: 'MB',
    default: DEFAULT_CHARX_SETTINGS.maxImageMb,
    description: 'Maximum size of one bundled .charx image or main icon. Larger images are skipped.',
    keywords: 'card import charx risu image media asset size limit cap maximum megabytes'
  },
  {
    path: 'unusedMedia',
    type: 'enum',
    label: 'Unused .charx media',
    default: DEFAULT_CHARX_SETTINGS.unusedMedia,
    description: 'What to do with bundled .charx images that are not linked from the card.',
    hint: 'Discard keeps only images referenced by embeded:// links in card fields, greetings, or lorebooks. Keep imports every supported image.',
    keywords: 'card import charx risu media images assets unused discard keep remove strip',
    options: [
      { id: 'keep', label: 'Keep all images', description: 'Import every supported image bundled in the .charx archive.' },
      { id: 'discard', label: 'Discard unlinked images', description: 'Skip bundled images that no card field links to with an embeded:// link.' }
    ]
  },
  {
    path: 'maxAssets',
    type: 'integer',
    label: 'Max .charx images',
    min: 1,
    max: 20000,
    step: 1,
    default: DEFAULT_CHARX_SETTINGS.maxAssets,
    description: 'Maximum bundled images considered during a .charx import. Images beyond the limit are skipped.',
    keywords: 'card import charx risu limit cap maximum count assets media images'
  },
  {
    path: 'maxTotalMb',
    type: 'integer',
    label: 'Max total .charx image size',
    min: 1,
    max: 2048,
    step: 1,
    unit: 'MB',
    default: DEFAULT_CHARX_SETTINGS.maxTotalMb,
    description: 'Maximum combined uncompressed size of images saved from one .charx card. Images that would exceed the limit are skipped.',
    keywords: 'card import charx risu limit cap maximum size megabytes media images'
  },
  {
    path: 'rewriteRisuTags',
    type: 'boolean',
    control: 'segmented',
    label: 'Risu image tags',
    default: DEFAULT_CHARX_SETTINGS.rewriteRisuTags,
    description: 'Rewrites static Risu <img="name"> tags in greetings to embedded markdown image links like ![name](embeded://assets/...) when the tag matches a bundled image. Keep leaves the original tags untouched; matching bundled images still import, but those tags are not converted. Tags using macros or commands are never rewritten.',
    keywords: 'card import charx risu image tags rewrite convert markdown',
    options: [
      { id: true, label: 'Convert', description: 'Rewrite matching static tags to embedded markdown image links.' },
      { id: false, label: 'Keep', description: 'Leave the original Risu image tags unchanged in greetings.' }
    ]
  }
]);

export const CHARX_EXPORT_SETTING_FIELDS = Object.freeze([
  {
    path: 'greetingImages',
    type: 'enum',
    control: 'segmented',
    label: 'Greeting images',
    default: DEFAULT_CHARX_SETTINGS.greetingImages,
    description: 'How greeting images are bundled when exporting .charx cards.',
    hint: 'Inline bundles greeting images, adds links at the end of greetings that do not reference them yet, and stores their flags in Little Tavern card metadata. Strip leaves greeting images and their links out.',
    keywords: 'card export charx risu greeting images inline strip media assets',
    options: [
      { id: 'inline', label: 'Inline', description: 'Bundle greeting images and add links to greetings that do not reference them yet.' },
      { id: 'strip', label: 'Strip', description: 'Leave greeting images and their inline references out of exported cards.' }
    ]
  },
  {
    path: 'risuImageTags',
    type: 'enum',
    control: 'segmented',
    label: 'Risu image tags',
    default: DEFAULT_CHARX_SETTINGS.risuImageTags,
    description: 'How exported .charx greetings reference bundled images.',
    keywords: 'card export charx risu image tags convert markdown greeting',
    options: [
      { id: 'markdown', label: 'Keep markdown links', description: 'Keep bundled asset references as markdown image links in greetings.' },
      { id: 'risu', label: 'Convert to Risu tags', description: 'Rewrite matching markdown image links in greetings to Risu image tags.' }
    ]
  },
  {
    path: 'archiveLayout',
    type: 'enum',
    control: 'segmented',
    label: 'Archive layout',
    default: DEFAULT_CHARX_SETTINGS.archiveLayout,
    description: 'How the exported .charx archive container is structured.',
    hint: 'An avatar-prefixed archive writes the avatar image before the ZIP data so the file also works as an image preview. It falls back to a standard ZIP when there is no avatar.',
    keywords: 'card export charx archive layout zip avatar prefix image jpeg risu',
    options: [
      { id: 'zip', label: 'Standard ZIP', description: 'Write a normal ZIP archive starting with card.json.' },
      { id: 'prefixed', label: 'Avatar-prefixed ZIP', description: 'Write the avatar image before the ZIP data.' }
    ]
  }
]);

export const CHARX_SETTING_FIELDS = Object.freeze([
  ...CHARX_IMPORT_SETTING_FIELDS,
  ...CHARX_EXPORT_SETTING_FIELDS
]);
