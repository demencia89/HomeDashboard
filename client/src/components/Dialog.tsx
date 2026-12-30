import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { MoreHorizontal, X } from 'lucide-react';

const compact = window.matchMedia('(max-width: 640px)');
function subscribe(listener: () => void) {
  compact.addEventListener('change', listener);
  return () => compact.removeEventListener('change', listener);
}

export function useCompactLayout() {
  return useSyncExternalStore(subscribe, () => compact.matches);
}

export function useUnsavedChanges(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);
}

export function Dialog({ title, children, onClose, className = '' }: {
  title: string;
  children: React.ReactNode;
  onClose: () => void;
  className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const heading = useId();
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return createPortal(
    <dialog ref={ref} className={`dashboard-dialog ${className}`} aria-labelledby={heading}
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => {
        event.stopPropagation();
        if (event.target === event.currentTarget) onClose();
      }}>
      <div className="dialog-body">
        <header><h3 id={heading}>{title}</h3>
          <button className="icon-command" type="button" aria-label="Close" onClick={onClose}><X size={18} /></button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  );
}

export function ActionMenu({ title, children }: { title: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="command action-trigger" type="button" aria-label={title} aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <MoreHorizontal size={18} />
      </button>
      {open && (
        <Dialog title={title} onClose={() => setOpen(false)}>
          <div className="action-options" onClick={event => {
            if (event.target instanceof Element && event.target.closest('button:enabled')) setOpen(false);
          }}>
            {children}
          </div>
        </Dialog>
      )}
    </>
  );
}
