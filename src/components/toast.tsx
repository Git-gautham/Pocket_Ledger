"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";

type Toast = { id: number; text: string; action?: { label: string; run: () => void | Promise<void> } };
type Show = (text: string, action?: Toast["action"]) => void;

const ToastContext = createContext<Show>(() => {});

export function useToast() {
  return useContext(ToastContext);
}

/** One toast at a time, bottom centre, 4s (6s when it carries an Undo). */
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Toast | null>(null);
  const show = useCallback<Show>((text, action) => setToast({ id: Date.now(), text, action }), []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast((cur) => (cur?.id === toast.id ? null : cur)), toast.action ? 6000 : 4000);
    return () => clearTimeout(t);
  }, [toast]);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <div aria-live="polite" className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex justify-center px-4 lg:bottom-8">
        {toast && (
          <p role="status" className="pointer-events-auto flex items-center gap-4 rounded-full bg-fg py-2 pl-4 pr-2 text-sm text-bg shadow-lg">
            <span className="pr-2">{toast.text}</span>
            {toast.action && (
              <button
                className="rounded-full px-3 py-1 font-semibold text-accent-soft hover:bg-white/10"
                onClick={async () => {
                  const a = toast.action!;
                  setToast(null);
                  await a.run();
                }}
              >
                {toast.action.label}
              </button>
            )}
          </p>
        )}
      </div>
    </ToastContext.Provider>
  );
}
