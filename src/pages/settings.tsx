import { useEffect, useState } from "react";
import { DEFAULT_SETTINGS, healthSchema, settingsSchema, type Settings } from "../../shared/schemas.ts";
import { Button, Loaded, Overlay, OverlayHeader, PageHeader, Panel, Segmented, Slider, toast } from "../components/ui.tsx";
import { forgetWorkspace, hasWorkspace, invalidate, request, useResource } from "../lib/api.ts";
import { fullDay, moment, percent } from "../lib/format.ts";
import { useTheme, useTitle, type Theme } from "../lib/hooks.ts";

export default function SettingsPage() {
  useTitle("Settings");
  const settings = useResource("/settings", settingsSchema);
  const health = useResource("/health", healthSchema);
  const [theme, setTheme] = useTheme();
  const [confirming, setConfirming] = useState(false);
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Settings">Planning rules, appearance and your saved work.</PageHeader>
      <div className="grid gap-5">
        <Loaded resource={settings}>{(data) => <Planning saved={data} />}</Loaded>
        <Panel title="Appearance" note="System follows your device."><Segmented<Theme> label="Theme" value={theme} onChange={setTheme} options={[["dark", "Dark"], ["light", "Light"], ["system", "System"]]} /></Panel>
        <Panel title="Your workspace" note="Approvals, drafts and settings belong to this browser. Other visitors do not see them, and they are deleted after 60 days without use.">
          <Button look="danger" disabled={!hasWorkspace()} onClick={() => setConfirming(true)}>Start again with a clean workspace</Button>
          {!hasWorkspace() && <p className="mt-2 text-sm text-soft">You have not saved anything yet.</p>}
        </Panel>
        <Panel title="System">
          <Loaded resource={health}>
            {(h) => (
              <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-[12rem_1fr]">
                {[
                  ["Shop date", fullDay(h.businessDate)], ["Last pipeline run", moment(h.lastRun)], ["Forecast model", h.model],
                  ["Forecast data", { published: "Published by the daily pipeline", "bundled snapshot": "Snapshot shipped with the site, because the published copy could not be reached", "local file": "Local database file" }[h.dataOrigin] ?? h.dataOrigin],
                  ["Saved decisions", h.workflowStore === "postgres" ? "Postgres" : "Local SQLite file"], ["Assistant", h.assistant === "claude" ? "Claude" : "Rule-based. No language model is connected"],
                ].map(([label, value]) => <div key={label} className="contents"><dt className="text-soft">{label}</dt><dd>{value}</dd></div>)}
              </dl>
            )}
          </Loaded>
        </Panel>
      </div>
      <Overlay open={confirming} onClose={() => setConfirming(false)} label="Start again">
        <OverlayHeader title="Start again?" onClose={() => setConfirming(false)} />
        <div className="grid gap-5 p-6">
          <p>Your approvals, purchase order drafts and settings will no longer be reachable from this browser. This cannot be undone.</p>
          <div className="flex justify-end gap-2">
            <Button onClick={() => setConfirming(false)}>Keep my work</Button>
            <Button look="danger" onClick={() => { forgetWorkspace(); setConfirming(false); toast("You have a clean workspace"); }}>Start again</Button>
          </div>
        </div>
      </Overlay>
    </div>
  );
}

function Planning({ saved }: { saved: Settings }) {
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  useEffect(() => setDraft(saved), [saved]);
  const changed = JSON.stringify(draft) !== JSON.stringify(saved);
  const save = async (next: Settings) => {
    setBusy(true);
    try {
      await request("PUT", "/settings", settingsSchema, next);
      invalidate();
      toast("Settings saved. Recommendations are recalculated.");
    } catch (error) {
      toast((error as Error).message, true);
    }
    setBusy(false);
  };
  return (
    <Panel title="Planning rules" note="Every reorder point and quantity follows these.">
      <div className="grid gap-5">
        <Slider label="Service level" min={0.8} max={0.995} step={0.005} value={draft.serviceLevel} format={(v) => percent(v, 1)} hint="The chance that stock lasts until a new order arrives. Higher means more safety stock." onChange={(serviceLevel) => setDraft({ ...draft, serviceLevel })} />
        <Slider label="Days each order should cover" min={7} max={84} step={7} value={draft.coverDays} format={(v) => `${v} days`} hint="Longer means fewer, larger orders." onChange={(coverDays) => setDraft({ ...draft, coverDays })} />
        <div className="flex gap-2">
          <Button look="primary" busy={busy} disabled={!changed} onClick={() => void save(draft)}>Save rules</Button>
          <Button look="ghost" disabled={busy} onClick={() => void save({ ...draft, serviceLevel: DEFAULT_SETTINGS.serviceLevel, coverDays: DEFAULT_SETTINGS.coverDays })}>Use defaults</Button>
        </div>
      </div>
    </Panel>
  );
}
