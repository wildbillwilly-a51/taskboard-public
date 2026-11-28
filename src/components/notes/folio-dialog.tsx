"use client";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { useModalOutsideDismiss } from "@/components/use-modal-outside-dismiss";
import s from "./folio-features.module.css";
export function FeatureDialog({
  title,
  onClose,
  children,
  className,
  returnFocus,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  className?: string;
  returnFocus?: () => HTMLElement | null;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useModalOutsideDismiss(ref, onClose);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const previous = document.activeElement;
    dialog.querySelector<HTMLElement>("[data-dialog-initial-focus]")?.setAttribute("autofocus", "");
    dialog.showModal();
    return () => {
      const active = document.activeElement;
      // A touch on the backdrop can move focus to the document before dismissal.
      const restoreFocus = dialog.contains(active) || (returnFocus && active === document.body);
      dialog.close();
      const destination = returnFocus?.() ?? previous;
      if (restoreFocus && destination instanceof HTMLElement && destination.isConnected) {
        destination.focus({ preventScroll: true });
      }
    };
    // The opening trigger belongs to this dialog instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={`taskboard-shell ${s.surface} ${className ?? s.dialog}`}
      data-editor-scale="true"
      onCancel={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
    >
      <header>
        <h2 className="ed-title">{title}</h2>
        <button
          type="button"
          className="ui-button ed-button ed-icon-button"
          aria-label={`Close ${title}`}
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </button>
      </header>
      {children}
    </dialog>
  );
}
