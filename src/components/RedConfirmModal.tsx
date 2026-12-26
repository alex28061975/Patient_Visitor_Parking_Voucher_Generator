import React, { useEffect, useRef } from "react";
import { createPortal } from "react-dom";

export interface RedConfirmModalProps {
  title: string;
  message: string;
  primaryLabel: string;
  secondaryLabel: string;
  primaryFirst?: boolean;
  busy?: boolean;
  onPrimary: () => void;
  onSecondary: () => void;
  onDismiss: () => void;
}

export function RedConfirmModal({
  title,
  message,
  primaryLabel,
  secondaryLabel,
  primaryFirst = false,
  busy = false,
  onPrimary,
  onSecondary,
  onDismiss
}: RedConfirmModalProps) {
  const defaultFocusRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    defaultFocusRef.current?.focus();
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        if (!busy) {
          onDismiss();
        }
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [onDismiss, busy]);

  const primaryButton = (
    <button
      ref={defaultFocusRef}
      type="button"
      autoFocus
      disabled={busy}
      onClick={onPrimary}
      className="px-3.5 py-1.5 text-xs font-bold bg-white text-red-800 hover:bg-red-50 rounded-lg shadow-sm cursor-pointer transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-red-700"
    >
      {primaryLabel}
    </button>
  );

  const secondaryButton = (
    <button
      type="button"
      disabled={busy}
      onClick={onSecondary}
      className="px-3.5 py-1.5 text-xs font-semibold bg-transparent border border-white/80 text-white hover:bg-white/15 rounded-lg cursor-pointer transition-colors disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
    >
      {secondaryLabel}
    </button>
  );

  return createPortal(
    <div
      className="fixed inset-0 z-[100000] flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="red-confirm-modal-title"
      onClick={() => {
        if (!busy) onDismiss();
      }}
    >
      <div
        className="w-full max-w-md bg-red-700 border border-red-500 text-white rounded-xl shadow-2xl p-5 text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <h3
          id="red-confirm-modal-title"
          className="text-sm font-bold text-white mb-2"
        >
          {title}
        </h3>
        <p className="text-xs sm:text-sm text-white leading-relaxed mb-5">
          {message}
        </p>
        <div className="flex items-center justify-end gap-2">
          {primaryFirst ? (
            <>
              {primaryButton}
              {secondaryButton}
            </>
          ) : (
            <>
              {secondaryButton}
              {primaryButton}
            </>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
