import React, { useEffect } from "react";
import { createPortal } from "react-dom";
import type { ReplacedRecipientCandidate, RecipientOverride } from "../utils/csvParser";

interface RecipientChoiceModalProps {
  candidate: ReplacedRecipientCandidate;
  onChoose: (override: RecipientOverride) => void;
  onCancel: () => void;
}

export function RecipientChoiceModal({
  candidate,
  onChoose,
  onCancel
}: RecipientChoiceModalProps) {
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onCancel();
      }
    };
    document.addEventListener("keydown", handleKeyDown, true);
    return () => document.removeEventListener("keydown", handleKeyDown, true);
  }, [onCancel]);

  const newestLabel = candidate.newestReplacedRowId ? `#${candidate.newestReplacedRowId}` : "replaced row";
  const liveLabel = candidate.liveRowId ? `#${candidate.liveRowId}` : "live row";

  return createPortal(
    <div
      className="fixed inset-0 z-[100001] flex items-center justify-center p-4 bg-slate-900/70 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recipient-choice-modal-title"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-lg bg-white dark:bg-[#071b30] border border-slate-200 dark:border-[#1e436c] rounded-xl shadow-2xl p-5 text-left"
        onClick={(e) => e.stopPropagation()}
      >
        <h3
          id="recipient-choice-modal-title"
          className="text-sm font-bold text-slate-900 dark:text-white mb-1.5"
        >
          {`Choose recipient details for ${liveLabel}`}
        </h3>
        <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed mb-4">
          {`Replaced row ${newestLabel} (newest) has different driver details than live row ${liveLabel}. The voucher code, VRM and valid dates stay from ${liveLabel}. This applies to this email only and will not overwrite either row.`}
        </p>

        <div className="space-y-2.5 mb-5">
          <div className="p-3 rounded-lg border border-blue-200 dark:border-blue-800/70 bg-blue-50/70 dark:bg-blue-950/30">
            <div className="text-xs font-bold text-blue-900 dark:text-blue-200 mb-1">
              {`${newestLabel} (newest)`}
            </div>
            <div className="text-xs text-slate-800 dark:text-slate-100">
              <span className="font-semibold">Name: </span>
              <span>{candidate.resolvedReplacedName || "(blank)"}</span>
            </div>
            <div className="text-xs text-slate-800 dark:text-slate-100 break-all">
              <span className="font-semibold">Email: </span>
              <span>{candidate.resolvedReplacedEmail || "(blank)"}</span>
            </div>
          </div>

          <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50">
            <div className="text-xs font-bold text-slate-900 dark:text-slate-100 mb-1">
              {liveLabel}
            </div>
            <div className="text-xs text-slate-800 dark:text-slate-100">
              <span className="font-semibold">Name: </span>
              <span>{candidate.liveName || "(blank)"}</span>
            </div>
            <div className="text-xs text-slate-800 dark:text-slate-100 break-all">
              <span className="font-semibold">Email: </span>
              <span>{candidate.liveEmail || "(blank)"}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() =>
              onChoose({
                driverName: candidate.liveName,
                email: candidate.liveEmail
              })
            }
            className="px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-white bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 rounded-lg cursor-pointer transition-colors"
          >
            {`Use ${liveLabel}`}
          </button>
          <button
            type="button"
            onClick={() =>
              onChoose({
                driverName: candidate.resolvedReplacedName,
                email: candidate.resolvedReplacedEmail
              })
            }
            className="px-3 py-1.5 text-xs font-semibold text-white bg-blue-600 hover:bg-blue-700 rounded-lg shadow-sm cursor-pointer transition-colors"
          >
            {`Use ${newestLabel} (newest)`}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
