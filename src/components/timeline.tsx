/**
 * Drag the order date and see whether the shelf runs empty. Everything is
 * recalculated in the browser from the product's own forecast, stock, open
 * orders and supplier lead time, with the same code the API uses.
 */
import { max } from "d3-array";
import { scaleLinear } from "d3-scale";
import { animate } from "motion";
import { Pause, Play } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { addDays } from "../../shared/dates.ts";
import { decide, type Policy } from "../../shared/inventory.ts";
import { orderOn, project, reorderDay } from "../../shared/projection.ts";
import type { ProductDetail } from "../../shared/schemas.ts";
import { count, day as shortDay, money, plural, short } from "../lib/format.ts";
import { useReducedMotion, useWidth } from "../lib/hooks.ts";
import { Button } from "./ui.tsx";

const PAST = 21;
const AHEAD = 42;
const LATEST = 28;

export function useOrderPlan(detail: ProductDetail, policy: Policy) {
  const best = useMemo(() => Math.min(reorderDay(detail.inputs, policy), LATEST), [detail, policy]);
  const [position, setPosition] = useState(best);
  useEffect(() => setPosition(best), [best]);
  const orderDay = Math.round(position);
  const plan = useMemo(() => {
    const decision = decide(detail.inputs, policy);
    const order = orderOn(detail.inputs, policy, orderDay);
    const days = project(detail.inputs, AHEAD, order, policy.demandFactor);
    const missed = days.reduce((sum, d) => sum + d.missed, 0);
    return { decision, order, days, missed, empty: days.filter((d) => d.missed > 0.5).length, value: missed * detail.product.unitPrice };
  }, [detail, policy, orderDay]);
  return { ...plan, best, orderDay, position, setPosition };
}
export type OrderPlan = ReturnType<typeof useOrderPlan>;

export function ReorderTimeline({ detail, plan, height = 320, demo = false, player = false }: { detail: ProductDetail; plan: OrderPlan; height?: number; demo?: boolean; player?: boolean }) {
  const { decision, order, days, position, setPosition, best } = plan;
  const [ref, width] = useWidth<HTMLDivElement>();
  const reduced = useReducedMotion();
  const hatch = useId();
  const dragging = useRef(false);
  const touched = useRef(false);
  const [cursor, setCursor] = useState<number | null>(null);
  const playback = useRef<{ stop: () => void } | null>(null);

  const narrow = width < 640;
  const pad = { top: 58, right: narrow ? 12 : 28, bottom: 28, left: narrow ? 40 : 56 };
  const inner = Math.max(width - pad.left - pad.right, 10);
  const past = narrow ? 10 : PAST;
  const history = detail.stock.slice(-(past + 1));
  const x = scaleLinear([-past, AHEAD], [0, inner]);
  const y = scaleLinear(
    [0, Math.max(max(history, (h) => h.onHand) ?? 0, max(days, (d) => d.open) ?? 0, decision.reorderPoint * 1.15, 1)], [height - pad.top - pad.bottom, 0],
  ).nice(4);
  const floor = y(0);

  const historyPath = history.map((h, i) => `${i ? "L" : "M"}${x(i - history.length + 1)},${y(h.onHand)}`).join("");
  const aheadPath = `M${x(0)},${y(detail.inputs.onHand)}${days.map((d) => `L${x(d.day - 1)},${y(d.open)}L${x(d.day)},${y(d.close)}`).join("")}`;
  const gaps = days.reduce<[number, number][]>((list, d) => {
    if (d.missed <= 0.5) return list;
    const last = list.at(-1);
    if (last && last[1] === d.day - 1) last[1] = d.day;
    else list.push([d.day - 1, d.day]);
    return list;
  }, []);
  const longest = [...gaps].sort((a, b) => b[1] - b[0] - (a[1] - a[0]))[0];

  // On the landing page the date moves late and back once, to show what dragging does.
  useEffect(() => {
    if (!demo || reduced || touched.current || width === 0) return;
    const run = animate(best, [best, Math.min(best + 15, LATEST), Math.min(best + 15, LATEST), best], {
      duration: 6.5, delay: 1.6, times: [0, 0.4, 0.62, 1], ease: "easeInOut", onUpdate: (v) => !touched.current && setPosition(v),
    });
    return () => run.stop();
  }, [demo, reduced, best, width === 0, setPosition]);

  const pick = (e: PointerEvent<SVGSVGElement>) => {
    const px = e.clientX - e.currentTarget.getBoundingClientRect().left - pad.left;
    setPosition(Math.max(0, Math.min(LATEST, x.invert(px))));
  };
  const keys = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, PageUp: 7, PageDown: -7 }[e.key];
    const next = e.key === "Home" ? 0 : e.key === "End" ? LATEST : step ? Math.round(position) + step : null;
    if (next === null) return;
    e.preventDefault();
    touched.current = true;
    setPosition(Math.max(0, Math.min(LATEST, next)));
  };
  useEffect(() => () => playback.current?.stop(), []);
  const play = () => {
    if (playback.current) {
      playback.current.stop();
      playback.current = null;
      return setCursor(null);
    }
    playback.current = animate(0, AHEAD, {
      duration: reduced ? 0.01 : 7, ease: "linear", onUpdate: setCursor,
      onComplete: () => (playback.current = null),
    });
  };
  const now = cursor === null ? null : cursor <= 0 ? { stock: detail.inputs.onHand, missed: 0 } : (() => {
    const d = days[Math.min(Math.ceil(cursor), AHEAD) - 1]!;
    return { stock: d.open + (d.close - d.open) * (cursor - (d.day - 1)), missed: d.missed };
  })();
  const orderedBy = cursor !== null && cursor >= order.day;
  const readout = now && cursor !== null
    ? `${shortDay(addDays(detail.businessDate, Math.round(cursor)))}: ${count(now.stock)} in stock. ${
        now.missed > 0.5 ? "The shelf is empty." : cursor >= order.arrives ? `${count(order.quantity)} units have arrived.` : orderedBy ? `Order placed, arriving ${shortDay(addDays(detail.businessDate, order.arrives))}.` : now.stock <= decision.reorderPoint ? "At the reorder point." : "Above the reorder point."}`
    : "";
  const label = (d: number) => shortDay(addDays(detail.businessDate, d));
  const orderX = x(position);
  // A delivery is on the shelf when its day starts, which is where the stock line jumps.
  const arriveX = x(order.arrives > AHEAD ? AHEAD : order.arrives - 1);

  return (
    <div>
      <div ref={ref} style={{ height }} className="relative select-none">
        {width > 0 && (
          <svg
            width={width} height={height} className="block touch-pan-y" aria-label={`Expected stock of ${detail.product.name} over the next ${AHEAD} days`} role="group"
            onPointerDown={(e) => {
              dragging.current = true;
              touched.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              pick(e);
            }}
            onPointerMove={(e) => dragging.current && pick(e)}
            onPointerUp={() => {
              dragging.current = false;
              setPosition(Math.round);
            }}
            onPointerCancel={() => (dragging.current = false)}
          >
            <defs>
              <pattern id={hatch} width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <line y2="7" stroke="var(--watch)" strokeWidth="1.5" opacity="0.4" />
              </pattern>
            </defs>
            <g transform={`translate(${pad.left},${pad.top})`}>
              {y.ticks(4).map((t) => (
                <g key={t} transform={`translate(0,${y(t)})`}>
                  <line x2={inner} stroke="var(--line)" />
                  <text x={-10} dy="0.32em" textAnchor="end">{short(t)}</text>
                </g>
              ))}
              {(narrow ? [0, 14, 28, 42] : [-14, 0, 7, 14, 21, 28, 35, 42]).map((d) => <text key={d} x={x(d)} y={floor + 20} textAnchor={d === AHEAD ? "end" : "middle"}>{d === 0 ? "Today" : label(d)}</text>)}
              <rect y={y(decision.safetyStock)} width={inner} height={Math.max(floor - y(decision.safetyStock), 0)} fill={`url(#${hatch})`} />
              {!narrow && floor - y(decision.safetyStock) > 18 && <text x={6} y={y(decision.safetyStock) + 15}>Safety stock</text>}
              <line x1={x(0)} x2={x(0)} y1={-4} y2={floor} stroke="var(--line-strong)" />

              {gaps.map(([from, to]) => (
                <g key={from}>
                  <rect x={x(from)} width={x(to) - x(from)} y={0} height={floor} fill="var(--critical)" opacity="0.16" />
                  <line x1={x(from)} x2={x(to)} y1={floor} y2={floor} stroke="var(--critical)" strokeWidth="5" />
                </g>
              ))}
              {longest && x(longest[1]) - x(longest[0]) > 70 && (
                <text x={(x(longest[0]) + x(longest[1])) / 2} y={floor - 14} textAnchor="middle" style={{ fill: "var(--critical-text)", fontWeight: 600, fontSize: 13 }}>
                  Empty {plural(longest[1] - longest[0], "day")}
                </text>
              )}
              <path d={`${aheadPath}L${x(AHEAD)},${floor}L${x(0)},${floor}Z`} fill="var(--accent)" opacity="0.1" />
              <path d={historyPath} fill="none" stroke="var(--soft)" strokeWidth="2" strokeLinejoin="round" />
              <path d={aheadPath} fill="none" stroke="var(--accent)" strokeWidth="2.5" strokeLinejoin="round" />

              <g transform={`translate(0,${y(decision.reorderPoint)})`}>
                <line x2={inner} stroke="var(--reorder)" strokeWidth="1.5" strokeDasharray="6 4" />
                <text x={inner} y={-7} textAnchor="end" style={{ fill: "var(--ink)", fontWeight: 600 }}>Reorder point {count(decision.reorderPoint)}</text>
              </g>
              <circle cx={x(0)} cy={y(detail.inputs.onHand)} r="4.5" fill="var(--ink)" stroke="var(--bg)" strokeWidth="2" />

              {/* Lead time: from the order to the delivery */}
              <g>
                <line x1={orderX} x2={arriveX} y1={-14} y2={-14} stroke="var(--line-strong)" strokeWidth="1.5" />
                <line x1={arriveX} x2={arriveX} y1={-14} y2={y(days[Math.min(order.arrives, AHEAD) - 1]!.open)} stroke="var(--line-strong)" strokeWidth="1.5" />
                {/* Centred between the order label, which is 88 wide, and the delivery. */}
                {arriveX - orderX > 144 && <text x={(orderX + 46 + arriveX) / 2} y={-21} textAnchor="middle">{decision.leadTimeDays}-day lead time</text>}
                {order.arrives < AHEAD - (narrow ? 12 : 4) && (
                  <text x={arriveX + 7} y={-10} style={{ fill: "var(--ink)", fontWeight: 600 }}>+{count(order.quantity)}{!narrow && `, ${label(order.arrives)}`}</text>
                )}
              </g>
              {now && cursor !== null && (
                <g transform={`translate(${x(cursor)},0)`} pointerEvents="none">
                  <line y2={floor} stroke="var(--ink)" opacity="0.5" />
                  <circle cy={y(now.stock)} r="7" fill={now.missed > 0.5 ? "var(--critical)" : now.stock <= decision.reorderPoint ? "var(--reorder)" : "var(--accent)"} stroke="var(--bg)" strokeWidth="2.5" />
                </g>
              )}
              <g
                role="slider" tabIndex={0} aria-label="Order date" aria-valuemin={0} aria-valuemax={LATEST} aria-valuenow={Math.round(position)}
                aria-valuetext={`Order on ${label(order.day)}, arrives ${label(order.arrives)}, ${plan.empty ? `empty for ${plural(plan.empty, "day")}` : "never empty"}`}
                transform={`translate(${orderX},0)`} onKeyDown={keys} className="cursor-ew-resize"
              >
                <line y1={-20} y2={floor} stroke="var(--accent)" strokeWidth="2" />
                <rect x={position > 24 && narrow ? -84 : -44} y={-46} width={88} height={27} rx={7} fill="var(--accent)" />
                <text x={position > 24 && narrow ? -40 : 0} y={-28} textAnchor="middle" style={{ fill: "var(--accent-ink)", fontWeight: 700, fontSize: 12.5 }}>{order.day === 0 ? "Order today" : `Order ${label(order.day)}`}</text>
                <rect x={-14} y={-46} width={28} height={floor + 46} fill="transparent" />
              </g>
            </g>
          </svg>
        )}
      </div>
      {player && (
        <div className="mt-2 flex min-h-9 flex-wrap items-center gap-3">
          <Button size="sm" onClick={play}>
            {playback.current ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />} {playback.current ? "Stop" : "Play six weeks"}
          </Button>
          <p className="text-sm text-soft" aria-live="off">{readout || "Watch stock run down, reach the reorder point and refill."}</p>
        </div>
      )}
    </div>
  );
}

/** What the chosen date means, in words. */
export function PlanReadout({ detail, plan }: { detail: ProductDetail; plan: OrderPlan }) {
  const { order, empty, value, best } = plan;
  const label = (d: number) => (d === 0 ? "today" : `on ${shortDay(addDays(detail.businessDate, d))}`);
  return (
    <p aria-live="polite">
      Order {count(order.quantity)} {label(order.day)} and they arrive {label(order.arrives)}.{" "}
      {empty
        ? <strong className="text-critical-text">The shelf is empty for {plural(empty, "day")}, about {money(value)} of sales missed.</strong>
        : <strong>The shelf never runs empty.</strong>}{" "}
      {order.day !== best && <span className="text-soft">The recommended date is {label(best).replace("on ", "")}.</span>}
    </p>
  );
}
