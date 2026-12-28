import { Check, ExternalLink, Play, X } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { insightsSchema, pipelineReport, reportList, reportResult, type PipelineReport } from "../../shared/schemas.ts";
import { DataTable } from "../components/charts.tsx";
import { Button, buttonClass, Figure, Loaded, PageHeader, Panel, Select, Skeleton, toast } from "../components/ui.tsx";
import { invalidate, request, useResource } from "../lib/api.ts";
import { count, decimal, fullDay, moment } from "../lib/format.ts";
import { useTitle } from "../lib/hooks.ts";

export default function DataPage() {
  useTitle("Data Management");
  const pipeline = useResource("/pipeline", pipelineReport);
  const insights = useResource("/insights", insightsSchema);
  return (
    <>
      <PageHeader title="Data Management" actions={<a href="/api/docs" className={buttonClass()}>API reference <ExternalLink size={15} aria-hidden="true" /></a>}>Where the numbers come from: the daily pipeline, its checks, the source data and the SQL behind the reports.</PageHeader>
      <div className="grid gap-5">
        <Loaded resource={pipeline} skeleton={<Skeleton className="h-96" />}>{(data) => <Pipeline data={data} />}</Loaded>
        <Reports />
        <Loaded resource={insights}>
          {({ quality: q }) => (
            <Panel title="Source data" note={`${q.source}. Licence: ${q.license}.`}>
              <dl className="grid grid-cols-2 gap-6 sm:grid-cols-4">
                <Figure label="Rows downloaded" value={count(q.raw_rows)} /><Figure label="Rows after cleaning" value={count(q.clean_rows)} />
                <Figure label="Trading days" value={count(q.trading_days)} note={`${fullDay(q.first_day)} to ${fullDay(q.last_day)}`} /><Figure label="Products used" value={count(q.selected_products)} note={`${count(q.selected_daily_rows)} product-days`} />
              </dl>
              <div className="mt-6 grid gap-6 lg:grid-cols-2">
                <div><h3 className="mb-2 text-base">What cleaning removed</h3><DataTable caption="Cleaning steps" columns={["Step", "Rows", "Why"]} rows={q.steps.map((s) => [s.step, s.rows_removed, s.reason])} /></div>
                <div className="grid content-start gap-3 text-sm">
                  <h3 className="text-base">Real and simulated</h3>
                  <p><strong>Real:</strong> every sale, price, product and date, from a UK online gift shop between December 2009 and December 2011.</p>
                  <p><strong>Simulated:</strong> stock on hand, suppliers, lead times and earlier purchase orders. The dataset has none of these, so they were generated once from the real sales with fixed random seeds, and every order follows the same rules the app uses.</p>
                  <p><strong>Replayed:</strong> the shop date starts at 11 September 2011 and moves one day with each scheduled run, so forecasts can be compared with what really sold next. It starts again after 9 December 2011.</p>
                  <p><strong>Missing:</strong> purchase cost. Values are shown at selling price and no profit or saving is claimed.</p>
                </div>
              </div>
            </Panel>
          )}
        </Loaded>
      </div>
    </>
  );
}

function Pipeline({ data }: { data: PipelineReport }) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const run = data.runs.find((r) => r.id === chosen) ?? data.runs[0]!;
  const start = async () => {
    setBusy(true);
    try {
      toast((await request("POST", "/pipeline/run", z.object({ message: z.string() }))).message);
      setChosen(null);
      invalidate();
    } catch (error) {
      toast((error as Error).message, true);
    }
    setBusy(false);
  };
  return (
    <Panel
      title="Daily pipeline"
      note={data.lastScheduled ? `Last scheduled run finished ${moment(data.lastScheduled)}. It runs on GitHub Actions every day.` : "No scheduled run has finished yet. The runs below were started by hand or while setting up the demo."}
      actions={data.control === "local"
        ? <Button busy={busy} onClick={() => void start()}><Play size={15} aria-hidden="true" /> {busy ? "Running" : "Run the next day"}</Button>
        : <a href={data.workflowUrl} className={buttonClass()}>Runs on GitHub <ExternalLink size={15} aria-hidden="true" /></a>}
    >
      <div className="grid gap-8 lg:grid-cols-[17rem_1fr]">
        <ul className="grid max-h-96 content-start gap-0.5 overflow-y-auto pr-1" aria-label="Runs">
          {data.runs.map((r) => (
            <li key={r.id}>
              <button type="button" aria-pressed={r.id === run.id} onClick={() => setChosen(r.id)} className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left text-sm ${r.id === run.id ? "bg-raised" : "hover:bg-raised"}`}>
                {r.status === "success" ? <Check size={16} className="shrink-0 text-healthy" aria-label="Succeeded" /> : <X size={16} className="shrink-0 text-critical" aria-label="Failed" />}
                <span><span className="block font-medium">Shop day {fullDay(r.businessDate)}</span><span className="text-soft">{{ schedule: "Scheduled", manual: "Started by hand", seed: "Setup" }[r.trigger] ?? r.trigger}, {moment(r.startedAt)}</span></span>
              </button>
            </li>
          ))}
        </ul>
        <div className="min-w-0">
          {run.message && <p role="alert" className="mb-4 text-critical-text">{run.message}</p>}
          <ol className="grid gap-2.5">
            {run.steps.map((s) => (
              <li key={s.name} className="grid items-baseline gap-x-4 text-sm sm:grid-cols-[11rem_1fr_5rem]">
                <span className="flex items-center gap-2 font-medium">{s.status === "success" ? <Check size={15} className="text-healthy" aria-hidden="true" /> : <X size={15} className="text-critical" aria-hidden="true" />}{s.name}</span>
                <span className="text-soft">{s.detail}</span>
                <span className="num text-right whitespace-nowrap text-soft">{decimal(s.seconds, 2)} s</span>
              </li>
            ))}
          </ol>
          <h3 className="mt-6 mb-2 text-base">Data checks</h3>
          <ul className="grid gap-1.5 text-sm sm:grid-cols-2">
            {run.checks.map((c) => (
              <li key={c.name} className="flex gap-2">{c.passed ? <Check size={15} className="mt-0.5 shrink-0 text-healthy" aria-label="Passed" /> : <X size={15} className="mt-0.5 shrink-0 text-critical" aria-label="Failed" />}<span><span className="font-medium">{c.name}</span> <span className="block text-soft">{c.detail}</span></span></li>
            ))}
          </ul>
        </div>
      </div>
    </Panel>
  );
}

function Reports() {
  const list = useResource("/reports", reportList);
  const [name, setName] = useState("inventory_turnover");
  const result = useResource(`/reports/${name}`, reportResult);
  return (
    <Panel title="SQL reports" note="Each report is one query against the live database, shown as it runs." actions={<Select aria-label="Report" value={name} onChange={(e) => setName(e.target.value)} options={(list.data?.reports ?? [{ name, title: "Loading" }]).map((r) => [r.name, r.title])} />}>
      <Loaded resource={result} skeleton={<Skeleton className="h-80" />}>
        {(data) => (
          <div className="grid gap-5">
            <div className="min-w-0"><DataTable caption={data.title} columns={data.columns.map((c) => c.replaceAll("_", " "))} rows={data.rows.map((r) => data.columns.map((c) => { const v = r[c] ?? ""; return typeof v === "number" ? Number(v.toFixed(3)) : v; }))} /><p className="mt-2 text-sm text-soft">{count(data.rows.length)} rows in {decimal(data.milliseconds)} ms</p></div>
            <pre tabIndex={0} aria-label={`SQL for ${data.title}`} className="max-h-80 overflow-auto rounded-lg border border-line bg-bg p-4 font-mono text-[0.78rem] leading-relaxed">{data.sql}</pre>
          </div>
        )}
      </Loaded>
    </Panel>
  );
}
