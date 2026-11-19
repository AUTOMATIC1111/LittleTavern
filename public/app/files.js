import { installFileDrop as installWindowFileDrop } from '../file-drop.js';
import { registerImportHandler, resolveImportHandler } from '../extension-core/imports.js';
import { looksLikeCharacterCard } from '../card-files.js';

export const filesMethods = {
  setupFileDrop() {
    this.fileDropCleanup = installWindowFileDrop({
      onActive: active => {
        this.fileDragActive = Boolean(active && this.user);
      },
      onFiles: files => {
        this.handleDroppedFiles(files).catch(error => {
          this.showError(error.message, 'Import failed');
        });
      }
    });

    const importCharacterCard = async file => {
      const character = await this.importCharacterFile(file);
      return {
        type: 'info',
        title: 'Character imported',
        message: character?.name || file.name
      };
    };

    this.importHandlerCleanup = registerImportHandler({
      id: 'base.character-card',
      order: 0,
      inspect: file => looksLikeCharacterCard(file),
      handle: importCharacterCard
    });
  },
  async handleDroppedFiles(files) {
    if (!this.user || this.fileImporting) return;
    const list = Array.from(files || []).filter(file => file && typeof file.name === 'string');
    if (!list.length) return;

    this.fileImporting = true;
    try {
      for (const file of list) {
        const handler = await resolveImportHandler(file);
        if (!handler) {
          this.showToast({
            type: 'error',
            title: 'Unsupported file',
            message: `${file.name || 'That file'} cannot be imported here.`
          });
          continue;
        }

        try {
          const result = await handler.handle(file);
          if (typeof result === 'string') {
            this.showToast({ type: 'info', title: 'Imported', message: result });
          } else if (result && typeof result === 'object') {
            this.showToast(result);
          }
        } catch (error) {
          this.showError(error.message, 'Import failed');
        }
      }
    } finally {
      this.fileImporting = false;
    }
  }
};
