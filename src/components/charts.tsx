/** Hand-built SVG charts. All of them share one frame, one tooltip and one keyboard model. */
import { max, min } from "d3-array";
import { scaleBand, scaleLinear, scaleUtc } from "d3-scale";
import { area, line } from "d3-shape";
import { Table2 } from "lucide-react";
import { useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { short, weekdayDay } from "../lib/format.ts";
import { useWidth } from "../lib/hooks.ts";
import { Panel } from "./ui.tsx";

export interface Table {
  columns: string[];
  rows: (string | number)[][];
}

export function DataTable({ columns, rows, caption }: Table & { caption: string }) {
  return (
    <div className="max-h-80 overflow-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label={caption}>
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 bg-raised">
          <tr>{columns.map((c) => <th key={c} scope="col" className="px-3 py-2 font-medium whitespace-nowrap">{c}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i} className="border-t border-line">
              {row.map((cell, j) => <td key={j} className={`px-3 py-1.5 ${typeof cell === "number" ? "num" : ""}`}>{typeof cell === "number" ? cell.toLocaleString("en-GB") : cell}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface Key {
  label: string;
  color: string;
  shape?: "line" | "dash" | "area" | "box";
}
export function Legend({ keys }: { keys: Key[] }) {
  return (
    <ul className="mb-2 flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem] text-soft">
      {keys.map((k) => (
        <li key={k.label} className="flex items-center gap-2">
          <svg width="18" height="10" aria-hidden="true">
            {k.shape === "area" || k.shape === "box"
              ? <rect width={k.shape === "box" ? 10 : 18} height="10" rx="2" fill={k.color} opacity={k.shape === "area" ? 0.25 : 1} />
              : <line x1="1" x2="17" y1="5" y2="5" stroke={k.color} strokeWidth="2.5" strokeLinecap="round" strokeDasharray={k.shape === "dash" ? "4 4" : undefined} />}
          </svg>
          {k.label}
        </li>
      ))}
    </ul>
  );
}

/** A titled chart with a legend and the same data as a table. */
export function ChartPanel({ title, note, keys, table, actions, children, className }: {
  title: string; note?: ReactNode; keys?: Key[]; table: Table; actions?: ReactNode; children: ReactNode; className?: string;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Panel
      title={title} note={note} className={className}
      actions={
        <div className="no-print flex flex-wrap items-center gap-2">
          {actions}
          <button type="button" aria-pressed={asTable} onClick={() => setAsTable(!asTable)} className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-[0.8125rem] text-soft hover:bg-raised hover:text-ink">
            <Table2 size={15} aria-hidden="true" /> {asTable ? "Chart" : "Table"}
          </button>
        </div>
      }
    >
      {asTable ? <DataTable {...table} caption={title} /> : <>{keys && keys.length > 1 && <Legend keys={keys} />}{children}</>}
    </Panel>
  );
}

export function Tooltip({ x, width, title, rows, top = 4 }: { x: number; width: number; title: string; rows: { label: string; value: string; color?: string }[]; top?: number }) {
  const right = x > width / 2;
  return (
    <div
      className="pointer-events-none absolute z-20 min-w-36 rounded-lg border border-line-strong bg-raised px-3 py-2 text-[0.8125rem] shadow-xl"
      style={{ top, ...(right ? { right: width - x + 12 } : { left: x + 12 }) }}
    >
      <p className="mb-1 whitespace-nowrap text-soft">{title}</p>
      {rows.map((r) => (
        <p key={r.label} className="flex items-center gap-2 whitespace-nowrap">
          {r.color && <span className="h-0.5 w-3 rounded" style={{ background: r.color }} />}
          <strong className="num font-medium">{r.value}</strong>
          <span className="text-soft">{r.label}</span>
        </p>
      ))}
    </div>
  );
}

export interface Series {
  key: string;
  label: string;
  color: string;
  values: (number | null)[];
  dash?: boolean;
  fill?: boolean;
  width?: number;
}
const M = { top: 12, right: 14, bottom: 26, left: 44 };

/** Lines over calendar days, with an optional interval band, reference line and "today" divider. */
export function TimeChart({ dates, series, band, reference, today, height = 260, label, format = short, titleFor = weekdayDay, zero = true }: {
  dates: string[]; series: Series[]; band?: { label: string; low: (number | null)[]; high: (number | null)[]; color: string };
  reference?: { label: string; value: number }; today?: string; height?: number; label: string; format?: (v: number) => string; titleFor?: (iso: string) => string; zero?: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const inner = Math.max(width - M.left - M.right, 10);
  const x = scaleUtc([new Date(dates[0]!), new Date(dates.at(-1)!)], [0, inner]);
  const all = [...series.flatMap((s) => s.values), ...(band?.high ?? []), ...(band?.low ?? []), reference?.value ?? null].filter((v): v is number => v !== null);
  const y = scaleLinear([zero ? Math.min(0, min(all) ?? 0) : (min(all) ?? 0), max(all) || 1], [height - M.top - M.bottom, 0]).nice(4);
  const at = (i: number) => x(new Date(dates[i]!));
  const path = line<number | null>().defined((v) => v !== null).x((_, i) => at(i)).y((v) => y(v!));
  const fill = area<number | null>().defined((v) => v !== null).x((_, i) => at(i)).y0(y(y.domain()[0]!)).y1((v) => y(v!));
  const band2 = band && area<number>().defined((i) => band.low[i] !== null && band.high[i] !== null).x((i) => at(i)).y0((i) => y(band.low[i]!)).y1((i) => y(band.high[i]!));
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left - M.left;
    setActive(Math.max(0, Math.min(dates.length - 1, Math.round((px / inner) * (dates.length - 1)))));
  };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, PageUp: -7, PageDown: 7 }[e.key];
    if (step) setActive((a) => Math.max(0, Math.min(dates.length - 1, (a ?? dates.length - 1) + step)));
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };
  const shown = active === null ? [] : [
    ...series.filter((s) => s.values[active] !== null).map((s) => ({ label: s.label, value: format(s.values[active]!), color: s.color })),
    ...(band && band.low[active] !== null ? [{ label: band.label, value: `${format(band.low[active]!)} to ${format(band.high[active]!)}`, color: band.color }] : []),
  ];
  return (
    <div ref={ref} className="relative" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={label} tabIndex={0} onPointerMove={move} onPointerLeave={() => setActive(null)} onKeyDown={keys} onBlur={() => setActive(null)} className="block touch-pan-y">
          <g transform={`translate(${M.left},${M.top})`}>
            {y.ticks(4).map((t) => (
              <g key={t} transform={`translate(0,${y(t)})`}>
                <line x2={inner} stroke="var(--line)" />
                <text x={-10} dy="0.32em" textAnchor="end">{format(t)}</text>
              </g>
            ))}
            {x.ticks(Math.max(2, Math.min(8, Math.floor(inner / 90)))).map((t) => (
              <text key={+t} x={x(t)} y={y.range()[0]! + 19} textAnchor="middle">{t.toLocaleDateString("en-GB", { timeZone: "UTC", ...(dates.length > 200 ? { month: "short", year: "2-digit" } : { day: "numeric", month: "short" }) })}</text>
            ))}
            {today && (
              <g transform={`translate(${x(new Date(today))},0)`}>
                <line y2={y.range()[0]} stroke="var(--line-strong)" />
                <text x={-6} y={8} textAnchor="end">Today</text>
              </g>
            )}
            {band && band2 && <path d={band2(dates.map((_, i) => i)) ?? ""} fill={band.color} opacity={0.18} />}
            {series.filter((s) => s.fill).map((s) => <path key={s.key} d={fill(s.values) ?? ""} fill={s.color} opacity={0.12} />)}
            {reference && (
              <g transform={`translate(0,${y(reference.value)})`}>
                <line x2={inner} stroke="var(--soft)" strokeWidth={1.5} strokeDasharray="6 4" />
                <text x={inner} y={-6} textAnchor="end" style={{ fill: "var(--ink)" }}>{reference.label}</text>
              </g>
            )}
            {series.map((s) => <path key={s.key} d={path(s.values) ?? ""} fill="none" stroke={s.color} strokeWidth={s.width ?? 2} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={s.dash ? "5 5" : undefined} />)}
            {active !== null && (
              <g transform={`translate(${at(active)},0)`}>
                <line y2={y.range()[0]} stroke="var(--soft)" />
                {series.map((s) => s.values[active] !== null && <circle key={s.key} cy={y(s.values[active]!)} r={4.5} fill={s.color} stroke="var(--surface)" strokeWidth={2} />)}
              </g>
            )}
          </g>
        </svg>
      )}
      {active !== null && shown.length > 0 && <Tooltip x={M.left + at(active)} width={width} title={titleFor(dates[active]!)} rows={shown} />}
      <span className="sr-only" aria-live="polite">{active !== null && `${titleFor(dates[active]!)}: ${shown.map((r) => `${r.label} ${r.value}`).join(", ")}`}</span>
    </div>
  );
}

export interface Bar {
  key: string;
  label: string;
  /** Shorter text for the axis. */
  tick?: string;
  value: number;
  color?: string;
  detail?: { label: string; value: string }[];
}

/** Horizontal bars with the value at the tip. */
export function BarList({ items, format = short, color = "var(--mint)", label, onSelect, domain }: {
  items: Bar[]; format?: (v: number) => string; color?: string; label: string; onSelect?: (key: string) => void; domain?: number;
}) {
  const top = domain ?? (max(items, (i) => i.value) || 1);
  return (
    <ul aria-label={label} className="grid gap-0.5">
      {items.map((item) => {
        const content = (
          <>
            <span className="truncate" title={item.label}>{item.label}</span>
            <span className="relative flex h-4 items-center gap-2">
              <span className="h-3.5 min-w-0.5 rounded-r-[4px]" style={{ width: `${(item.value / top) * 82}%`, background: item.color ?? color }} />
              <span className="num shrink-0">{format(item.value)}</span>
            </span>
          </>
        );
        const row = "grid w-full grid-cols-[minmax(6rem,38%)_1fr] items-center gap-3 rounded-md px-1.5 py-1 text-left text-sm";
        const title = item.detail?.map((d) => `${d.label}: ${d.value}`).join("\n");
        return <li key={item.key} title={title}>{onSelect ? <button type="button" className={`${row} hover:bg-raised`} onClick={() => onSelect(item.key)}>{content}</button> : <div className={row}>{content}</div>}</li>;
      })}
    </ul>
  );
}

/** Vertical bars for ordered categories: weekdays, months, histogram bins. */
export function Columns({ items, height = 200, label, format = short, color = "var(--mint)", reference, every = 1 }: {
  items: Bar[]; height?: number; label: string; format?: (v: number) => string; color?: string; reference?: { label: string; value: number }; every?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const inner = Math.max(width - M.left - M.right, 10);
  const x = scaleBand(items.map((i) => i.key), [0, inner]).paddingInner(0.12);
  const y = scaleLinear([0, Math.max(max(items, (i) => i.value) || 1, reference?.value ?? 0)], [height - M.top - M.bottom, 0]).nice(4);
  const base = y(0);
  const bar = Math.min(x.bandwidth(), 28);
  const item = active === null ? null : items[active]!;
  return (
    <div ref={ref} className="relative" style={{ height }}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label={label} onPointerLeave={() => setActive(null)}>
          <g transform={`translate(${M.left},${M.top})`}>
            {y.ticks(4).map((t) => (
              <g key={t} transform={`translate(0,${y(t)})`}>
                <line x2={inner} stroke="var(--line)" />
                <text x={-10} dy="0.32em" textAnchor="end">{format(t)}</text>
              </g>
            ))}
            {items.map((i, n) => {
              const left = x(i.key)!;
              const h = Math.max(base - y(i.value), i.value > 0 ? 1.5 : 0);
              return (
                <g key={i.key} role="img" aria-label={`${i.label}: ${format(i.value)}`} onPointerEnter={() => setActive(n)}>
                  <rect x={left} width={x.step()} height={base} fill="transparent" />
                  <path
                    d={`M${left + (x.bandwidth() - bar) / 2},${base}v${-Math.max(h - 4, 0)}q0,${-Math.min(4, h)} 4,${-Math.min(4, h)}h${bar - 8}q4,0 4,${Math.min(4, h)}v${Math.max(h - 4, 0)}z`}
                    fill={i.color ?? color} opacity={active === null || active === n ? 1 : 0.55}
                  />
                  {n % every === 0 && <text x={left + x.bandwidth() / 2} y={base + 18} textAnchor="middle">{i.tick ?? i.label}</text>}
                </g>
              );
            })}
            {reference && (
              <g transform={`translate(0,${y(reference.value)})`} pointerEvents="none">
                <line x2={inner} stroke="var(--soft)" strokeWidth={1.5} strokeDasharray="6 4" />
                <text x={inner} y={-6} textAnchor="end" style={{ fill: "var(--ink)" }}>{reference.label}</text>
              </g>
            )}
          </g>
        </svg>
      )}
      {item && <Tooltip x={M.left + x(item.key)! + x.bandwidth() / 2} width={width} title={item.label} rows={[{ label: "", value: format(item.value) }, ...(item.detail ?? [])]} />}
    </div>
  );
}

/** Two-tone share bar with a legend, for a whole split into parts. */
export function ShareBar({ parts, label, onSelect }: { parts: { key: string; label: string; value: number; color: string; icon?: ReactNode }[]; label: string; onSelect?: (key: string) => void }) {
  const total = parts.reduce((sum, p) => sum + p.value, 0) || 1;
  return (
    <div role="group" aria-label={label}>
      <div className="flex h-2.5 gap-0.5" aria-hidden="true">
        {parts.filter((p) => p.value > 0).map((p) => <span key={p.key} className="rounded-full transition-[flex-grow] duration-500" style={{ flexGrow: p.value, flexBasis: 0, background: p.color }} />)}
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-2">
        {parts.map((p) => {
          const body = <>{p.icon}<strong className="font-semibold">{p.value}</strong><span className="text-soft">{p.label}</span></>;
          const text = `${p.label}: ${p.value} of ${total}`;
          return <li key={p.key}>{onSelect ? <button type="button" aria-label={text} onClick={() => onSelect(p.key)} className="flex items-center gap-1.5 text-sm hover:underline">{body}</button> : <span className="flex items-center gap-1.5 text-sm">{body}</span>}</li>;
        })}
      </ul>
    </div>
  );
}

export function Sparkline({ values, width = 96, height = 26 }: { values: number[]; width?: number; height?: number }) {
  const weekly = values.length > 14 ? Array.from({ length: Math.floor(values.length / 2) }, (_, i) => values[2 * i]! + values[2 * i + 1]!) : values;
  const x = scaleLinear([0, weekly.length - 1], [2, width - 2]);
  const y = scaleLinear([0, max(weekly) || 1], [height - 3, 3]);
  return (
    <svg width={width} height={height} aria-hidden="true" className="overflow-visible">
      <path d={line<number>().x((_, i) => x(i)).y((v) => y(v))(weekly) ?? ""} fill="none" stroke="var(--soft)" strokeWidth="1.5" strokeLinejoin="round" />
      <circle cx={x(weekly.length - 1)} cy={y(weekly.at(-1)!)} r="2.5" fill="var(--ink)" />
    </svg>
  );
}
