export const AVATAR_CROP_ZOOM_MIN = 1;
export const AVATAR_CROP_ZOOM_MAX = 8;
export const AVATAR_CROP_CENTER = 0.5;
const AVATAR_CROP_EPSILON = 0.01;

function cropNumber(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}

function roundCrop(value) {
  return Math.round(value * 10000) / 10000;
}

export function normalizeAvatarCrop(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const zoom = roundCrop(clamp(cropNumber(value.zoom, AVATAR_CROP_ZOOM_MIN), AVATAR_CROP_ZOOM_MIN, AVATAR_CROP_ZOOM_MAX));
  const x = roundCrop(clamp(cropNumber(value.x, AVATAR_CROP_CENTER), 0, 1));
  const y = roundCrop(clamp(cropNumber(value.y, AVATAR_CROP_CENTER), 0, 1));
  if (zoom <= AVATAR_CROP_ZOOM_MIN && x === AVATAR_CROP_CENTER && y === AVATAR_CROP_CENTER) return null;
  return { zoom, x, y };
}

export function sameAvatarCrop(left, right) {
  const first = normalizeAvatarCrop(left) || { zoom: AVATAR_CROP_ZOOM_MIN, x: AVATAR_CROP_CENTER, y: AVATAR_CROP_CENTER };
  const second = normalizeAvatarCrop(right) || { zoom: AVATAR_CROP_ZOOM_MIN, x: AVATAR_CROP_CENTER, y: AVATAR_CROP_CENTER };
  return Math.abs(first.zoom - second.zoom) < AVATAR_CROP_EPSILON
    && Math.abs(first.x - second.x) < AVATAR_CROP_EPSILON
    && Math.abs(first.y - second.y) < AVATAR_CROP_EPSILON;
}

export function focusAvatarCrop(zoom, x, y, cover = { x: 1, y: 1 }) {
  const value = roundCrop(clamp(cropNumber(zoom, AVATAR_CROP_ZOOM_MIN), AVATAR_CROP_ZOOM_MIN, AVATAR_CROP_ZOOM_MAX));
  let focusX = x;
  let focusY = y;
  if (value <= AVATAR_CROP_ZOOM_MIN) {
    if (cover.x <= 1.0001) focusX = AVATAR_CROP_CENTER;
    if (cover.y <= 1.0001) focusY = AVATAR_CROP_CENTER;
  }
  return normalizeAvatarCrop({ zoom: value, x: focusX, y: focusY });
}

export function avatarCropStyle(value) {
  const crop = normalizeAvatarCrop(value);
  if (!crop) return null;
  const position = `${roundCrop(crop.x * 100)}% ${roundCrop(crop.y * 100)}%`;
  return {
    objectPosition: position,
    transform: `scale(${crop.zoom})`,
    transformOrigin: position
  };
}

export function avatarCropImageStyle(entity, url = entity?.avatarUrl) {
  if (!entity || !url) return null;
  return avatarCropStyle(entity.avatarCrop);
}

export function avatarCoverScale(width, height) {
  const imageWidth = cropNumber(width, 0);
  const imageHeight = cropNumber(height, 0);
  if (imageWidth <= 0 || imageHeight <= 0) return { x: 1, y: 1 };
  const ratio = imageWidth / imageHeight;
  return ratio >= 1 ? { x: ratio, y: 1 } : { x: 1, y: 1 / ratio };
}

function validImageSize(size) {
  return Boolean(size) && cropNumber(size.width, 0) > 0 && cropNumber(size.height, 0) > 0;
}

function mapCropAxis(position, zoom, sourceCover, targetCover) {
  const denominator = zoom * targetCover - 1;
  if (denominator <= 0.0001) return AVATAR_CROP_CENTER;
  return (position * (zoom * sourceCover - 1) + zoom * (targetCover - sourceCover) / 2) / denominator;
}

export function mapAvatarCrop(value, sourceSize, targetSize) {
  const crop = normalizeAvatarCrop(value);
  if (!crop) return null;
  if (!validImageSize(sourceSize) || !validImageSize(targetSize)) return crop;
  const source = avatarCoverScale(sourceSize.width, sourceSize.height);
  const target = avatarCoverScale(targetSize.width, targetSize.height);
  if (source.x === target.x && source.y === target.y) return crop;
  return normalizeAvatarCrop({
    zoom: crop.zoom,
    x: mapCropAxis(crop.x, crop.zoom, source.x, target.x),
    y: mapCropAxis(crop.y, crop.zoom, source.y, target.y)
  });
}

function anchoredPosition(position, zoom, nextZoom, point, cover) {
  const denominator = nextZoom * cover - 1;
  if (denominator <= 0.0001) return position;
  return (nextZoom * cover * position - point + (nextZoom / zoom) * (point - position)) / denominator;
}

export function zoomAvatarCrop(value, factor, pointX, pointY, cover = { x: 1, y: 1 }) {
  const base = normalizeAvatarCrop(value) || { zoom: AVATAR_CROP_ZOOM_MIN, x: AVATAR_CROP_CENTER, y: AVATAR_CROP_CENTER };
  const zoom = roundCrop(clamp(base.zoom * factor, AVATAR_CROP_ZOOM_MIN, AVATAR_CROP_ZOOM_MAX));
  return focusAvatarCrop(
    zoom,
    anchoredPosition(base.x, base.zoom, zoom, pointX, cover.x),
    anchoredPosition(base.y, base.zoom, zoom, pointY, cover.y),
    cover
  );
}
