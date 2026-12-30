import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/** A section that can be minimised. Each browser remembers how it was left. */
export function Collapsible({ id, title, summary, defaultOpen = false, children }: { id: string; title: ReactNode; summary?: ReactNode; defaultOpen?: boolean; children: ReactNode }) {
  const key = `talorys.open.${id}`;
  const [open, setOpen] = useState(() => {
    try {
      const saved = localStorage.getItem(key);
      return saved === null ? defaultOpen : saved === "1";
    } catch {
      return defaultOpen;
    }
  });
  return (
    <details
      open={open}
      className="group rounded-xl border border-border bg-surface"
      onToggle={(event) => {
        const next = event.currentTarget.open;
        if (next === open) return;
        setOpen(next);
        try { localStorage.setItem(key, next ? "1" : "0"); } catch { /* private mode: not remembered */ }
      }}
    >
      <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{title}</h2>
          {summary && <span className="block truncate text-xs text-fg-muted">{summary}</span>}
        </span>
        <ChevronDown className="h-4 w-4 shrink-0 text-fg-muted transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="border-t border-border">{children}</div>
    </details>
  );
}
