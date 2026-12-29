export const DEFAULT_CHARX_SETTINGS = Object.freeze({
  maxArchiveMb: 256,
  maxImageMb: 32,
  unusedMedia: 'keep',
  maxAssets: 5000,
  maxTotalMb: 512,
  rewriteRisuTags: true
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
    rewriteRisuTags: source.rewriteRisuTags !== false
  };
}

export const CHARX_SETTING_FIELDS = Object.freeze([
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
