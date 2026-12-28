import { Check, ChevronDown, Download, FilePlus2, RotateCcw, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { decide } from "../../shared/inventory.ts";
import {
  DEFAULT_SETTINGS, draftOrder, draftOrderList, historyList, productDetail, recommendationList, recommendationRow, settingsSchema, simulationSchema,
  type RecommendationRow, type Scenario, type Settings, type Simulation,
} from "../../shared/schemas.ts";
import { Calculation } from "../components/calculation.tsx";
import { OrderCard, type OrderDecision } from "../components/order-card.tsx";
import { Button, Empty, Field, IconButton, Loaded, PageHeader, Panel, Segmented, Skeleton, Slider, STATUS, StatusTag, toast } from "../components/ui.tsx";
import { ApiError, download, invalidate, request, useResource } from "../lib/api.ts";
import { chance, count, moment, percent, plural } from "../lib/format.ts";
import { useDebounced, useProductDrawer, useTitle } from "../lib/hooks.ts";

type Tab = "decide" | "orders" | "history" | "scenario";
const STATE = { pending: "Pending", approved: "Approved", rejected: "Rejected", draft_created: "On a draft" } as const;

export default function ReorderPage() {
  useTitle("Reorder Recommendations");
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") ?? "decide") as Tab;
  const list = useResource("/recommendations", recommendationList);
  const orders = useResource("/purchase-orders", draftOrderList);
  const waiting = orders.data?.items.filter((o) => o.status === "draft").length ?? 0;
  return (
    <>
      <PageHeader title="Reorder Recommendations" actions={<Button onClick={() => void download("/recommendations.csv").then((n) => toast(`Saved ${n}`), (e: Error) => toast(e.message, true))}><Download size={16} aria-hidden="true" /> Export CSV</Button>}>
        Approve what you want, turn it into purchase order drafts, then sign off each draft. Nothing is ever sent to a supplier.
      </PageHeader>
      <div className="mb-5">
        <Segmented<Tab>
          label="View" value={tab} onChange={(next) => setParams(next === "decide" ? {} : { tab: next }, { preventScrollReset: true })}
          options={[["decide", "Recommendations"], ["orders", waiting ? `Purchase orders (${waiting})` : "Purchase orders"], ["scenario", "What if"], ["history", "History"]]}
        />
      </div>
      {tab === "decide" && <Loaded resource={list} skeleton={<Skeleton className="h-96" />}>{(data) => <Decide items={data.items} today={data.businessDate} focus={params.get("focus")} onDrafted={() => setParams({ tab: "orders" })} />}</Loaded>}
      {tab === "orders" && <Orders resource={orders} today={list.data?.businessDate ?? ""} />}
      {tab === "scenario" && <WhatIf />}
      {tab === "history" && <History />}
    </>
  );
}

function Decide({ items, today, focus, onDrafted }: { items: RecommendationRow[]; today: string; focus: string | null; onDrafted: () => void }) {
  const [show, setShow] = useState<"all" | keyof typeof STATE>("all");
  const [expanded, setExpanded] = useState<string | null>(focus);
  const [busy, setBusy] = useState<string | null>(null);
  const settings = useResource("/settings", settingsSchema);
  const approved = items.filter((i) => i.state === "approved");
  const counts = (state: keyof typeof STATE) => items.filter((i) => i.state === state).length;
  const visible = show === "all" ? items : items.filter((i) => i.state === show);

  const act = async (key: string, work: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await work();
      invalidate();
      toast(done);
      return true;
    } catch (error) {
      toast((error as Error).message, true);
      return false;
    } finally {
      setBusy(null);
    }
  };
  const draft = async () => {
    const lines = approved.map((r) => ({ sku: r.sku, quantity: r.quantity, orderDate: r.orderDate, note: r.note || undefined }));
    const suppliers = new Set(approved.map((r) => r.supplier)).size;
    if (await act("draft", () => request("POST", "/purchase-orders", draftOrderList, { lines }), `${plural(suppliers, "draft")} created`)) onDrafted();
  };

  if (items.length === 0) return <Panel><Empty title="Nothing to order">Every product is above its reorder point. Try "What if" to see how a change in demand or lead time would alter that.</Empty></Panel>;
  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented label="Show" value={show} onChange={setShow} options={[["all", `All ${items.length}`], ...(Object.keys(STATE) as (keyof typeof STATE)[]).map((s): [keyof typeof STATE, string] => [s, `${STATE[s]} ${counts(s)}`])]} />
        <p className="text-sm text-soft">{plural(items.reduce((sum, i) => sum + (i.state === "rejected" ? 0 : i.quantity), 0), "unit")} recommended or approved</p>
      </div>
      {visible.length === 0 ? <Panel><Empty title={`No ${STATE[show as keyof typeof STATE].toLowerCase()} recommendations`} /></Panel> : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
          {visible.map((row) => (
            <Recommendation
              key={row.sku} row={row} today={today} settings={settings.data ?? DEFAULT_SETTINGS} open={expanded === row.sku} scroll={focus === row.sku} busy={busy === row.sku}
              onToggle={() => setExpanded(expanded === row.sku ? null : row.sku)}
              onDecide={(body, done) => act(row.sku, () => request("POST", `/recommendations/${row.sku}/decision`, recommendationRow, body), done)}
            />
          ))}
        </ul>
      )}
      {approved.length > 0 && (
        <div className="appear sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line-strong bg-raised px-4 py-3 shadow-2xl sm:px-5">
          <p><strong>{approved.length} approved</strong> <span className="text-soft">for {plural(new Set(approved.map((r) => r.supplier)).size, "supplier")}, {plural(approved.reduce((sum, r) => sum + r.quantity, 0), "unit")}</span></p>
          <Button look="primary" busy={busy === "draft"} onClick={() => void draft()}><FilePlus2 size={16} aria-hidden="true" /> Create purchase order drafts</Button>
        </div>
      )}
    </div>
  );
}

type Body = { action: "approve" | "reject" | "reset"; quantity?: number; orderDate?: string; note?: string };

function Recommendation({ row, today, settings, open, scroll, busy, onToggle, onDecide }: {
  row: RecommendationRow; today: string; settings: Settings; open: boolean; scroll: boolean; busy: boolean; onToggle: () => void; onDecide: (body: Body, done: string) => Promise<boolean>;
}) {
  const [quantity, setQuantity] = useState(String(row.quantity));
  const [date, setDate] = useState(row.orderDate);
  const [note, setNote] = useState(row.note);
  const root = useRef<HTMLLIElement>(null);
  const { open: openProduct } = useProductDrawer();
  const detail = useResource(open ? `/products/${row.sku}` : null, productDetail);
  useEffect(() => setQuantity(String(row.quantity)), [row.quantity]);
  useEffect(() => {
    if (scroll) root.current?.scrollIntoView({ block: "center" });
  }, [scroll]);
  const policy = { serviceLevel: settings.serviceLevel, coverDays: settings.coverDays, demandFactor: 1, leadTimeExtra: 0 };
  const valid = /^\d+$/.test(quantity) && Number(quantity) >= 1 && Number(quantity) <= 100_000;
  const locked = row.state === "draft_created";
  const approve = () => void onDecide({ action: "approve", quantity: Number(quantity), orderDate: date, note }, `Approved ${count(Number(quantity))} of ${row.name}`);
  return (
    <li ref={root} className={scroll ? "bg-raised/60" : ""}>
      <div className="grid items-center gap-x-4 gap-y-3 px-4 py-3.5 sm:px-5 md:grid-cols-[minmax(0,1fr)_7rem_auto]">
        <button type="button" onClick={onToggle} aria-expanded={open} className="flex min-w-0 items-start gap-3 text-left">
          <ChevronDown size={18} aria-hidden="true" className={`mt-0.5 shrink-0 text-soft transition-transform ${open ? "" : "-rotate-90"}`} />
          <span className="min-w-0">
            <span className="block font-medium">{row.name}</span>
            <span className="block text-sm text-soft">{count(row.onHand)} in stock{row.incoming > 0 && `, ${count(row.incoming)} on order`}, {chance(row.stockoutProbability)} risk of running out. {row.supplier}</span>
          </span>
        </button>
        <StatusTag status={row.status} />
        <div className="flex flex-wrap items-center gap-2 md:justify-end">
          <input aria-label={`Quantity of ${row.name}`} inputMode="numeric" value={quantity} disabled={locked} aria-invalid={!valid || undefined} onChange={(e) => setQuantity(e.target.value.trim())} className="field num w-22 text-right disabled:opacity-60" />
          {row.state === "pending" ? (
            <>
              <Button size="md" look="primary" busy={busy} disabled={!valid} onClick={approve}><Check size={16} aria-hidden="true" /> Approve</Button>
              <IconButton label={`Reject ${row.name}`} icon={X} disabled={busy} onClick={() => void onDecide({ action: "reject", note }, `Rejected ${row.name}`)} />
            </>
          ) : (
            <>
              <span className="w-24 text-sm font-medium" style={{ color: row.state === "rejected" ? "var(--soft)" : undefined }}>{STATE[row.state]}</span>
              {row.state === "approved" && valid && Number(quantity) !== row.quantity && <Button size="sm" busy={busy} onClick={approve}>Update</Button>}
              {!locked && <IconButton label={`Reopen ${row.name}`} icon={RotateCcw} disabled={busy} onClick={() => void onDecide({ action: "reset" }, `Reopened ${row.name}`)} />}
            </>
          )}
        </div>
      </div>
      {open && (
        <div className="appear grid gap-x-10 gap-y-5 border-t border-line bg-bg/40 px-4 py-5 sm:px-12 lg:grid-cols-2">
          <div className="grid content-start gap-4">
            <p>{row.rationale}</p>
            <div className="grid gap-4 sm:grid-cols-[10.5rem_1fr]">
              <Field label="Order date">{(props) => <input {...props} type="date" min={today} value={date} disabled={locked} onChange={(e) => setDate(e.target.value)} className="field disabled:opacity-60" />}</Field>
              <Field label="Note">{(props) => <input {...props} value={note} maxLength={500} disabled={locked} placeholder="Shown on the draft" onChange={(e) => setNote(e.target.value)} className="field disabled:opacity-60" />}</Field>
            </div>
            <div className="flex flex-wrap gap-2">
              {row.state === "approved" && (date !== row.orderDate || note !== row.note) && <Button size="sm" look="primary" busy={busy} onClick={approve}>Save changes</Button>}
              <Button size="sm" onClick={() => openProduct(row.sku)}>Open product details</Button>
            </div>
          </div>
          <Loaded resource={detail} skeleton={<Skeleton className="h-64" />}>{(data) => <Calculation decision={decide(data.inputs, policy)} inputs={data.inputs} policy={policy} />}</Loaded>
        </div>
      )}
    </li>
  );
}

function Orders({ resource, today }: { resource: ReturnType<typeof useResource<typeof draftOrderList>>; today: string }) {
  const [busy, setBusy] = useState<string | null>(null);
  const settle = async (id: string, decision: OrderDecision) => {
    setBusy(id);
    try {
      await request("POST", `/purchase-orders/${id}/decision`, draftOrder, decision);
      invalidate();
      toast(decision.action === "approve" ? `${id} approved. It now counts as incoming stock.` : `${id} rejected`);
    } catch (error) {
      toast((error as Error).message, true);
      if (error instanceof ApiError && error.code === "already_decided") invalidate();
    }
    setBusy(null);
  };
  return (
    <Loaded resource={resource} skeleton={<Skeleton className="h-72" />}>
      {({ items }) => items.length === 0
        ? <Panel><Empty title="No purchase orders yet">Approve a recommendation and create a draft, or ask the assistant to prepare one.</Empty></Panel>
        : <div className="grid gap-4">{[...items].sort((a, b) => Number(b.status === "draft") - Number(a.status === "draft")).map((o) => <OrderCard key={`${o.id}${o.status}`} order={o} today={today} busy={busy === o.id} onDecide={(d) => void settle(o.id, d)} />)}</div>}
    </Loaded>
  );
}

const PRESETS: [string, Partial<Scenario>][] = [
  ["Demand up 25%", { demandFactor: 1.25 }], ["Demand down 25%", { demandFactor: 0.75 }], ["Lead times 7 days longer", { leadTimeExtra: 7 }],
  ["Deliveries 7 days late", { inboundDelay: 7 }], ["Service level 99%", { serviceLevel: 0.99 }],
];

function WhatIf() {
  const settings = useResource("/settings", settingsSchema);
  const base = { demandFactor: 1, leadTimeExtra: 0, inboundDelay: 0, serviceLevel: settings.data?.serviceLevel ?? DEFAULT_SETTINGS.serviceLevel };
  const [change, setChange] = useState<Partial<Scenario>>({ demandFactor: 1.25 });
  const scenario = useMemo(() => ({ ...base, ...change }), [settings.data, change]);
  const settled = useDebounced(scenario);
  const [result, setResult] = useState<Simulation>();
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    request("POST", "/simulate", simulationSchema, settled).then((r) => current && (setResult(r), setError(undefined)), (e: Error) => current && setError(e));
    return () => void (current = false);
  }, [settled, attempt]);
  const { open } = useProductDrawer();
  const pending = settled !== scenario;
  const figures: [string, keyof Simulation["baseline"]][] = [["Products to order", "toReorder"], ["Critical products", "critical"], ["Units to order", "units"], ["Units of safety stock", "safetyStock"]];
  return (
    <div className="grid gap-5 lg:grid-cols-[19rem_1fr]">
      <Panel title={<span className="flex items-center gap-2"><SlidersHorizontal size={17} aria-hidden="true" /> Scenario</span>} note="Every order is recalculated. Nothing is saved.">
        <div className="grid gap-4">
          <Slider label="Demand" min={0.5} max={2} step={0.05} value={scenario.demandFactor} format={(v) => `${v >= 1 ? "+" : "−"}${count(Math.abs(v - 1) * 100)}%`} onChange={(demandFactor) => setChange({ ...change, demandFactor })} />
          <Slider label="Longer lead times" min={0} max={30} value={scenario.leadTimeExtra} format={(v) => `+${v} days`} onChange={(leadTimeExtra) => setChange({ ...change, leadTimeExtra })} />
          <Slider label="Open deliveries late by" min={0} max={30} value={scenario.inboundDelay} format={(v) => `${v} days`} onChange={(inboundDelay) => setChange({ ...change, inboundDelay })} />
          <Slider label="Service level" min={0.8} max={0.995} step={0.005} value={scenario.serviceLevel} format={(v) => percent(v, 1)} onChange={(serviceLevel) => setChange({ ...change, serviceLevel })} />
          <div className="flex flex-wrap gap-1.5 border-t border-line pt-4">
            {PRESETS.map(([name, preset]) => <Button key={name} size="sm" onClick={() => setChange(preset)}>{name}</Button>)}
            <Button size="sm" look="ghost" onClick={() => setChange({})}>Reset</Button>
          </div>
        </div>
      </Panel>
      <Loaded resource={{ data: result, error, retry: () => setAttempt(attempt + 1) }} skeleton={<Skeleton className="h-96" />}>
        {(data) => (
          <div aria-busy={pending} className={`grid content-start gap-5 motion-safe:transition-opacity ${pending ? "opacity-60" : ""}`}>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-5 rounded-xl border border-line bg-surface p-5 xl:grid-cols-4" aria-live="polite">
              {figures.map(([label, key]) => (
                <div key={key}><dt className="text-sm text-soft">{label}</dt><dd className="font-display text-2xl font-semibold">{count(data.scenario[key])}</dd><dd className="text-sm text-soft">{count(data.baseline[key])} today</dd></div>
              ))}
            </dl>
            <Panel title="Largest changes" note={data.items.length > 15 ? `15 of ${data.items.length} products with an order or a changed status` : undefined}>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead><tr className="border-b border-line text-left text-soft"><th scope="col" className="py-2 pr-3 font-medium">Product</th><th scope="col" className="px-3 font-medium">Status</th><th scope="col" className="px-3 text-right font-medium">Order today</th><th scope="col" className="pl-3 text-right font-medium">In this scenario</th></tr></thead>
                  <tbody>
                    {data.items.slice(0, 15).map((i) => (
                      <tr key={i.sku} className="border-b border-line last:border-0">
                        <td className="max-w-64 truncate py-2 pr-3"><button type="button" className="truncate text-left hover:underline" onClick={() => open(i.sku)}>{i.name}</button></td>
                        <td className="px-3 whitespace-nowrap">{i.before.status === i.after.status ? <StatusTag status={i.after.status} /> : <span className="flex items-center gap-2"><span className="text-soft">{STATUS[i.before.status].label} to</span><StatusTag status={i.after.status} /></span>}</td>
                        <td className="num px-3 text-right">{count(i.before.orderQuantity)}</td><td className="num pl-3 text-right font-medium">{count(i.after.orderQuantity)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Panel>
          </div>
        )}
      </Loaded>
    </div>
  );
}

function History() {
  const resource = useResource("/history", historyList);
  return (
    <Loaded resource={resource}>
      {({ items }) => (
        <Panel>
          {items.length === 0 ? <Empty title="No decisions yet">Everything you approve, edit or reject is recorded here.</Empty> : (
            <ul className="divide-y divide-line">
              {items.map((h) => (
                <li key={h.id} className="grid gap-x-5 py-2.5 sm:grid-cols-[1fr_auto]">
                  <span><strong className="font-medium">{h.actor} {h.action} {h.subjectType === "purchase_order" ? `order ${h.subjectId}` : h.subjectId}</strong> <span className="text-soft">{h.detail}</span></span>
                  <time dateTime={h.createdAt} className="text-sm text-soft">{moment(h.createdAt)}</time>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </Loaded>
  );
}
