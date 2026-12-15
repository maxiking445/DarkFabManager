import { createContext, useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import './dialog.css';

type DialogProps = {
  title: string;
  description?: string;
  onDismiss: () => void;
  actions: ReactNode;
  children: ReactNode;
};

export const DialogErrorContext = createContext('');

export function Dialog({ title, description, onDismiss, actions, children }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const startedOnBackdrop = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const error = useContext(DialogErrorContext);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return createPortal(
    <dialog
      ref={dialog}
      className="editor-dialog"
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={event => {
        event.preventDefault();
        onDismiss();
      }}
      onPointerDown={event => {
        startedOnBackdrop.current = event.target === event.currentTarget;
      }}
      onClick={event => {
        if (startedOnBackdrop.current && event.target === event.currentTarget) onDismiss();
        startedOnBackdrop.current = false;
      }}
    >
      <div className="dialog-heading">
        <div>
          <h2 id={titleId}>{title}</h2>
          {description && <p className="muted" id={descriptionId}>{description}</p>}
        </div>
        <button type="button" className="icon dialog-close" aria-label="Close" onClick={onDismiss}>×</button>
      </div>
      <div className="dialog-body">{children}</div>
      {error && <div className="dialog-error" role="alert">{error}</div>}
      <div className="dialog-actions">
        <button type="button" className="ghost" onClick={onDismiss}>Cancel</button>
        {actions}
      </div>
    </dialog>,
    document.body,
  );
}
