import type { Segments } from "../../shared/schemas.ts";
import { percent, plural } from "../lib/format.ts";

/** Small shares are named as such: "0% of sales" would be untrue. */
export const share = (value: number) => (value > 0 && value < 0.01 ? "under 1%" : percent(value));

export type SegmentKey = `${"A" | "B" | "C"}${"X" | "Y" | "Z"}`;
export const SEGMENT_ADVICE: Record<SegmentKey, string> = {
  AX: "High value and steady. Order little and often, and trust the forecast.",
  AY: "High value with some swings. Review weekly, and check the season.",
  AZ: "High value but erratic. Decide these by hand: the forecast is least certain where a mistake costs most.",
  BX: "Mid value and steady. Good candidates for routine reordering.",
  BY: "Mid value with some swings. Follow the recommendation and check promotions.",
  BZ: "Mid value and erratic. Hold more safety stock or order in smaller lots.",
  CX: "Low value and steady. Order in bulk and rarely.",
  CY: "Low value with some swings. Order in bulk with a simple rule.",
  CZ: "Low value and erratic. Ask whether each one is worth keeping in stock.",
};

/** Cell shade shows the share of sales; the number shows how many products earn it. */
export function Matrix({ cells, selected, onSelect }: { cells: Segments["cells"]; selected: SegmentKey; onSelect: (segment: SegmentKey) => void }) {
  const top = Math.max(...cells.map((c) => c.salesShare));
  const heading = { X: "X: steady", Y: "Y: variable", Z: "Z: erratic" };
  const side = { A: ["A", "Top sellers"], B: ["B", "Middle"], C: ["C", "Tail"] };
  return (
    <div role="group" aria-label="ABC/XYZ matrix" className="grid grid-cols-[3.4rem_repeat(3,1fr)] gap-1.5 sm:grid-cols-[6rem_repeat(3,1fr)]">
      <span />
      {(["X", "Y", "Z"] as const).map((x) => <span key={x} className="pb-1 text-center text-sm text-soft">{heading[x]}</span>)}
      {(["A", "B", "C"] as const).map((a) => [
        <span key={a} className="self-center"><span className="font-display text-xl font-semibold">{side[a][0]}</span><span className="hidden text-sm text-soft sm:block">{side[a][1]}</span></span>,
        ...(["X", "Y", "Z"] as const).map((x) => {
          const cell = cells.find((c) => c.abc === a && c.xyz === x)!;
          const key: SegmentKey = `${a}${x}`;
          const on = key === selected;
          return (
            <button
              key={key} type="button" aria-pressed={on} onClick={() => onSelect(key)}
              aria-label={`Class ${key}: ${plural(cell.products, "product")}, ${share(cell.salesShare)} of sales, ${cell.toReorder} to order`}
              className={`relative isolate aspect-[1.15] min-h-24 w-full overflow-hidden rounded-lg border p-2.5 text-left transition-[border-color,transform] active:scale-[0.985] sm:aspect-[1.55] sm:p-3.5 ${on ? "border-accent-text shadow-[0_0_0_1px_var(--accent-text)]" : "border-line hover:border-line-strong"}`}
            >
              <span className="absolute inset-0 -z-10 bg-mint" style={{ opacity: 0.04 + 0.42 * Math.sqrt(cell.salesShare / top) }} />
              <span className="font-display text-2xl font-semibold sm:text-3xl">{cell.products}</span>
              <span className="block text-[0.8125rem] leading-tight">{share(cell.salesShare)} of sales</span>
              {cell.toReorder > 0 && <span className="mt-0.5 block text-[0.8125rem] leading-tight">{cell.toReorder} to order</span>}
            </button>
          );
        }),
      ])}
    </div>
  );
}
