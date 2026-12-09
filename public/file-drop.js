function carriesFiles(event) {
  const types = event?.dataTransfer?.types;
  if (!types) return false;
  return Array.from(types).includes('Files');
}

export function installFileDrop(options = {}) {
  const { target = globalThis.window, onFiles = null, onActive = null, onTarget = null } = options;
  let depth = 0;

  const setActive = active => {
    try {
      onActive?.(active);
    } catch (error) {
      console.error('File drop state handler failed', error);
    }
  };

  const reportTarget = event => {
    try {
      onTarget?.(event);
    } catch (error) {
      console.error('File drop target handler failed', error);
    }
  };

  const reset = () => {
    if (depth === 0) return;
    depth = 0;
    setActive(false);
  };

  const onDragEnter = event => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth += 1;
    if (depth === 1) setActive(true);
    reportTarget(event);
  };

  const onDragOver = event => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    reportTarget(event);
  };

  const onDragLeave = event => {
    if (!carriesFiles(event)) return;
    if (event.relatedTarget === null) {
      reset();
      return;
    }
    depth = Math.max(0, depth - 1);
    if (depth === 0) setActive(false);
  };

  const onDrop = event => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    reset();
    const files = event.dataTransfer?.files;
    if (!files || files.length === 0) return;
    try {
      onFiles?.(files, event);
    } catch (error) {
      console.error('File drop handler failed', error);
    }
  };

  target?.addEventListener?.('dragenter', onDragEnter);
  target?.addEventListener?.('dragover', onDragOver);
  target?.addEventListener?.('dragleave', onDragLeave);
  target?.addEventListener?.('drop', onDrop);
  target?.addEventListener?.('dragend', reset);

  return () => {
    target?.removeEventListener?.('dragenter', onDragEnter);
    target?.removeEventListener?.('dragover', onDragOver);
    target?.removeEventListener?.('dragleave', onDragLeave);
    target?.removeEventListener?.('drop', onDrop);
    target?.removeEventListener?.('dragend', reset);
  };
}
