import { motion } from "motion/react";
import { Link } from "react-router";
import { daysBetween } from "../../shared/dates.ts";
import type { Policy } from "../../shared/inventory.ts";
import { DEFAULT_SETTINGS, type ProductDetail, type ProductRow } from "../../shared/schemas.ts";
import { PlanReadout, ReorderTimeline, useOrderPlan } from "../components/timeline.tsx";
import { buttonClass, ErrorState } from "../components/ui.tsx";
import { useCompact, useReducedMotion } from "../lib/hooks.ts";

export const POLICY: Policy = { serviceLevel: DEFAULT_SETTINGS.serviceLevel, coverDays: DEFAULT_SETTINGS.coverDays, demandFactor: 1, leadTimeExtra: 0 };

/** A best seller that needs an order in the next few days and runs out if it comes late, so the timeline has a decision to show. */
export function pickHero(rows: ProductRow[], today: string): ProductRow | undefined {
  const ranked = [...rows].sort((a, b) => b.salesValue - a.salesValue);
  const due = (r: ProductRow) => (r.orderBy ? daysBetween(today, r.orderBy) : -1);
  // The demonstration moves the date up to 15 days later than ideal.
  const lateHurts = (r: ProductRow) => r.stockoutDate !== null && daysBetween(today, r.stockoutDate) < Math.min(due(r) + 15, 28) + r.leadTimeDays - 1;
  const clear = ranked.filter((r) => r.incoming === 0 && lateHurts(r));
  return (
    clear.find((r) => r.model === "LightGBM" && r.xyz !== "Z" && due(r) >= 3 && due(r) <= 9) ??
    clear.find((r) => due(r) >= 1 && due(r) <= 20) ?? clear.find((r) => r.onHand > 0) ??
    ranked.find((r) => r.orderQuantity > 0 && r.onHand > r.safetyStock) ?? ranked[0]
  );
}

const LINES = ["Your Next Reorder", "Should Never Be", "a Guess."];

export function Hero({ detail, error, retry, sku }: { detail?: ProductDetail; error?: Error; retry: () => void; sku?: string }) {
  const reduced = useReducedMotion();
  return (
    <section data-theme="dark" className="overflow-hidden pt-24 sm:pt-26">
      <div className="mx-auto grid max-w-[90rem] items-end gap-x-14 gap-y-7 px-5 sm:px-10 lg:grid-cols-[1.9fr_1fr]">
        <h1 className="text-[clamp(2rem,9.4vw,2.6rem)] sm:text-[clamp(2.6rem,6.3vw,5.6rem)] leading-[1.02] tracking-[-0.045em]">
          {LINES.map((line, i) => (
            <span key={line} className="-mb-[0.14em] block overflow-hidden pb-[0.14em]">
              <motion.span className="block" initial={reduced ? false : { y: "110%" }} animate={{ y: 0 }} transition={{ duration: 0.9, delay: 0.08 * i, ease: [0.2, 0.8, 0.2, 1] }}>{line} </motion.span>
            </span>
          ))}
        </h1>
        <div className="lg:pb-2">
          <p className="max-w-lg text-lg text-soft">Forecast demand, identify inventory risks and make smarter replenishment decisions with predictive retail intelligence.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Link to="/app" viewTransition className={buttonClass("primary", "lg")}>Explore Inventory Intelligence</Link>
            <Link to={sku ? `/app/inventory?product=${sku}` : "/app/inventory"} viewTransition className={buttonClass("secondary", "lg")}>View Live Demo</Link>
          </div>
        </div>
      </div>
      {detail ? <Stage detail={detail} /> : error ? <div className="mx-auto max-w-xl px-5 py-20"><ErrorState error={error} retry={retry} /></div> : <div className="h-[34rem]" />}
    </section>
  );
}

function Stage({ detail }: { detail: ProductDetail }) {
  const compact = useCompact();
  const reduced = useReducedMotion();
  const plan = useOrderPlan(detail, POLICY);
  return (
    <div className="mx-auto mt-9 max-w-[90rem] px-1 pb-10 sm:mt-10 sm:px-10">
      <div className="grid gap-x-14 gap-y-3 px-4 sm:px-0 lg:grid-cols-[1.9fr_1fr]">
        <p><strong className="font-display text-lg font-semibold">{detail.product.name}</strong><span className="block text-soft">Drag the order date and watch the shelf.</span></p>
        <div className="min-h-19"><PlanReadout detail={detail} plan={plan} /></div>
      </div>
      <motion.div className="mt-3" initial={reduced ? false : { clipPath: "inset(0 100% 0 0)" }} animate={{ clipPath: "inset(-20px 0% -20px 0)" }} transition={{ duration: 1.3, ease: [0.3, 0.7, 0.2, 1] }}>
        <ReorderTimeline detail={detail} plan={plan} height={compact ? 330 : 385} demo />
      </motion.div>
      <p className="mt-2 px-4 text-sm text-soft sm:px-0">Demonstration data: real 2011 sales from a UK gift shop, with simulated stock and suppliers. The line assumes demand follows the forecast.</p>
    </div>
  );
}
