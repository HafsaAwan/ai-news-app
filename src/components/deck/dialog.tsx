"use client";

import { useEffect, useRef, type ReactNode } from "react";

export function DeckDialog({ title, onClose, children }: {
  title: string; onClose: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const opener = document.activeElement;
    if (!dialog || dialog.open) return;
    dialog.showModal();
    return () => {
      queueMicrotask(() => {
        if (!dialog.isConnected && opener instanceof HTMLElement && opener.isConnected
          && document.activeElement === document.body) opener.focus();
      });
    };
  }, []);
  return (
    <dialog className="card-memphis deck-dialog" ref={ref} aria-labelledby="dialog-title" onClose={onClose}>
      <div className="dialog-heading">
        <h2 id="dialog-title">{title}</h2>
        <button type="button" className="deck-control" onClick={() => ref.current?.close()}>Close</button>
      </div>
      {children}
    </dialog>
  );
}
