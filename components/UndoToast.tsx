"use client";

import { useEffect } from "react";
import { useStore } from "@/lib/store";

const SHOWN_FOR = 6_000;

/** One message at the bottom of the screen with an Undo, gone after a few seconds. */
export function UndoToast() {
  const { notice, undoNotice, dismissNotice } = useStore();

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(dismissNotice, SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [notice, dismissNotice]);

  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-0 z-[60] flex justify-center px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pointer-events-none"
    >
      {notice && (
        <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-2)] pl-4 pr-2 py-1.5 text-sm shadow-xl shadow-black/50">
          <span className="min-w-0 break-words">{notice.text}</span>
          {notice.undo && (
            <button
              type="button"
              onClick={undoNotice}
              className="shrink-0 min-h-11 px-3 rounded-lg font-semibold text-accent hover:bg-[var(--surface)] cursor-pointer"
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}
