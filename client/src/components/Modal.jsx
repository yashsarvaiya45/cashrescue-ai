import { useContext, useLayoutEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { Button } from './ui.jsx';
import { WorkspacePausedContext } from '../auth/ApiContext.jsx';

export function Modal({ title, children, onClose, pending }) {
  const ref = useRef(null);
  const paused = useContext(WorkspacePausedContext);
  useLayoutEffect(() => {
    const dialog = ref.current;
    // Keep the native dialog and its draft mounted through background checks.
    // Revoking the workspace unmounts it and closes this top-layer element.
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog ref={ref} className="ledger-dialog" aria-labelledby="ledger-dialog-title"
      onCancel={(event) => { event.preventDefault(); if (!pending && !paused) onClose(); }}>
      {paused && <p className="workspace-session-status" role="status">Verifying session… Editing will resume shortly.</p>}
      {/* Modal dialogs escape ancestor inertness, so lock their content too. */}
      <div inert={paused} aria-busy={paused}>
        <header>
          <h2 id="ledger-dialog-title">{title}</h2>
          <Button type="button" variant="quiet" aria-label="Close dialog" onClick={onClose} disabled={pending || paused}>
            <X size={18} aria-hidden="true" />
          </Button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
