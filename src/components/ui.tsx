import { AlertTriangle, ChevronDown, CircleCheck, Eye, PackagePlus, PackageX, X, type LucideIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, useSyncExternalStore, type ComponentProps, type ReactNode } from "react";
import type { ProductRow, Status } from "../../shared/schemas.ts";
import { count } from "../lib/format.ts";

const looks = {
  primary: "bg-accent text-accent-ink hover:brightness-110 font-semibold",
  secondary: "border border-line-strong bg-raised hover:border-soft",
  ghost: "text-soft hover:bg-raised hover:text-ink",
  danger: "border border-critical/60 text-critical-text hover:bg-critical/10",
};
export const buttonClass = (look: keyof typeof looks = "secondary", size: "sm" | "md" | "lg" = "md") =>
  `inline-flex shrink-0 items-center justify-center gap-2 rounded-lg whitespace-nowrap transition-[filter,background-color,border-color,transform] active:scale-[0.98] disabled:opacity-45 disabled:active:scale-100 ${
    { sm: "h-8 px-2.5 text-[0.8125rem]", md: "h-9.5 px-3.5 text-sm", lg: "h-12 px-5 text-base" }[size]
  } ${looks[look]}`;

export function Button({ look, size, busy, children, className = "", ...rest }: ComponentProps<"button"> & { look?: keyof typeof looks; size?: "sm" | "md" | "lg"; busy?: boolean }) {
  return (
    <button type="button" {...rest} disabled={rest.disabled || busy} aria-busy={busy || undefined} className={`${buttonClass(look, size)} ${className}`}>
      {children}
    </button>
  );
}

export function IconButton({ label, icon: Icon, className = "", ...rest }: ComponentProps<"button"> & { label: string; icon: LucideIcon }) {
  return (
    <button type="button" aria-label={label} title={label} {...rest} className={`grid size-9.5 shrink-0 place-items-center rounded-lg text-soft hover:bg-raised hover:text-ink disabled:opacity-40 ${className}`}>
      <Icon size={18} aria-hidden="true" />
    </button>
  );
}

// ---- Status -------------------------------------------------------------------------------------------------------
export const STATUS: Record<Status, { label: string; meaning: string; color: string; icon: LucideIcon }> = {
  critical: { label: "Critical", meaning: "Likely to run out before a new order can arrive", color: "var(--critical)", icon: PackageX },
  reorder: { label: "Reorder", meaning: "At or below the reorder point", color: "var(--reorder)", icon: PackagePlus },
  watch: { label: "Watch", meaning: "Close to the reorder point", color: "var(--watch)", icon: Eye },
  healthy: { label: "Healthy", meaning: "Enough stock for now", color: "var(--healthy)", icon: CircleCheck },
};
export const STATUSES = Object.keys(STATUS) as Status[];

export function StatusTag({ status }: { status: Status }) {
  const { label, color, icon: Icon } = STATUS[status];
  return (
    <span className="inline-flex items-center gap-1.5 text-sm font-medium whitespace-nowrap">
      <Icon size={16} style={{ color }} aria-hidden="true" />
      {label}
    </span>
  );
}

/** Stock on hand against the reorder point (tick) and the target level (full width). */
export function StockBar({ row, className = "" }: { row: Pick<ProductRow, "onHand" | "reorderPoint" | "targetLevel" | "status">; className?: string }) {
  const span = Math.max(row.targetLevel, row.reorderPoint * 1.25, 1);
  const share = (value: number) => Math.min(value / span, 1);
  return (
    <span className={`relative block h-2 rounded-full bg-line ${className}`} role="img" aria-label={`${count(row.onHand)} in stock, reorder point ${count(row.reorderPoint)}`}>
      <span className="absolute inset-0 overflow-hidden rounded-full">
        <span
          className="absolute inset-0 origin-left rounded-full transition-transform duration-700 ease-out"
          style={{ background: STATUS[row.status].color, transform: `translateX(${(share(row.onHand) - 1) * 100}%)` }}
        />
      </span>
      <span className="absolute -inset-y-1 w-0.5 rounded bg-ink" style={{ left: `${share(row.reorderPoint) * 100}%` }} />
    </span>
  );
}

// ---- Layout -------------------------------------------------------------------------------------------------------
export function PageHeader({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-7 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="max-w-2xl">
        <h1 className="text-[1.65rem] sm:text-[1.9rem]">{title}</h1>
        {children && <p className="mt-1.5 text-soft">{children}</p>}
      </div>
      {actions && <div className="no-print flex flex-wrap gap-2">{actions}</div>}
    </header>
  );
}

export function Panel({ title, note, actions, children, className = "" }: { title?: ReactNode; note?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`min-w-0 rounded-xl border border-line bg-surface p-4 sm:p-5 ${className}`}>
      {title && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0 flex-1 basis-56">
            <h2 className="text-[1.05rem]">{title}</h2>
            {note && <p className="mt-1 text-sm text-soft">{note}</p>}
          </div>
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Figure({ label, value, note, tone }: { label: string; value: ReactNode; note?: ReactNode; tone?: string }) {
  return (
    <div className="min-w-0">
      <dt className="text-sm text-soft">{label}</dt>
      <dd className="mt-0.5 font-display text-2xl font-semibold tracking-tight" style={tone ? { color: tone } : undefined}>{value}</dd>
      {note && <dd className="mt-0.5 text-[0.8125rem] text-soft">{note}</dd>}
    </div>
  );
}

export function ErrorState({ error, retry }: { error: Error; retry?: () => void }) {
  return (
    <div role="alert" className="grid justify-items-start gap-3 rounded-xl border border-critical/50 bg-critical/8 p-5">
      <p className="flex items-center gap-2 font-semibold"><AlertTriangle size={18} className="text-critical" aria-hidden="true" /> This could not be loaded</p>
      <p className="text-soft">{error.message}</p>
      {retry && <Button size="sm" onClick={retry}>Try again</Button>}
    </div>
  );
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid justify-items-center gap-2 px-6 py-12 text-center">
      <p className="font-display text-lg font-semibold">{title}</p>
      {children && <p className="max-w-md text-soft">{children}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export const Skeleton = ({ className = "h-40" }: { className?: string }) => <div className={`skeleton ${className}`} aria-hidden="true" />;

/** Shows data, a loading outline, or an error with a way back. */
export function Loaded<T>({ resource, children, skeleton }: { resource: { data?: T; error?: Error; retry: () => void }; children: (data: T) => ReactNode; skeleton?: ReactNode }) {
  if (resource.data) return children(resource.data);
  if (resource.error) return <ErrorState error={resource.error} retry={resource.retry} />;
  return <div role="status" aria-label="Loading">{skeleton ?? <Skeleton className="h-72" />}</div>;
}

// ---- Controls -----------------------------------------------------------------------------------------------------
export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: (props: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode }) {
  const id = useId();
  const described = error || hint ? `${id}-note` : undefined;
  return (
    <div className="grid min-w-0 content-start gap-1.5">
      <label htmlFor={id} className="text-sm font-medium">{label}</label>
      {children({ id, "aria-describedby": described, "aria-invalid": error ? true : undefined })}
      {described && <p id={described} className={`text-[0.8125rem] ${error ? "text-critical-text" : "text-soft"}`}>{error ?? hint}</p>}
    </div>
  );
}

export function Select({ options, className = "", ...rest }: ComponentProps<"select"> & { options: [value: string, label: string][] }) {
  return (
    <span className={`relative inline-block ${className}`}>
      <select {...rest} className="field w-full appearance-none pr-9">
        {options.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <ChevronDown size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 right-2.5 -translate-y-1/2 text-soft" />
    </span>
  );
}

export function Slider({ label, value, min, max, step = 1, format, onChange, hint }: {
  label: string; value: number; min: number; max: number; step?: number; format: (value: number) => string; onChange: (value: number) => void; hint?: string;
}) {
  const id = useId();
  return (
    <div>
      <div className="flex items-baseline justify-between gap-4">
        <label htmlFor={id} className="text-sm font-medium">{label}</label>
        <output htmlFor={id} className="num">{format(value)}</output>
      </div>
      <input
        id={id} type="range" min={min} max={max} step={step} value={value} aria-valuetext={format(value)} onChange={(e) => onChange(Number(e.target.value))}
        style={{ "--fill": `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties}
      />
      {hint && <p className="text-[0.8125rem] text-soft">{hint}</p>}
    </div>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: [T, ReactNode][]; onChange: (value: T) => void }) {
  return (
    <div role="group" aria-label={label} className="inline-flex max-w-full overflow-x-auto rounded-lg border border-line bg-surface p-0.5 [scrollbar-width:none]">
      {options.map(([key, text]) => (
        <button
          key={key} type="button" aria-pressed={key === value} onClick={() => onChange(key)}
          className={`h-8 shrink-0 rounded-[6px] px-3 text-[0.8125rem] whitespace-nowrap transition-colors ${key === value ? "bg-raised font-semibold text-ink shadow-[0_0_0_1px_var(--line-strong)]" : "text-soft hover:text-ink"}`}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

// ---- Overlays -----------------------------------------------------------------------------------------------------
/** Native dialog: the browser handles focus, Escape and the page behind it. */
export function Overlay({ open, onClose, label, kind = "modal", children }: { open: boolean; onClose: () => void; label: string; kind?: "modal" | "drawer"; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Keep the last content while the panel slides away.
  const [content, setContent] = useState<ReactNode>(null);
  useEffect(() => {
    const dialog = ref.current!;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  useEffect(() => {
    if (open) return;
    const timer = setTimeout(() => setContent(null), 340);
    return () => clearTimeout(timer);
  }, [open]);
  if (open && content !== children) setContent(children);
  return (
    <dialog
      ref={ref} aria-label={label} className={`${kind} no-print overflow-y-auto overscroll-contain`} onClose={onClose} onCancel={(e) => e.target !== ref.current && e.stopPropagation()}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      {open ? children : content}
    </dialog>
  );
}

export function OverlayHeader({ title, note, onClose }: { title: ReactNode; note?: ReactNode; onClose: () => void }) {
  return (
    <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-line bg-surface px-5 py-4 sm:px-6">
      <div className="min-w-0">
        <h2 className="text-lg">{title}</h2>
        {note && <div className="mt-0.5 text-sm text-soft">{note}</div>}
      </div>
      <IconButton label="Close" icon={X} onClick={onClose} className="-mt-1 -mr-2" />
    </div>
  );
}

// ---- Toasts -------------------------------------------------------------------------------------------------------
interface Toast { id: number; text: string; bad: boolean }
let toasts: Toast[] = [];
const watchers = new Set<() => void>();
const publish = (next: Toast[]) => {
  toasts = next;
  watchers.forEach((w) => w());
};
export function toast(text: string, bad = false) {
  const id = Date.now() + Math.random();
  publish([...toasts.slice(-2), { id, text, bad }]);
  setTimeout(() => publish(toasts.filter((t) => t.id !== id)), bad ? 8000 : 4500);
}
export function Toaster() {
  const items = useSyncExternalStore((w) => (watchers.add(w), () => void watchers.delete(w)), () => toasts);
  return (
    <div aria-live="polite" className="no-print pointer-events-none fixed inset-x-4 bottom-4 z-50 grid justify-items-center gap-2 sm:justify-items-end">
      {items.map((t) => (
        <p key={t.id} className="appear pointer-events-auto flex max-w-md items-center gap-2.5 rounded-lg border border-line-strong bg-raised px-4 py-3 text-sm shadow-xl">
          {t.bad ? <AlertTriangle size={17} className="shrink-0 text-critical" aria-hidden="true" /> : <CircleCheck size={17} className="shrink-0 text-healthy" aria-hidden="true" />}
          {t.text}
        </p>
      ))}
    </div>
  );
}
