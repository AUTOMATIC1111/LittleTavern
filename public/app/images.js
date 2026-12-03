import { api as httpApi } from '../http.js';
import { AVATAR_CROP_CENTER, AVATAR_CROP_ZOOM_MIN, avatarCoverScale, avatarCropImageStyle, avatarCropStyle, focusAvatarCrop, mapAvatarCrop, normalizeAvatarCrop, zoomAvatarCrop } from '../avatar-crop.js';
import { addMessageImage, base64ToBlob, cloneMessages, collectMessageImages, messageImageRecords, removeMessageImageRecord } from '../chat-messages.js';
import { openImageTab } from '../components/image-tab.js';
import { assertChatWritable } from './guards.js';

const imageMemory = new Map();
const MAX_MEMORY_IMAGES = 50;
const reportedRemoteImageMetadata = new Set();

function chatImageUrl(characterId, imagePath, chatName) {
  if (!characterId || typeof imagePath !== 'string' || !imagePath) return '';
  if (/^https?:\/\//i.test(imagePath) || imagePath.startsWith('//')) return imagePath;
  if (imagePath.startsWith('/api/')) return imagePath;
  const suffix = imagePath.startsWith('/') ? imagePath : `/${imagePath}`;
  const query = chatName ? `?chat=${encodeURIComponent(chatName)}` : '';
  return `/api/characters/${encodeURIComponent(characterId)}${suffix}${query}`;
}

function remoteImageKey(value) {
  if (typeof value !== 'string') return '';
  const url = value.trim();
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  if (/^\/\//.test(url)) return `https:${url}`;
  return '';
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('Failed to read image'));
    reader.readAsDataURL(blob);
  });
}

function rememberImage(id, blob, dataUrl) {
  if (!id) return;
  imageMemory.delete(id);
  imageMemory.set(id, { blob, dataUrl });
  while (imageMemory.size > MAX_MEMORY_IMAGES) {
    imageMemory.delete(imageMemory.keys().next().value);
  }
}

export const imagesMethods = {
  chatImageChatName() {
    const chat = this.selectedChat;
    if (!chat || chat.draft || !chat.groupSource || !chat.name) return '';
    return chat.name;
  },
  trackRemoteImageMetadata() {
    const handler = event => {
      const target = event.target;
      if (!target || target.tagName !== 'IMG') return;
      if (!target.closest?.('.message-body, .message-tool-result, .reasoning-body, .notes-preview')) return;
      const url = remoteImageKey(target.getAttribute?.('src') || target.currentSrc);
      const width = target.naturalWidth;
      const height = target.naturalHeight;
      if (!url || !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return;
      if (this.remoteImageMetadata?.[url]) return;
      const reportKey = `${url} ${width}x${height}`;
      if (reportedRemoteImageMetadata.has(reportKey)) return;
      reportedRemoteImageMetadata.add(reportKey);
      httpApi.saveImageMetadata([{ url, width, height }]).catch(error => {
        console.error('Failed to save image metadata', error);
      });
    };
    document.addEventListener('load', handler, true);
    return () => document.removeEventListener('load', handler, true);
  },
  async cacheChatImage(record) {
    if (!record || imageMemory.has(record.id)) return;
    try {
      const response = await fetch(chatImageUrl(this.selectedCharacter.id, record.path, this.chatImageChatName()), { cache: 'no-store' });
      if (!response.ok) throw new Error(`Image request failed: ${response.status}`);
      const blob = await response.blob();
      const dataUrl = await blobToDataUrl(blob);
      rememberImage(record.id, blob, dataUrl);
    } catch (error) {
      console.error('Failed to cache removed chat image', error);
    }
  },
  async reconcileChatImages(messages) {
    if (!this.selectedCharacter) return;
    const characterId = this.selectedCharacter.id;
    const next = collectMessageImages(messages);
    const previous = this.persistedImages instanceof Map ? this.persistedImages : new Map();
    const server = this.serverImages instanceof Set ? this.serverImages : new Set();

    for (const [id, record] of previous) {
      if (next.has(id)) continue;
      await this.cacheChatImage(record);
      if (!server.has(id)) continue;
      try {
        await httpApi.deleteCharacterImage(characterId, id, { chat: this.chatImageChatName() });
      } catch (error) {
        console.error('Failed to delete chat image', error);
      }
      server.delete(id);
    }

    for (const [id] of next) {
      if (previous.has(id)) continue;
      if (server.has(id)) continue;
      const cached = imageMemory.get(id);
      if (!cached?.blob) {
        server.add(id);
        continue;
      }
      try {
        await httpApi.uploadCharacterImage(characterId, cached.blob, { id, chat: this.chatImageChatName() });
        server.add(id);
      } catch (error) {
        console.error('Failed to restore chat image', error);
      }
    }

    this.persistedImages = next;
    this.serverImages = server;
  },
  async uploadMessageImage(image) {
    if (!this.selectedCharacter) throw new Error('No character is selected');
    const mime = typeof image.mime === 'string' && image.mime ? image.mime : 'image/png';
    const blob = base64ToBlob(image.base64, mime);
    let upload;
    try {
      const data = await httpApi.uploadCharacterImage(this.selectedCharacter.id, blob, { chat: this.chatImageChatName() });
      upload = data?.image;
      if (!upload?.id || !upload?.path) throw new Error('Image upload failed');
    } catch (error) {
      throw new Error(error.message || 'Image upload failed');
    }

    const record = {
      id: upload.id,
      path: upload.path,
      mime: upload.mime || mime,
      width: Number.isInteger(image.width) ? image.width : null,
      height: Number.isInteger(image.height) ? image.height : null,
      createdAt: new Date().toISOString()
    };
    if (typeof image.prompt === 'string' && image.prompt.trim()) record.prompt = image.prompt.trim();
    if (typeof image.profile === 'string' && image.profile.trim()) record.profile = image.profile.trim();
    const imageMime = upload.mime || mime;
    rememberImage(record.id, blob, `data:${imageMime};base64,${image.base64}`);
    this.serverImages.add(record.id);
    this.ensureVisionSupport();
    return record;
  },
  async attachGeneratedImages(index, images) {
    if (!Array.isArray(images) || images.length === 0) return;
    const message = this.messages[index];
    if (!message) return;
    for (const image of images) {
      try {
        const record = await this.uploadMessageImage(image);
        if (typeof image.callId === 'string' && image.callId) record.callId = image.callId;
        addMessageImage(message, record);
      } catch (error) {
        console.error('Failed to attach generated image', error);
      }
    }
  },
  async extensionAttachImage(index, image, options = {}) {
    assertChatWritable(this);
    if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
      throw new Error('Message not found');
    }
    if (!image || typeof image !== 'object' || typeof image.base64 !== 'string' || !image.base64) {
      throw new Error('Image data is required');
    }

    const record = await this.uploadMessageImage(image);
    if (typeof image.callId === 'string' && image.callId) record.callId = image.callId;
    const messages = cloneMessages(this.messages);
    addMessageImage(messages[index], record);
    await this.commitChatMessages(messages, {
      source: options.source || 'image-add',
      onRollback: async () => {
        this.serverImages.delete(record.id);
        imageMemory.delete(record.id);
        try {
          await httpApi.deleteCharacterImage(this.selectedCharacter.id, record.id, { chat: this.chatImageChatName() });
        } catch (cleanupError) {
          console.error('Failed to remove unused chat image', cleanupError);
        }
      }
    });
    return record;
  },
  async extensionRemoveImage(index, imageId, options = {}) {
    assertChatWritable(this);
    if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
      throw new Error('Message not found');
    }
    if (typeof imageId !== 'string' || !imageId) throw new Error('Image id is required');
    const messages = cloneMessages(this.messages);
    removeMessageImageRecord(messages[index], imageId);
    return this.commitChatMessages(messages, { source: options.source || 'image-remove' });
  },
  async resolveImageDataUrl(image) {
    if (!image || typeof image !== 'object') return '';
    const cached = imageMemory.get(image.id);
    if (cached?.dataUrl) return cached.dataUrl;
    const url = chatImageUrl(this.selectedCharacter?.id, image.path, this.chatImageChatName());
    if (!url) return '';
    try {
      const response = await fetch(url, { cache: 'no-store' });
      if (!response.ok) return '';
      const blob = await response.blob();
      const dataUrl = await blobToDataUrl(blob);
      return dataUrl;
    } catch {
      return '';
    }
  },
  hasPromptImages(messages) {
    return (Array.isArray(messages) ? messages : []).some(message => (
      messageImageRecords(message).some(image => image?.modelVisible === true)
    ));
  },
  async resolvePromptImages(messages) {
    const entries = [];
    for (const message of Array.isArray(messages) ? messages : []) {
      for (const image of messageImageRecords(message)) {
        if (!image || image.modelVisible !== true) continue;
        if (entries.some(entry => entry.id === image.id)) continue;
        entries.push(image);
      }
    }
    const urls = new Map();
    await Promise.all(entries.map(async image => {
      const dataUrl = await this.resolveImageDataUrl(image);
      if (dataUrl) urls.set(image.id, dataUrl);
    }));
    return urls;
  },
  async setImageFlag(index, imageId, flag, value, source) {
    assertChatWritable(this);
    if (!Number.isInteger(index) || index < 0 || index >= this.messages.length) {
      throw new Error('Message not found');
    }
    if (typeof imageId !== 'string' || !imageId) throw new Error('Image id is required');
    const messages = cloneMessages(this.messages);
    const image = messageImageRecords(messages[index]).find(item => item.id === imageId);
    if (!image) throw new Error('Image not found');
    if (value) image[flag] = true;
    else delete image[flag];
    return this.commitChatMessages(messages, { source });
  },
  async extensionSetImageModelVisible(index, imageId, visible, options = {}) {
    return this.setImageFlag(index, imageId, 'modelVisible', visible, options.source || 'image-model-visible');
  },
  async extensionSetImageFullsize(index, imageId, fullsize, options = {}) {
    return this.setImageFlag(index, imageId, 'fullsize', fullsize, options.source || 'image-fullsize');
  },
  async toggleImageFlag(index, imageId, flag, source) {
    if (this.extensionBusy || this.isGenerating || this.chatLoading || this.chatConflict) return;
    const image = messageImageRecords(this.messages[index]).find(item => item.id === imageId);
    try {
      await this.setImageFlag(index, imageId, flag, !image?.[flag], source);
    } catch (error) {
      this.showError(error.message);
    }
  },
  async toggleMessageImageModelVisible(index, imageId) {
    if (!this.visionSupported) return;
    return this.toggleImageFlag(index, imageId, 'modelVisible', 'image-model-visible');
  },
  async toggleMessageImageFullsize(index, imageId) {
    return this.toggleImageFlag(index, imageId, 'fullsize', 'image-fullsize');
  },
  messageImages(message) {
    return messageImageRecords(message);
  },
  inlineImages(part, message) {
    if (part?.type !== 'tool' || typeof part.callId !== 'string' || !part.callId) return [];
    return messageImageRecords(message).filter(image => image.callId === part.callId);
  },
  messageBottomImages(message) {
    const parts = Array.isArray(message?.extra?.parts) ? message.extra.parts : [];
    const callIds = new Set(parts
      .filter(part => part?.type === 'tool' && typeof part.callId === 'string' && part.callId)
      .map(part => part.callId));
    return messageImageRecords(message).filter(image => !image.callId || !callIds.has(image.callId));
  },
  streamingImageSrc(image) {
    if (typeof image?.base64 === 'string' && image.base64) {
      return `data:${image.mime || 'image/png'};base64,${image.base64}`;
    }
    return this.messageImageSrc(image);
  },
  openStreamingImage(image) {
    const src = this.streamingImageSrc(image);
    if (!src) return;
    this.imageDialogSrc = src;
    this.imageDialogAlt = 'Generated image';
    this.imageDialogOpen = true;
  },
  messageImageSrc(image) {
    return imageMemory.get(image?.id)?.dataUrl || chatImageUrl(this.selectedCharacter?.id, image?.path, this.chatImageChatName());
  },
  extensionMessageImageSrc(image) {
    return this.messageImageSrc(image);
  },
  async extensionResolveMessageImage(image) {
    if (!image || typeof image !== 'object') return { src: '', base64: '', mime: 'image/png' };
    const src = this.messageImageSrc(image);
    if (typeof image.base64 === 'string' && image.base64) {
      return { src: src || `data:${image.mime || 'image/png'};base64,${image.base64}`, base64: image.base64, mime: image.mime || 'image/png' };
    }
    const dataUrl = await this.resolveImageDataUrl(image);
    const comma = dataUrl.indexOf(',');
    const mimeMatch = /^data:([^;,]+)/.exec(dataUrl);
    return {
      src: dataUrl || src,
      base64: comma >= 0 ? dataUrl.slice(comma + 1) : '',
      mime: mimeMatch?.[1] || image.mime || 'image/png'
    };
  },
  extensionOpenImagePreview(src, alt) {
    if (!src) return;
    this.imageDialogSrc = src;
    this.imageDialogAlt = alt || 'Image';
    this.imageDialogOpen = true;
  },
  openMessageImage(index, image) {
    if (image && typeof image.prompt === 'string' && image.prompt.trim()) {
      openImageTab({ browse: { messageIndex: index, imageId: image.id } });
      return;
    }
    this.openImageDialog(image);
  },
  openImageDialog(image) {
    const src = this.messageImageSrc(image);
    if (!src) return;
    this.imageDialogSrc = src;
    this.imageDialogAlt = 'Attached image';
    this.imageDialogOpen = true;
  },
  closeImageDialog() {
    this.imageDialogOpen = false;
    this.imageDialogSrc = '';
    this.imageDialogAlt = '';
  },
  async removeMessageImage(index, imageId) {
    if (this.extensionBusy || this.isGenerating || this.chatLoading || this.chatConflict) return;
    try {
      await this.extensionRemoveImage(index, imageId, { source: 'image-remove' });
    } catch (error) {
      this.showError(error.message);
    }
  },
  triggerAvatarUpload() {
    if (this.extensionBusy || this.avatarCropSuppressClick) return;
    this.$refs.avatarInput?.click();
  },
  clearPendingAvatarUpload() {
    if (this.avatarPendingUrl) URL.revokeObjectURL(this.avatarPendingUrl);
    this.avatarPendingFile = null;
    this.avatarPendingUrl = '';
  },
  stageCharacterAvatar(file) {
    if (!file) return;
    this.clearPendingAvatarUpload();
    this.avatarPendingFile = file;
    this.avatarPendingUrl = URL.createObjectURL(file);
    this.avatarRemovePending = false;
    this.characterAvatarCrop = null;
    this.avatarError = '';
  },
  uploadAvatar(event) {
    const input = event.target;
    const file = input.files?.[0] ?? null;
    input.value = '';
    if (!file || !this.selectedCharacter) return;
    this.stageCharacterAvatar(file);
  },
  requestAvatarRemoval() {
    if (this.extensionBusy) return;
    if (!this.selectedCharacter?.hasAvatar && !this.avatarPendingUrl) return;
    const hadPersistedAvatar = Boolean(this.selectedCharacter?.hasAvatar);
    this.clearPendingAvatarUpload();
    this.avatarRemovePending = hadPersistedAvatar;
    this.avatarError = '';
  },
  rememberImageSize(event) {
    const image = event?.currentTarget;
    const src = image?.getAttribute?.('src');
    const width = image?.naturalWidth;
    const height = image?.naturalHeight;
    if (!src || !width || !height) return;
    const current = this.imageSizes[src];
    if (current && current.width === width && current.height === height) return;
    this.imageSizes = { ...this.imageSizes, [src]: { width, height } };
  },
  avatarImageStyle(entity, url) {
    const src = url || entity?.avatarUrl;
    if (!src) return null;
    const crop = normalizeAvatarCrop(entity?.avatarCrop);
    if (!crop) return null;
    return avatarCropStyle(mapAvatarCrop(crop, this.imageSizes[entity?.avatarUrl], this.imageSizes[src]));
  },
  avatarCropBase() {
    return this.characterAvatarCrop || { zoom: AVATAR_CROP_ZOOM_MIN, x: AVATAR_CROP_CENTER, y: AVATAR_CROP_CENTER };
  },
  avatarCropPointerDown(event) {
    if (!this.avatarPreviewUrl || this.extensionBusy || this.selectedCharacter?.deleted) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const image = event.currentTarget.querySelector('img');
    if (!image?.naturalWidth || !image?.naturalHeight) return;
    const base = this.avatarCropBase();
    const drag = this.avatarDrag;
    if (event.pointerType === 'touch') {
      if (this.avatarPinch) return;
      if (drag && drag.pointerType === 'touch' && drag.pointerId !== event.pointerId) {
        const rect = event.currentTarget.getBoundingClientRect();
        this.avatarPinch = {
          firstId: drag.pointerId,
          firstX: drag.lastX,
          firstY: drag.lastY,
          secondId: event.pointerId,
          secondX: event.clientX,
          secondY: event.clientY,
          startMidX: (drag.lastX + event.clientX) / 2,
          startMidY: (drag.lastY + event.clientY) / 2,
          startDistance: Math.max(1, Math.hypot(event.clientX - drag.lastX, event.clientY - drag.lastY)),
          left: rect.left,
          top: rect.top,
          size: drag.size,
          cover: drag.cover,
          x: base.x,
          y: base.y,
          zoom: base.zoom
        };
        this.avatarDrag = null;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        return;
      }
    }
    this.avatarDrag = {
      pointerId: event.pointerId,
      pointerType: event.pointerType,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      x: base.x,
      y: base.y,
      zoom: base.zoom,
      size: Math.max(1, event.currentTarget.clientWidth),
      cover: avatarCoverScale(image?.naturalWidth, image?.naturalHeight),
      moved: false
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    if (event.pointerType === 'mouse') event.preventDefault();
  },
  avatarCropPointerMove(event) {
    const pinch = this.avatarPinch;
    if (pinch) {
      if (event.pointerId === pinch.firstId) {
        pinch.firstX = event.clientX;
        pinch.firstY = event.clientY;
      } else if (event.pointerId === pinch.secondId) {
        pinch.secondX = event.clientX;
        pinch.secondY = event.clientY;
      } else {
        return;
      }
      this.applyAvatarPinch();
      return;
    }
    const drag = this.avatarDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    drag.lastX = event.clientX;
    drag.lastY = event.clientY;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 3) return;
    drag.moved = true;
    const horizontal = drag.zoom * drag.cover.x - 1;
    const vertical = drag.zoom * drag.cover.y - 1;
    this.characterAvatarCrop = focusAvatarCrop(
      drag.zoom,
      horizontal > 0.0001 ? drag.x - dx / (drag.size * horizontal) : drag.x,
      vertical > 0.0001 ? drag.y - dy / (drag.size * vertical) : drag.y,
      drag.cover
    );
  },
  applyAvatarPinch() {
    const pinch = this.avatarPinch;
    if (!pinch) return;
    const midX = (pinch.firstX + pinch.secondX) / 2;
    const midY = (pinch.firstY + pinch.secondY) / 2;
    const distance = Math.max(1, Math.hypot(pinch.secondX - pinch.firstX, pinch.secondY - pinch.firstY));
    const pointX = (pinch.startMidX - pinch.left) / Math.max(1, pinch.size);
    const pointY = (pinch.startMidY - pinch.top) / Math.max(1, pinch.size);
    const zoomed = zoomAvatarCrop({ zoom: pinch.zoom, x: pinch.x, y: pinch.y }, distance / pinch.startDistance, pointX, pointY, pinch.cover);
    const zoom = zoomed?.zoom ?? AVATAR_CROP_ZOOM_MIN;
    const focusX = zoomed?.x ?? AVATAR_CROP_CENTER;
    const focusY = zoomed?.y ?? AVATAR_CROP_CENTER;
    const horizontal = zoom * pinch.cover.x - 1;
    const vertical = zoom * pinch.cover.y - 1;
    this.characterAvatarCrop = focusAvatarCrop(
      zoom,
      horizontal > 0.0001 ? focusX - (midX - pinch.startMidX) / (pinch.size * horizontal) : focusX,
      vertical > 0.0001 ? focusY - (midY - pinch.startMidY) / (pinch.size * vertical) : focusY,
      pinch.cover
    );
  },
  avatarCropPointerUp(event) {
    const pinch = this.avatarPinch;
    if (pinch) {
      const releasedFirst = event.pointerId === pinch.firstId;
      if (!releasedFirst && event.pointerId !== pinch.secondId) return;
      this.avatarPinch = null;
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      const remaining = releasedFirst
        ? { pointerId: pinch.secondId, x: pinch.secondX, y: pinch.secondY }
        : { pointerId: pinch.firstId, x: pinch.firstX, y: pinch.firstY };
      const base = this.avatarCropBase();
      this.avatarDrag = {
        pointerId: remaining.pointerId,
        pointerType: 'touch',
        startX: remaining.x,
        startY: remaining.y,
        lastX: remaining.x,
        lastY: remaining.y,
        x: base.x,
        y: base.y,
        zoom: base.zoom,
        size: pinch.size,
        cover: pinch.cover,
        moved: true
      };
      this.suppressAvatarCropClick();
      return;
    }
    const drag = this.avatarDrag;
    if (!drag || drag.pointerId !== event.pointerId) return;
    this.avatarDrag = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (!drag.moved) return;
    this.suppressAvatarCropClick();
  },
  avatarCropPointerDrop(event) {
    if (this.avatarPinch && (event.pointerId === this.avatarPinch.firstId || event.pointerId === this.avatarPinch.secondId)) {
      this.avatarPinch = null;
    }
    if (this.avatarDrag?.pointerId === event.pointerId) this.avatarDrag = null;
  },
  suppressAvatarCropClick() {
    this.avatarCropSuppressClick = true;
    setTimeout(() => {
      this.avatarCropSuppressClick = false;
    }, 0);
  },
  avatarCropWheel(event) {
    if (!this.avatarPreviewUrl || this.extensionBusy || this.selectedCharacter?.deleted) return;
    event.preventDefault();
    const image = event.currentTarget.querySelector('img');
    if (!image?.naturalWidth || !image?.naturalHeight) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const pointX = (event.clientX - rect.left) / Math.max(1, rect.width);
    const pointY = (event.clientY - rect.top) / Math.max(1, rect.height);
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
    const cover = avatarCoverScale(image.naturalWidth, image.naturalHeight);
    this.characterAvatarCrop = zoomAvatarCrop(this.characterAvatarCrop, Math.exp(-pixels * 0.0015), pointX, pointY, cover);
  },
  setCharacterAvatarCrop(value) {
    this.characterAvatarCrop = normalizeAvatarCrop(value);
  },
  extensionStageCharacterAvatar(blob) {
    this.stageCharacterAvatar(blob);
    return this.avatarPendingUrl;
  },
  async extensionSetCharacterAvatar(characterId, blob) {
    const info = await httpApi.uploadAvatar(characterId, blob);
    if (this.selectedCharacter?.id === characterId) {
      this.clearPendingAvatarUpload();
      this.avatarRemovePending = false;
      this.avatarError = '';
      this.selectedCharacter = { ...this.selectedCharacter, ...info };
    }
    const listed = Array.isArray(this.characters) ? this.characters.find(character => character.id === characterId) : null;
    if (listed) Object.assign(listed, info);
    return info;
  },
};

export const imagesComputed = {
  avatarPreviewUrl() {
    if (this.avatarRemovePending) return '';
    if (this.avatarPendingUrl) return this.avatarPendingUrl;
    return this.selectedCharacter?.hasAvatar ? this.selectedCharacter.avatarUrl : '';
  },
  avatarCanRemove() {
    return Boolean(this.avatarPreviewUrl);
  },
  characterAvatarCropStyle() {
    return avatarCropImageStyle({ avatarUrl: this.avatarPreviewUrl, avatarCrop: this.characterAvatarCrop });
  },
};
