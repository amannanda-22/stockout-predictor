import { useEffect, useState } from "react";
import { filterProducts, sortProducts } from "../../shared/products.ts";
import { DEFAULT_SETTINGS, productList, segmentsSchema, settingsSchema, type Segments, type Settings } from "../../shared/schemas.ts";
import { ALL_PRODUCTS } from "../app-shell.tsx";
import { Matrix, SEGMENT_ADVICE, type SegmentKey } from "../components/matrix.tsx";
import { Button, Loaded, PageHeader, Panel, Skeleton, Slider, StatusTag, toast } from "../components/ui.tsx";
import { invalidate, request, useResource } from "../lib/api.ts";
import { count, decimal, money, percent, plural } from "../lib/format.ts";
import { useProductDrawer, useTitle } from "../lib/hooks.ts";

export default function SegmentsPage() {
  useTitle("ABC/XYZ Analysis");
  const segments = useResource("/segments", segmentsSchema);
  return (
    <>
      <PageHeader title="ABC/XYZ Analysis">ABC ranks products by sales value over the last year. XYZ ranks them by how steady their weekly demand is. Select a cell to list its products.</PageHeader>
      <Loaded resource={segments} skeleton={<Skeleton className="h-[34rem]" />}>{(data) => <Content data={data} />}</Loaded>
    </>
  );
}

function Content({ data }: { data: Segments }) {
  const [segment, setSegment] = useState<SegmentKey>("AZ");
  const products = useResource(ALL_PRODUCTS, productList);
  const { open } = useProductDrawer();
  const cell = data.cells.find((c) => `${c.abc}${c.xyz}` === segment)!;
  return (
    <div className="grid gap-5 xl:grid-cols-[1.25fr_1fr]">
      <Panel><Matrix cells={data.cells} selected={segment} onSelect={setSegment} /></Panel>
      <Thresholds />
      <Panel title={`Class ${segment}: ${plural(cell.products, "product")}`} note={SEGMENT_ADVICE[segment]} className="xl:col-span-2">
        <Loaded resource={products}>
          {({ items }) => {
            const rows = sortProducts(filterProducts(items, { segment }), "salesValue", "desc");
            if (!rows.length) return <p className="text-soft">No product falls in this class with the current boundaries.</p>;
            return (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[36rem] text-sm">
                  <thead><tr className="border-b border-line text-left text-soft"><th scope="col" className="py-2 pr-3 font-medium">Product</th><th scope="col" className="px-3 font-medium">Status</th><th scope="col" className="px-3 text-right font-medium">Sales, last year</th><th scope="col" className="px-3 text-right font-medium">Weekly variation</th><th scope="col" className="px-3 text-right font-medium">In stock</th><th scope="col" className="pl-3 text-right font-medium">To order</th></tr></thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.sku} className="cursor-pointer border-b border-line last:border-0 hover:bg-raised" onClick={() => open(r.sku)}>
                        <td className="py-2 pr-3"><button type="button" className="text-left font-medium hover:underline">{r.name}</button></td><td className="px-3"><StatusTag status={r.status} /></td>
                        <td className="num px-3 text-right">{money(r.salesValue)}</td><td className="num px-3 text-right">{r.cv === null ? "–" : percent(r.cv)}</td><td className="num px-3 text-right">{count(r.onHand)}</td><td className="num pl-3 text-right">{r.orderQuantity ? count(r.orderQuantity) : "–"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          }}
        </Loaded>
      </Panel>
    </div>
  );
}

function Thresholds() {
  const saved = useResource("/settings", settingsSchema).data ?? DEFAULT_SETTINGS;
  const [draft, setDraft] = useState<Settings>(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(saved), [saved]);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  const save = async (next: Settings) => {
    setBusy(true);
    try {
      await request("PUT", "/settings", settingsSchema, next);
      invalidate();
      toast("Boundaries saved");
    } catch (error) {
      toast((error as Error).message, true);
    }
    setBusy(false);
  };
  return (
    <Panel title="Class boundaries" note="Move them to suit your range. They are saved for this browser only.">
      <div className="grid gap-3">
        <Slider label="A covers the first" min={0.5} max={0.9} step={0.01} value={draft.abcFirst} format={(v) => `${percent(v)} of sales`} onChange={(v) => setDraft({ ...draft, abcFirst: v, abcSecond: Math.max(draft.abcSecond, Number((v + 0.03).toFixed(2))) })} />
        <Slider label="B continues up to" min={0.6} max={0.99} step={0.01} value={draft.abcSecond} format={(v) => `${percent(v)} of sales`} onChange={(v) => setDraft({ ...draft, abcSecond: v, abcFirst: Math.min(draft.abcFirst, Number((v - 0.03).toFixed(2))) })} />
        <Slider label="X varies less than" min={0.2} max={0.9} step={0.05} value={draft.xyzFirst} format={(v) => percent(v)} onChange={(v) => setDraft({ ...draft, xyzFirst: v, xyzSecond: Math.max(draft.xyzSecond, Number((v + 0.1).toFixed(2))) })} />
        <Slider label="Y varies less than" min={0.5} max={2} step={0.05} value={draft.xyzSecond} format={(v) => percent(v)} onChange={(v) => setDraft({ ...draft, xyzSecond: v, xyzFirst: Math.min(draft.xyzFirst, Number((v - 0.1).toFixed(2))) })} />
        <p className="text-[0.8125rem] text-soft">Variation is the standard deviation of weekly demand over 26 weeks, divided by its average ({decimal(1)} means as large as the average).</p>
        <div className="flex gap-2">
          <Button look="primary" busy={busy} disabled={!changed} onClick={() => void save(draft)}>Save boundaries</Button>
          <Button look="ghost" disabled={busy} onClick={() => void save({ ...draft, abcFirst: DEFAULT_SETTINGS.abcFirst, abcSecond: DEFAULT_SETTINGS.abcSecond, xyzFirst: DEFAULT_SETTINGS.xyzFirst, xyzSecond: DEFAULT_SETTINGS.xyzSecond })}>Use defaults</Button>
        </div>
      </div>
    </Panel>
  );
}
