import { ArrowRight } from "lucide-react";
import { motion, useScroll, useSpring } from "motion/react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { Link, ScrollRestoration, useNavigate } from "react-router";
import { decide } from "../../shared/inventory.ts";
import {
  insightsSchema, modelReport, productDetail, productList, segmentsSchema, type ProductDetail, type ProductRow,
} from "../../shared/schemas.ts";
import { Conversation } from "../components/assistant.tsx";
import { Wordmark } from "../components/brand.tsx";
import { Calculation } from "../components/calculation.tsx";
import { Legend, Sparkline } from "../components/charts.tsx";
import { ForecastChart, forecastKeys } from "../components/forecast-chart.tsx";
import { Matrix, SEGMENT_ADVICE, share, type SegmentKey } from "../components/matrix.tsx";
import { ModelComparison } from "../components/model-comparison.tsx";
import { Skyline } from "../components/skyline.tsx";
import { buttonClass, Loaded, Segmented, Skeleton, Slider, StatusTag, StockBar, STATUS } from "../components/ui.tsx";
import { useResource } from "../lib/api.ts";
import { chance, count, fullDay, percent, plural } from "../lib/format.ts";
import { useSeen, useTitle } from "../lib/hooks.ts";
import { Hero, pickHero, POLICY } from "./hero.tsx";

const PRODUCTS = "/products?pageSize=200";
const REPOSITORY = "https://github.com/amannanda-22/stockout-predictor";

export default function Landing() {
  useTitle("Know what to stock before you run out");
  const list = useResource(PRODUCTS, productList);
  const rows = list.data?.items ?? [];
  const hero = useMemo(() => (list.data ? pickHero(list.data.items, list.data.businessDate) : undefined), [list.data]);
  const detail = useResource(hero ? `/products/${hero.sku}` : null, productDetail);
  return (
    <div>
      <Header />
      <main>
        <Hero detail={detail.data} sku={hero?.sku} error={list.error ?? detail.error} retry={list.error ? list.retry : detail.retry} />
        <Preview rows={rows} />
        <Journey detail={detail.data} />
        <Forecasting rows={rows} />
        <Replenishment rows={rows} />
        <Segmentation />
        <Assistant today={list.data?.businessDate} />
        <Performance />
        <Closing />
      </main>
      <Footer />
      <ScrollRestoration getKey={(at) => at.pathname + at.key} />
    </div>
  );
}

function Header() {
  return (
    <header data-theme="dark" className="absolute inset-x-0 top-0 z-20 bg-transparent!">
      <div className="mx-auto flex h-18 max-w-[90rem] items-center gap-7 px-5 sm:px-10">
        <Link to="/" aria-label="Stock-out Predictor home" className="mr-auto"><Wordmark /></Link>
        <nav aria-label="Sections" className="hidden gap-7 text-sm text-soft lg:flex">
          {[["#how", "How it works"], ["#forecast", "Forecasting"], ["#assistant", "Assistant"], ["#results", "Results"]].map(([href, label]) => <a key={href} href={href} className="hover:text-ink">{label}</a>)}
          <a href={REPOSITORY} className="hover:text-ink">Source code</a>
        </nav>
        <Link to="/app" viewTransition className={buttonClass("secondary")}>Dashboard</Link>
      </div>
    </header>
  );
}

function Section({ id, theme, children, className = "" }: { id?: string; theme: "dark" | "light"; children: ReactNode; className?: string }) {
  return <section id={id} data-theme={theme} className="scroll-mt-4"><div className={`mx-auto max-w-[90rem] px-5 py-20 sm:px-10 sm:py-28 ${className}`}>{children}</div></section>;
}
const Title = ({ children }: { children: ReactNode }) => <h2 className="max-w-[20ch] text-[clamp(1.9rem,3.6vw,3.2rem)] leading-[1.08] tracking-[-0.035em]">{children}</h2>;

function Preview({ rows }: { rows: ProductRow[] }) {
  const navigate = useNavigate();
  const [ref, seen] = useSeen<HTMLDivElement>();
  const urgent = rows.filter((r) => r.orderQuantity > 0).sort((a, b) => b.stockoutProbability - a.stockoutProbability || b.exposure - a.exposure).slice(0, 4);
  const open = (sku: string) => void navigate(`/app/inventory?product=${sku}`, { viewTransition: true });
  return (
    <Section theme="dark">
      <div className="mb-12 grid gap-x-14 gap-y-5 lg:grid-cols-[1.9fr_1fr] lg:items-end">
        <Title>{rows.length ? `${rows.length} products, each held to its own line.` : "Every product, held to its own line."}</Title>
        <p className="text-soft">The dashed line is the reorder point. It moves for every product with its forecast, its supplier's lead time and how uncertain both are. Columns that fall below it need an order.</p>
      </div>
      <div ref={ref} className="min-h-80">{seen && rows.length > 0 && <Skyline rows={rows} height={300} onSelect={open} />}</div>
      <ul className="mt-12 grid gap-x-10 border-t border-line sm:grid-cols-2 xl:grid-cols-4">
        {urgent.map((r) => (
          <li key={r.sku} className="border-b border-line xl:border-b-0">
            <button type="button" onClick={() => open(r.sku)} className="group grid w-full gap-2.5 py-5 text-left">
              <StatusTag status={r.status} />
              <span className="font-display text-lg leading-snug font-semibold group-hover:underline">{r.name}</span>
              <StockBar row={r} />
              <span className="text-sm text-soft">{r.onHand ? `${count(r.onHand)} left` : "Out of stock"}, {chance(r.stockoutProbability)} risk. Order {count(r.orderQuantity)}.</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** One product followed through every stage, with its actual figures. */
function Journey({ detail }: { detail?: ProductDetail }) {
  const root = useRef<HTMLOListElement>(null);
  const { scrollYProgress } = useScroll({ target: root, offset: ["start 0.75", "end 0.6"] });
  const progress = useSpring(scrollYProgress, { stiffness: 120, damping: 30 });
  const quality = useResource("/insights", insightsSchema).data?.quality;
  if (!detail) return <Section id="how" theme="light"><Title>From sales data to an order you approve</Title><Skeleton className="mt-12 h-96" /></Section>;
  const p = detail.product;
  const plan = decide(detail.inputs, POLICY);
  const sold = detail.history.slice(-28).reduce((sum, h) => sum + h.value, 0);
  const low = Math.min(...detail.forecast.filter((f) => f.mean > 0).map((f) => f.low));
  const high = Math.max(...detail.forecast.map((f) => f.high));
  const steps: { name: string; text: string; figure: string; caption: string; aside?: ReactNode }[] = [
    { name: "Sales data", text: `Each day's sales are checked, cleaned and added to the history.${quality ? ` It started from ${count(quality.raw_rows)} real invoice lines.` : ""}`, figure: count(sold), caption: "sold in the last 28 days", aside: <Sparkline values={detail.history.slice(-56).map((h) => h.value)} width={170} height={44} /> },
    { name: "Forecast", text: `${p.model} predicts the next 28 days, one day at a time, with a range around each.`, figure: count(p.forecast28), caption: "expected in the next 28 days", aside: <span className="text-sm text-soft">Between {count(low)} and {count(high)} on a single open day</span> },
    { name: "Inventory risk", text: "The forecast is set against stock on hand, open deliveries and how long the supplier takes.", figure: chance(p.stockoutProbability), caption: `risk of running out in the ${p.leadTimeDays}-day lead time`, aside: <StatusTag status={p.status} /> },
    { name: "Reorder calculation", text: "Lead-time demand plus safety stock gives the reorder point. Everything here can be checked by hand.", figure: count(plan.reorderPoint), caption: "units is the point to reorder", aside: <span className="num text-sm text-soft">{count(plan.leadTimeDemand)} + {count(plan.safetyStock)}</span> },
    { name: "Recommendation", text: detail.rationale, figure: p.orderQuantity ? count(p.orderQuantity) : "Wait", caption: p.orderQuantity ? "units to order now" : p.orderBy ? `then order around ${fullDay(p.orderBy)}` : "no order needed" },
    { name: "Your approval", text: "You approve, change or reject it. Only then does a purchase order draft become final, and nothing is ever sent to a supplier by itself.", figure: "You", caption: "make the last call" },
  ];
  return (
    <Section id="how" theme="light">
      <div className="grid gap-x-16 gap-y-12 lg:grid-cols-[1fr_1.7fr]">
        <div className="self-start lg:sticky lg:top-16">
          <Title>From sales data to an order you approve</Title>
          <p className="mt-5 max-w-sm text-soft">These are the actual figures for <strong className="text-ink">{p.name}</strong> on {fullDay(detail.businessDate)}, the shop's current date.</p>
        </div>
        <ol ref={root} className="relative">
          <span aria-hidden="true" className="absolute top-3 bottom-3 left-[7px] w-0.5 bg-line" />
          <motion.span aria-hidden="true" className="absolute top-3 bottom-3 left-[7px] w-0.5 origin-top bg-accent" style={{ scaleY: progress }} />
          {steps.map((s) => (
            <li key={s.name} className="relative grid gap-x-8 gap-y-3 pb-12 pl-10 last:pb-0 sm:grid-cols-[1fr_13.5rem]">
              <span aria-hidden="true" className="absolute top-2 left-0 size-4 rounded-full border-[3px] border-accent bg-bg" />
              <div><h3 className="text-xl">{s.name}</h3><p className="mt-1.5 max-w-md text-soft">{s.text}</p></div>
              <div><p className="font-display text-4xl font-semibold tracking-tight">{s.figure}</p><p className="mt-1 text-sm text-soft">{s.caption}</p>{s.aside && <div className="mt-2">{s.aside}</div>}</div>
            </li>
          ))}
        </ol>
      </div>
    </Section>
  );
}

function Forecasting({ rows }: { rows: ProductRow[] }) {
  const [kind, setKind] = useState<"X" | "Y" | "Z">("Y");
  const options = useMemo(() => {
    const top = [...rows].filter((r) => r.model === "LightGBM").sort((a, b) => b.salesValue - a.salesValue);
    return { X: top.find((r) => r.xyz === "X"), Y: top.find((r) => r.xyz === "Y"), Z: top.find((r) => r.xyz === "Z") };
  }, [rows]);
  const row = options[kind];
  const detail = useResource(row ? `/products/${row.sku}` : null, productDetail);
  const text = { X: "Demand barely moves from week to week, so the range is tight and little safety stock is needed.", Y: "There is a pattern with real swings in it. The range widens and so does the safety stock.", Z: "Sales come in bursts. The forecast says so instead of pretending to know the day." };
  return (
    <Section id="forecast" theme="light" className="pt-0! sm:pt-0!">
      <div className="mb-9 grid gap-x-14 gap-y-5 border-t border-line pt-20 sm:pt-28 lg:grid-cols-[1.9fr_1fr] lg:items-end">
        <Title>A forecast that shows how unsure it is</Title>
        <p className="text-soft">One number per day hides the risk. Each forecast here comes with the range that should hold the real figure eight days out of ten, and that range sets the safety stock.</p>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-x-6 gap-y-3">
        <Segmented label="Kind of demand" value={kind} onChange={setKind} options={[["X", "Steady"], ["Y", "Variable"], ["Z", "Erratic"]]} />
        <p className="text-sm"><strong>{row?.name}</strong> <span className="text-soft">{text[kind]}</span></p>
      </div>
      <Loaded resource={detail} skeleton={<Skeleton className="h-96" />}>{(d) => <><Legend keys={forecastKeys} /><ForecastChart detail={d} height={380} past={75} /></>}</Loaded>
    </Section>
  );
}

function Replenishment({ rows }: { rows: ProductRow[] }) {
  const pick = useMemo(() => [...rows].filter((r) => r.orderQuantity > 0 && r.model === "LightGBM" && r.xyz !== "Z").sort((a, b) => b.salesValue - a.salesValue)[0], [rows]);
  const detail = useResource(pick ? `/products/${pick.sku}` : null, productDetail);
  return (
    <Section theme="dark">
      <div className="mb-14 grid gap-5">
        <Title>Change an assumption. See the order change.</Title>
        <p className="max-w-lg text-soft">The quantity is arithmetic you can follow, recalculated in your browser as you move a slider.</p>
      </div>
      <Loaded resource={detail} skeleton={<Skeleton className="h-96" />}>{(d) => <Planner detail={d} />}</Loaded>
    </Section>
  );
}

function Planner({ detail }: { detail: ProductDetail }) {
  const [policy, setPolicy] = useState(POLICY);
  const plan = decide(detail.inputs, policy);
  const base = decide(detail.inputs, POLICY);
  const { icon: Icon, color, label } = STATUS[plan.status];
  return (
    <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[1fr_1fr_1.1fr]">
      <div className="grid content-start gap-5">
        <h3 className="text-xl">{detail.product.name}</h3>
        <Slider label="Demand" min={0.5} max={2} step={0.05} value={policy.demandFactor} format={(v) => `${v >= 1 ? "+" : "−"}${count(Math.abs(v - 1) * 100)}%`} onChange={(demandFactor) => setPolicy({ ...policy, demandFactor })} />
        <Slider label="Longer lead time" min={0} max={30} value={policy.leadTimeExtra} format={(v) => `+${v} days`} onChange={(leadTimeExtra) => setPolicy({ ...policy, leadTimeExtra })} />
        <Slider label="Service level" min={0.8} max={0.995} step={0.005} value={policy.serviceLevel} format={(v) => percent(v, 1)} onChange={(serviceLevel) => setPolicy({ ...policy, serviceLevel })} />
        <Slider label="Days to cover" min={7} max={84} step={7} value={policy.coverDays} format={(v) => `${v} days`} onChange={(coverDays) => setPolicy({ ...policy, coverDays })} />
      </div>
      <div className="self-center" aria-live="polite">
        <p className="text-soft">Order</p>
        <p className="font-display text-[clamp(4rem,9vw,7.5rem)] leading-none font-semibold tracking-[-0.05em] text-accent-text">{count(plan.orderQuantity)}</p>
        <p className="mt-4 flex items-center gap-2"><Icon size={18} style={{ color }} aria-hidden="true" /> {label}, {chance(plan.stockoutProbability)} risk of running out</p>
        <p className="mt-1 text-soft">{plan.orderQuantity === base.orderQuantity ? "This is today's recommendation." : `Today's recommendation is ${count(base.orderQuantity)}.`}</p>
      </div>
      <Calculation decision={plan} inputs={detail.inputs} policy={policy} />
    </div>
  );
}

function Segmentation() {
  const segments = useResource("/segments", segmentsSchema);
  const [segment, setSegment] = useState<SegmentKey>("AX");
  return (
    <Section theme="light">
      <div className="grid items-center gap-x-16 gap-y-10 lg:grid-cols-[1fr_1.5fr]">
        <div>
          <Title>Spend attention where it pays</Title>
          <p className="mt-5 max-w-md text-soft">ABC ranks products by the money they bring in. XYZ ranks them by how steady their demand is. Together they say how closely each one needs watching.</p>
          <Loaded resource={segments} skeleton={<Skeleton className="mt-8 h-28" />}>
            {(data) => {
              const cell = data.cells.find((c) => `${c.abc}${c.xyz}` === segment)!;
              return (
                <div className="mt-8 min-h-36 border-t-2 border-accent pt-5" aria-live="polite">
                  <p className="font-display text-xl font-semibold">Class {segment}: {plural(cell.products, "product")}, {share(cell.salesShare)} of sales</p>
                  <p className="mt-2 max-w-md">{SEGMENT_ADVICE[segment]}</p>
                  <Link to={`/app/inventory?segment=${segment}`} viewTransition className="mt-3 inline-flex items-center gap-1.5 font-semibold text-accent-text hover:underline">See these products <ArrowRight size={16} aria-hidden="true" /></Link>
                </div>
              );
            }}
          </Loaded>
        </div>
        <Loaded resource={segments} skeleton={<Skeleton className="h-96" />}>{(data) => <Matrix cells={data.cells} selected={segment} onSelect={setSegment} />}</Loaded>
      </div>
    </Section>
  );
}

function Assistant({ today }: { today?: string }) {
  return (
    <Section id="assistant" theme="dark">
      <div className="grid gap-x-16 gap-y-10 lg:grid-cols-[1fr_1.35fr]">
        <div className="lg:sticky lg:top-16 lg:self-start">
          <Title>Ask it. Then check its working.</Title>
          <p className="mt-5 max-w-md text-soft">The assistant answers from the same figures as the dashboard, and shows each tool it used. It can prepare a purchase order. It cannot approve one: that step waits for you, even if you close the page.</p>
          <p className="mt-4 max-w-md text-soft">This is the live assistant. Pick a question or type your own.</p>
        </div>
        <div className="min-h-72 rounded-2xl border border-line bg-surface p-4 sm:p-6">
          {today && <Conversation compact today={today} suggestions={["Which products should I reorder this week?", "What happens if lead times increase by 5 days?", "Which A-class products need attention?", "Draft a purchase order for Aldermoor Textiles"]} />}
        </div>
      </div>
    </Section>
  );
}

function Performance() {
  const report = useResource("/models", modelReport);
  return (
    <Section id="results" theme="light">
      <div className="mb-12 grid gap-5">
        <Title>{report.data ? `Tested on ${report.data.metrics.folds * report.data.metrics.horizon} days it had not seen` : "Tested on days it had not seen"}</Title>
        <p className="max-w-lg text-soft">Error on 28-day demand, the figure an order depends on. Shorter bars are better. The result that does not flatter the model is here too.</p>
      </div>
      <Loaded resource={report} skeleton={<Skeleton className="h-80" />}>
        {(data) => (
          <>
            <ModelComparison metrics={data.metrics} />
            <div className="mt-10 flex flex-wrap items-baseline gap-x-10 gap-y-4 border-t border-line pt-7">
              <p className="max-w-lg flex-1 basis-80">The 80% forecast range held <strong>{percent(data.metrics.interval.calibrated, 1)}</strong> of unseen days. Safety stock relies on that being honest.</p>
              <Link to="/app/models" viewTransition className={buttonClass("secondary", "lg")}>See every test</Link>
            </div>
          </>
        )}
      </Loaded>
    </Section>
  );
}

function Closing() {
  return (
    <section className="bg-[#c8f04b] text-[#14210a]">
      <div className="mx-auto grid max-w-[90rem] gap-x-14 gap-y-8 px-5 py-24 sm:px-10 sm:py-32">
        <h2 className="text-[clamp(2.4rem,6.3vw,5.6rem)] leading-[1.02] tracking-[-0.045em]">Know What to Stock. <span className="block">Before You Run Out.</span></h2>
        <div className="flex flex-wrap gap-3">
          <Link to="/app" viewTransition className="inline-flex h-12 items-center gap-2 rounded-lg bg-[#14210a] px-5 font-semibold text-[#f4f8e6] hover:bg-[#22350f]">Open the dashboard <ArrowRight size={18} aria-hidden="true" /></Link>
          <a href={REPOSITORY} className="inline-flex h-12 items-center rounded-lg border border-[#14210a] px-5 font-semibold hover:bg-[#b7de3f]">Read the source</a>
        </div>
      </div>
    </section>
  );
}

function Footer() {
  return (
    <footer data-theme="dark">
      <div className="mx-auto flex max-w-[90rem] flex-wrap items-start justify-between gap-x-14 gap-y-8 px-5 py-12 text-sm text-soft sm:px-10">
        <div className="max-w-xl">
          <span className="text-ink"><Wordmark /></span>
          <p className="mt-4">Sales data: <a className="underline hover:text-ink" href="https://archive.ics.uci.edu/dataset/502/online+retail+ii">Online Retail II</a> by Daqing Chen, UCI Machine Learning Repository, CC BY 4.0. Stock levels, suppliers, lead times and purchase orders are simulated.</p>
        </div>
        <nav aria-label="Footer" className="flex gap-7"><Link to="/app" viewTransition className="hover:text-ink">Dashboard</Link><a href="/api/docs" className="hover:text-ink">API reference</a><a href={REPOSITORY} className="hover:text-ink">Source code</a></nav>
      </div>
    </footer>
  );
}
