/** Every product as one column: stock against its own reorder point. Columns under the line need an order. */
import { useMemo, useState } from "react";
import type { ProductRow } from "../../shared/schemas.ts";
import { chance, count, day } from "../lib/format.ts";
import { useWidth } from "../lib/hooks.ts";
import { STATUS, STATUSES, StatusTag } from "./ui.tsx";

const CAP = 3;
const ratio = (r: ProductRow) => (r.onHand + r.incoming) / Math.max(r.reorderPoint, 1);

export function Skyline({ rows, height = 260, onSelect }: { rows: ProductRow[]; height?: number; onSelect: (sku: string) => void }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const sorted = useMemo(() => [...rows].sort((a, b) => ratio(a) - ratio(b)), [rows]);
  const step = width / sorted.length;
  const top = 20;
  const y = (value: number) => top + (1 - Math.min(value, CAP) / CAP) * (height - top);
  const row = active === null ? null : sorted[active]!;
  const at = (clientX: number, box: DOMRect) => Math.max(0, Math.min(sorted.length - 1, Math.floor((clientX - box.left) / step)));
  return (
    <div>
      <div ref={ref} className="relative" style={{ height }}>
        {width > 0 && (
          <svg
            width={width} height={height} tabIndex={0} role="img" className="block cursor-pointer touch-pan-y"
            aria-label={`Stock of ${sorted.length} products against their reorder points. ${sorted.filter((r) => ratio(r) <= 1).length} are at or below. Use the arrow keys to move and Enter to open a product.`}
            onPointerMove={(e) => setActive(at(e.clientX, e.currentTarget.getBoundingClientRect()))} onPointerLeave={() => setActive(null)} onBlur={() => setActive(null)}
            onClick={(e) => onSelect(sorted[at(e.clientX, e.currentTarget.getBoundingClientRect())]!.sku)}
            onKeyDown={(e) => {
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                setActive((a) => Math.max(0, Math.min(sorted.length - 1, a === null ? 0 : a + (e.key === "ArrowRight" ? 1 : -1))));
              } else if (e.key === "Enter" && row) onSelect(row.sku);
            }}
          >
            {sorted.map((r, i) => (
              <rect
                key={r.sku} className="rise" x={i * step + 0.75} width={Math.max(step - 1.5, 1)} y={y(ratio(r))} height={Math.max(height - y(ratio(r)), 2)} rx={Math.min(2, step / 3)}
                fill={STATUS[r.status].color} opacity={active === null || active === i ? 1 : 0.4} style={{ animationDelay: `${i * 5}ms` }}
              />
            ))}
            <line x2={width} y1={y(1)} y2={y(1)} stroke="var(--ink)" strokeWidth="1.5" strokeDasharray="6 4" />
            <text x={width - 2} y={y(1) - 7} textAnchor="end" style={{ fill: "var(--ink)", fontWeight: 600, paintOrder: "stroke", stroke: "var(--bg)", strokeWidth: 4 }}>Reorder point</text>
          </svg>
        )}
        {row && (
          <div
            className="pointer-events-none absolute top-0 z-10 w-60 rounded-lg border border-line-strong bg-raised p-3 text-sm shadow-xl"
            style={(active! + 0.5) * step > width / 2 ? { right: Math.min(width - active! * step + 10, width - 240) } : { left: Math.min((active! + 1) * step + 10, width - 240) }}
          >
            <p className="font-semibold">{row.name}</p>
            <div className="my-1"><StatusTag status={row.status} /></div>
            <p className="text-soft">{count(row.onHand)} in stock, {count(row.incoming)} on order. Reorder point {count(row.reorderPoint)}.</p>
            {row.stockoutProbability >= 0.05 && <p className="text-soft">Chance of running out: {chance(row.stockoutProbability)}{row.stockoutDate && `, around ${day(row.stockoutDate)}`}</p>}
          </div>
        )}
        <span className="sr-only" aria-live="polite">{row && `${row.name}, ${STATUS[row.status].label}, ${count(row.onHand)} in stock, reorder point ${count(row.reorderPoint)}`}</span>
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-6 gap-y-1.5 text-sm">
        {STATUSES.map((s) => (
          <li key={s} className="flex items-center gap-2" title={STATUS[s].meaning}>
            <StatusTag status={s} /> <span className="num text-soft">{rows.filter((r) => r.status === s).length}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
