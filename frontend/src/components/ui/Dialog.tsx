import { faXmark } from '@fortawesome/free-solid-svg-icons';
import { Fa } from './Fa.tsx';
import { createContext, useContext, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

type DialogProps = {
  title: string;
  description?: string;
  onDismiss: () => void;
  actions?: ReactNode;
  children: ReactNode;
  error?: string;
  restoreFocus?: () => HTMLElement | null;
  bodyClassName?: string;
  wide?: boolean;
  /** Label of the button next to the actions that closes the dialog. */
  dismissLabel?: string;
};

export const DialogErrorContext = createContext('');

export function Dialog({
  title, description, onDismiss, actions, children, error, restoreFocus, bodyClassName, wide, dismissLabel = 'Cancel',
}: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const startedOnBackdrop = useRef(false);
  const titleId = useId();
  const descriptionId = useId();
  const sharedError = useContext(DialogErrorContext);
  const message = error ?? sharedError;
  const focusTarget = useRef(restoreFocus);
  focusTarget.current = restoreFocus;

  useLayoutEffect(() => {
    const element = dialog.current!;
    const opener = document.activeElement;
    const { scrollX, scrollY } = window;
    element.showModal();
    return () => {
      element.close();
      const target = focusTarget.current?.() ?? opener;
      if (target instanceof HTMLElement && target.isConnected) target.focus({ preventScroll: true });
      window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' });
    };
  }, []);

  useLayoutEffect(() => {
    body.current!.scrollTop = 0;
    if (!dialog.current!.contains(document.activeElement)) close.current!.focus({ preventScroll: true });
  }, [title]);

  return createPortal(
    <dialog
      ref={dialog}
      className={wide ? 'editor-dialog editor-dialog-wide' : 'editor-dialog'}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={event => {
        event.preventDefault();
        event.stopPropagation();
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
          {description && <p id={descriptionId}>{description}</p>}
        </div>
        <button ref={close} type="button" className="icon dialog-close" aria-label="Close" onClick={onDismiss}><Fa icon={faXmark} /></button>
      </div>
      <div ref={body} className={bodyClassName ? `dialog-body ${bodyClassName}` : 'dialog-body'}>{children}</div>
      {message && <div className="dialog-error" role="alert">{message}</div>}
      <div className="dialog-actions">
        <button type="button" className="ghost" onClick={onDismiss}>{dismissLabel}</button>
        {actions}
      </div>
    </dialog>,
    document.body,
  );
}
