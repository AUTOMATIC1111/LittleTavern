import { assetUriFileName } from './asset-uri.js';
import { escapeHtml } from './markdown-helpers.js';

export function renderAssetImageMarkup(url, alt, resolved, insideLink = false) {
  if (!resolved?.src) {
    const label = alt || escapeHtml(assetUriFileName(url)) || 'Missing image';
    return `<span class="markdown-asset-missing">${label}</span>`;
  }
  const src = escapeHtml(resolved.src);
  const assetUri = escapeHtml(url);
  const image = `<img class="markdown-image markdown-asset-image" src="${src}" alt="${alt}" loading="lazy">`;
  if (resolved.static === true) {
    if (insideLink) return `<span data-asset-uri="${assetUri}">${image}</span>`;
    return `<span class="markdown-asset-image-wrap" data-asset-uri="${assetUri}">${image}</span>`;
  }
  if (insideLink) {
    return `<span data-asset-uri="${assetUri}">${image}</span>`;
  }
  const fullsize = resolved.fullsize === true;
  const fullsizeLabel = fullsize ? 'Show smaller' : 'Show full size';
  const modelVisible = resolved.modelVisible === true;
  const modelLabel = modelVisible ? 'Visible to model; click to hide.' : 'Hidden from model; click to show.';
  const disabled = resolved.disabled === true ? ' disabled' : '';
  let html = `<span class="message-image markdown-asset-image-wrap${fullsize ? ' fullsize' : ''}" data-asset-uri="${assetUri}">`;
  if (resolved.openControl === false) {
    html += image;
  } else {
    html += `<button type="button" class="message-image-open" title="Open image" aria-label="Open image" data-asset-action="open" data-asset-uri="${assetUri}">${image}</button>`;
  }
  html += `<span class="message-image-actions"><button type="button" class="message-image-fullsize${fullsize ? ' active' : ''}" title="${fullsizeLabel}" aria-label="${fullsizeLabel}" data-asset-action="fullsize" data-asset-uri="${assetUri}"${disabled}><span class="icon icon-expand" aria-hidden="true"></span></button></span>`;
  if (resolved.modelControl !== false) {
    html += `<button type="button" class="message-image-model${modelVisible ? ' active' : ''}" title="${modelLabel}" aria-label="${modelLabel}" data-asset-action="model" data-asset-uri="${assetUri}"${disabled}><span class="icon icon-eye" aria-hidden="true"></span><span class="icon icon-eye-closed" aria-hidden="true"></span></button>`;
  }
  html += '</span>';
  return html;
}

function closestAssetButton(event) {
  return event.target?.closest?.('.markdown-asset-image-wrap [data-asset-action]') || null;
}

export function handleAssetImageAction(event, app) {
  const button = closestAssetButton(event);
  if (!button || button.disabled) return false;
  const action = button.dataset.assetAction || '';
  const assetUri = button.dataset.assetUri || '';
  const greetingHost = button.closest('[data-greeting-index]');
  if (greetingHost) {
    const greetingIndex = Number(greetingHost.dataset.greetingIndex);
    if (!Number.isInteger(greetingIndex) || greetingIndex < 0) return false;
    if (action === 'open') return false;
    const entry = app.characterEditForm?.greetings?.[greetingIndex];
    const images = Array.isArray(entry?.images) ? entry.images : [];
    const image = images.find(record => record?.assetUri === assetUri);
    if (!image) return false;
    event.preventDefault();
    event.stopPropagation();
    if (action === 'fullsize') app.toggleGreetingImageFullsize(greetingIndex, image.id);
    else if (action === 'model') app.toggleGreetingImageModelVisible(greetingIndex, image.id);
    return true;
  }
  const messageHost = button.closest('[data-message-index]');
  if (!messageHost) return false;
  const messageIndex = Number(messageHost.dataset.messageIndex);
  if (!Number.isInteger(messageIndex) || messageIndex < 0) return false;
  const message = app.messages?.[messageIndex];
  if (!message) return false;
  const image = app.messageImages(message).find(record => record?.assetUri === assetUri);
  if (!image) return false;
  event.preventDefault();
  event.stopPropagation();
  if (action === 'open') app.openMessageImage(messageIndex, image);
  else if (action === 'fullsize') app.toggleMessageImageFullsize(messageIndex, image.id);
  else if (action === 'model') app.toggleMessageImageModelVisible(messageIndex, image.id);
  return true;
}

export function installAssetImageActions(app, target = document) {
  const listener = event => {
    handleAssetImageAction(event, app);
  };
  target.addEventListener('click', listener, true);
  return () => target.removeEventListener('click', listener, true);
}
