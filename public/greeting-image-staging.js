import { isCanonicalAssetUri } from './asset-uri.js';
import { cloneGreetingImageLists } from './greetings.js';

export function createGreetingImageStaging({ uploadImage, deleteImage } = {}) {
  const pending = new Map();
  let nextKey = 0;

  function stage(file) {
    const id = `greeting-image-${++nextKey}`;
    pending.set(id, { file, previewUrl: URL.createObjectURL(file) });
    return id;
  }

  function previewUrl(id) {
    return pending.get(id)?.previewUrl || '';
  }

  function release(ids = null) {
    const targets = ids === null ? [...pending.keys()] : (Array.isArray(ids) ? ids : [ids]);
    let changed = false;
    for (const id of targets) {
      const entry = id ? pending.get(id) : null;
      if (!entry) continue;
      if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
      pending.delete(id);
      changed = true;
    }
    return changed;
  }

  async function prepareForSave(lists, characterId) {
    const prepared = cloneGreetingImageLists(lists);
    const uploadedIds = [];
    const pendingIds = [];
    const rollback = async () => {
      for (const id of uploadedIds) {
        try {
          await deleteImage(characterId, id);
        } catch (error) {
          console.error('Failed to remove unused greeting image', error);
        }
      }
    };
    try {
      for (const list of prepared) {
        for (let index = 0; index < list.length; index += 1) {
          const record = list[index];
          const staged = pending.get(record.id);
          if (!staged) continue;
          const data = await uploadImage(characterId, staged.file);
          const image = data?.image;
          if (!image?.id || !image?.path) throw new Error('Image upload failed');
          const stored = {
            id: image.id,
            path: image.path,
            mime: image.mime || record.mime || staged.file.type || 'image/png'
          };
          if (isCanonicalAssetUri(record.assetUri)) stored.assetUri = record.assetUri;
          if (record.modelVisible === true) stored.modelVisible = true;
          if (record.fullsize === true) stored.fullsize = true;
          list[index] = stored;
          uploadedIds.push(stored.id);
          pendingIds.push(record.id);
        }
      }
    } catch (error) {
      await rollback();
      throw new Error(error.message || 'Image upload failed');
    }
    return {
      lists: prepared,
      rollback,
      commit: () => {
        release(pendingIds);
      }
    };
  }

  return { stage, previewUrl, release, prepareForSave };
}
