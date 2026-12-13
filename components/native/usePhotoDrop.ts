import { useEffect, useState } from 'react';

// OS file drags expose types before drop, but the FileList stays protected until drop.
// Page links, selections and images can also have a file representation in WebKit.
export function usePhotoDrop(landing: boolean, locked: boolean, open: (file: File) => void) {
  const [active, setActive] = useState(false);
  useEffect(() => {
    let internal = false;
    let leaveTimer: number | undefined;
    const reset = () => {
      window.clearTimeout(leaveTimer);
      internal = false;
      setActive(false);
    };
    const start = () => { internal = true; };
    const cancel = (event: KeyboardEvent) => { if (event.key === 'Escape') reset(); };
    const leave = (event: DragEvent) => {
      // Crossing descendants can emit a leave with no relatedTarget, followed by enter.
      if (event.relatedTarget) return;
      window.clearTimeout(leaveTimer);
      leaveTimer = window.setTimeout(reset, 70);
    };
    const accept = (event: DragEvent) => {
      const data = event.dataTransfer;
      if (!data) return false;
      const files = data.types.includes('Files') || data.files.length > 0;
      if (!files) {
        if (data.types.includes('text/uri-list') && !(event.target instanceof Element &&
          event.target.closest('input, textarea, [contenteditable]'))) event.preventDefault();
        return false;
      }
      // Even a rejected drop must never navigate the tab away from work in progress.
      event.preventDefault();
      if (internal || locked || document.querySelector('dialog[open]') ||
        data.types.includes('text/html') ||
        (!landing && !(event.target instanceof Element && event.target.closest('#tool')))) {
        data.dropEffect = 'none';
        setActive(false);
        return false;
      }
      data.dropEffect = 'copy';
      return true;
    };
    const over = (event: DragEvent) => {
      window.clearTimeout(leaveTimer);
      if (accept(event)) setActive(true);
    };
    const drop = (event: DragEvent) => {
      const allowed = accept(event);
      reset();
      const data = event.dataTransfer;
      if (!allowed || !data?.files.length || /^https?:/i.test(data.getData('text/uri-list'))) return;
      // Single-photo mode opens the first file. Batch retains its separate multi-picker.
      open(data.files[0]);
    };

    window.addEventListener('dragstart', start);
    window.addEventListener('dragenter', over);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', reset);
    window.addEventListener('keydown', cancel);
    window.addEventListener('blur', reset);
    document.addEventListener('visibilitychange', reset);
    return () => {
      window.clearTimeout(leaveTimer);
      window.removeEventListener('dragstart', start);
      window.removeEventListener('dragenter', over);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', reset);
      window.removeEventListener('keydown', cancel);
      window.removeEventListener('blur', reset);
      document.removeEventListener('visibilitychange', reset);
    };
  }, [landing, locked, open]);
  return active;
}
