import { type ReactNode, useEffect } from "react";

/** 오른쪽(PC)·아래(모바일)에서 열리는 패널. Esc나 바깥을 누르면 닫힌다. */
export function Sheet({ title, onClose, children, footer }: { title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-30 flex items-end justify-center bg-slate-900/30 md:items-stretch md:justify-end" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[92vh] w-full flex-col overflow-hidden rounded-t-3xl bg-white shadow-xl md:max-h-none md:w-[28rem] md:rounded-none"
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
          <span className="text-sm text-slate-500">{title}</span>
          <button onClick={onClose} aria-label="닫기" className="h-8 w-8 rounded-full text-xl text-slate-400 hover:bg-slate-100">
            ×
          </button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="border-t border-slate-100 px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>
  );
}
