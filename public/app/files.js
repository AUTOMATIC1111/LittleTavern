import { installFileDrop as installWindowFileDrop } from '../file-drop.js';
import { registerImportHandler, resolveImportHandler } from '../extension-core/imports.js';
import { findDropZone } from '../extension-core/registry.js';
import { looksLikeCharacterCard, looksLikeImportableContext } from '../card-files.js';
import { isChatJsonlFile } from '../chat-file.js';
import { contextTemplateName } from '../context.js';

export const filesMethods = {
  setupFileDrop() {
    this.fileDropCleanup = installWindowFileDrop({
      onActive: active => {
        this.fileDragActive = Boolean(active && this.user);
        if (!active) {
          this.composerDragOver = false;
          this.avatarDragOver = false;
          this.dropZoneLabel = '';
        }
      },
      onTarget: event => {
        const zone = this.user ? findDropZone(event) : null;
        this.dropZoneLabel = zone ? zone.label : '';
      },
      onFiles: (files, event) => {
        if (this.handleAvatarImageDrop(files, event)) return;
        if (this.handleComposerImageDrop(files, event)) return;
        this.handleDroppedFiles(files, event).catch(error => {
          this.showError(error.message, 'Import failed');
        });
      }
    });

    const importCharacterCard = async file => {
      const character = await this.importCharacterFile(file, { summary: false });
      if (!character) return null;
      const summaryMode = this.characterImportSummaryMode();
      if (summaryMode !== 'never' && this.showCharacterImportSummary(character.importSummary, summaryMode)) return null;
      return {
        type: 'info',
        title: 'Character imported',
        message: character.name || file.name
      };
    };

    this.importHandlerCleanup = registerImportHandler({
      id: 'base.character-card',
      order: 0,
      inspect: file => looksLikeCharacterCard(file),
      handle: importCharacterCard
    });

    const importContextTemplate = async file => {
      const text = await file.text();
      const baseName = contextTemplateName(text) || file.name.replace(/\.json$/i, '');
      const name = await this.importContextTemplate(text, baseName);
      if (!name) return undefined;
      return {
        type: 'info',
        title: 'Context imported',
        message: name
      };
    };

    const removeContextHandler = registerImportHandler({
      id: 'base.context-template',
      order: 1,
      inspect: file => looksLikeImportableContext(file),
      handle: importContextTemplate
    });

    const removeChatHandler = registerImportHandler({
      id: 'base.chat',
      order: 2,
      inspect: file => isChatJsonlFile(file),
      handle: file => this.importChatFromFile(file)
    });
    const removeCharacterHandler = this.importHandlerCleanup;
    this.importHandlerCleanup = () => {
      removeCharacterHandler();
      removeContextHandler();
      removeChatHandler();
    };
  },
  async handleDroppedFiles(files, event) {
    if (!this.user || this.fileImporting) return;
    const list = Array.from(files || []).filter(file => file && typeof file.name === 'string');
    if (!list.length) return;

    const zone = event ? findDropZone(event, list) : null;
    if (zone) {
      try {
        await zone.handle(list, event);
      } catch (error) {
        this.showError(error.message, 'Drop failed');
      }
      return;
    }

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
