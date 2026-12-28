/** The mark is the inventory cycle itself: stock runs down, an order lands, stock runs down again. The dot is the moment to order. */
export function Mark({ size = 28, className = "" }: { size?: number; className?: string }) {
  return (
    <svg viewBox="2 4 28 24" width={size} height={(size * 24) / 28} aria-hidden="true" className={className}>
      <path d="M5.5 8 16 23V8l10.5 15" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="23" r="4.2" fill="var(--accent)" stroke="var(--bg)" strokeWidth="1.8" />
    </svg>
  );
}

export function Wordmark({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap">
      <Mark className="brand-mark shrink-0" />
      {!compact && <span className="font-display text-[1.02rem] font-semibold tracking-[-0.03em]">Stock-out Predictor</span>}
    </span>
  );
}

/** Draws the mark: down to the reorder point, then the order lands. */
export function Loader({ label = "Loading" }: { label?: string }) {
  return (
    <div role="status" className="grid min-h-60 place-items-center">
      <div className="grid justify-items-center gap-3 text-soft">
        <svg viewBox="2 4 28 24" width="56" height="48" aria-hidden="true">
          <path d="M5.5 8 16 23V8l10.5 15" fill="none" stroke="var(--line-strong)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
          <path
            d="M5.5 8 16 23V8l10.5 15" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"
            strokeDasharray="62" style={{ animation: "saw 1.5s cubic-bezier(.5,0,.3,1) infinite" }}
          />
          <circle cx="16" cy="23" r="3.6" fill="var(--accent)" style={{ transformOrigin: "16px 23px", animation: "land 1.5s ease infinite" }} />
        </svg>
        <span className="text-sm">{label}</span>
      </div>
    </div>
  );
}
