import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Mail, X } from "lucide-react";
import type { ReplacedRecipientCandidate, RecipientOverride } from "../utils/csvParser";

interface RecipientChoiceModalProps {
  candidate: ReplacedRecipientCandidate;
  onChoose: (override: RecipientOverride) => void;
  onCancel: () => void;
}

type RecipientOptionKey = "newest" | "live";

export function RecipientChoiceModal({
  candidate,
  onChoose,
  onCancel
}: RecipientChoiceModalProps) {
  const [selectedOption, setSelectedOption] = useState<RecipientOptionKey | null>(null);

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

  const handleContinue = () => {
    if (selectedOption === "newest") {
      onChoose({
        driverName: candidate.resolvedReplacedName,
        email: candidate.resolvedReplacedEmail
      });
    } else if (selectedOption === "live") {
      onChoose({
        driverName: candidate.liveName,
        email: candidate.liveEmail
      });
    }
  };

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
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0 bg-blue-50 dark:bg-blue-500/15 border border-blue-200/80 dark:border-blue-500/30 text-blue-600 dark:text-blue-400">
              <Mail className="w-4 h-4" aria-hidden="true" />
            </span>
            <h3
              id="recipient-choice-modal-title"
              className="text-sm font-bold text-slate-900 dark:text-white leading-tight"
            >
              Choose email recipient
            </h3>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            title="Close"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        <fieldset className="space-y-2.5 mb-4">
          <legend className="sr-only">Choose email recipient</legend>

          <label
            data-recipient-option="newest"
            className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all cursor-pointer select-none ${
              selectedOption === "newest"
                ? "border-blue-500 dark:border-blue-400 bg-blue-50/80 dark:bg-blue-950/45 ring-1 ring-blue-500/30 dark:ring-blue-400/30"
                : "border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40 hover:border-blue-300 dark:hover:border-blue-600/60"
            }`}
          >
            <input
              type="radio"
              name="recipient-choice"
              value="newest"
              checked={selectedOption === "newest"}
              onChange={() => setSelectedOption("newest")}
              className="mt-1 h-4 w-4 shrink-0 accent-blue-600 cursor-pointer"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  {newestLabel}
                </span>
                <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[9px] font-bold uppercase tracking-wider bg-blue-600 dark:bg-blue-500 text-white">
                  NEW
                </span>
              </div>
              <div className="text-xs text-slate-800 dark:text-slate-100 font-medium truncate">
                {candidate.resolvedReplacedName || "(blank)"}
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300 break-all mt-0.5">
                {candidate.resolvedReplacedEmail || "(blank)"}
              </div>
            </div>
          </label>

          <label
            data-recipient-option="live"
            className={`flex items-start gap-3 p-3.5 rounded-xl border transition-all cursor-pointer select-none ${
              selectedOption === "live"
                ? "border-blue-500 dark:border-blue-400 bg-blue-50/80 dark:bg-blue-950/45 ring-1 ring-blue-500/30 dark:ring-blue-400/30"
                : "border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40 hover:border-blue-300 dark:hover:border-blue-600/60"
            }`}
          >
            <input
              type="radio"
              name="recipient-choice"
              value="live"
              checked={selectedOption === "live"}
              onChange={() => setSelectedOption("live")}
              className="mt-1 h-4 w-4 shrink-0 accent-blue-600 cursor-pointer"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 mb-1">
                <span className="text-xs font-bold text-slate-900 dark:text-white">
                  {liveLabel}
                </span>
              </div>
              <div className="text-xs text-slate-800 dark:text-slate-100 font-medium truncate">
                {candidate.liveName || "(blank)"}
              </div>
              <div className="text-xs text-slate-600 dark:text-slate-300 break-all mt-0.5">
                {candidate.liveEmail || "(blank)"}
              </div>
            </div>
          </label>
        </fieldset>

        <p className="text-[11px] text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-[#0b2342]/60 border border-slate-200/80 dark:border-[#1e436c]/80 rounded-lg px-3 py-2.5 leading-relaxed mb-5">
          You will be asked again on the next Send if they still differ. Stored addresses are not changed.
        </p>

        <div className="flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="w-full sm:w-auto px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-slate-800 border border-slate-300 dark:border-slate-600 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={selectedOption === null}
            onClick={handleContinue}
            className={`w-full sm:w-auto px-4 py-2 text-xs font-semibold rounded-lg transition-colors ${
              selectedOption === null
                ? "bg-slate-200 dark:bg-slate-700/70 text-slate-400 dark:text-slate-500 cursor-not-allowed"
                : "text-white bg-blue-600 hover:bg-blue-700 shadow-sm cursor-pointer"
            }`}
          >
            Continue to email
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
