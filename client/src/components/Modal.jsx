import { useContext, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { Button } from './ui.jsx';
import { WorkspacePausedContext } from '../auth/ApiContext.jsx';

export function Modal({ title, children, onClose, pending }) {
  const ref = useRef(null);
  const paused = useContext(WorkspacePausedContext);
  useLayoutEffect(() => {
    const dialog = ref.current;
    // Native dialogs live in the top layer; hiding an ancestor alone is not
    // enough. Close before paint, retaining the draft for a verified restore.
    if (!paused) dialog.showModal();
    return () => dialog.close();
  }, [paused]);

  return (
    <dialog ref={ref} className="ledger-dialog" aria-labelledby="ledger-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}>
      <header>
        <h2 id="ledger-dialog-title">{title}</h2>
        <Button type="button" variant="quiet" aria-label="Close dialog" onClick={onClose} disabled={pending}>
          <X size={18} aria-hidden="true" />
        </Button>
      </header>
      {children}
    </dialog>
  );
}
