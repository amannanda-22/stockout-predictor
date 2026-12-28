/** The conversation with the LangGraph assistant. Every step shown is an event the server sent while it ran. */
import { ArrowUp, Check, LoaderCircle, TriangleAlert } from "lucide-react";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { AssistantEvent, DraftOrder } from "../../shared/schemas.ts";
import { invalidate, streamAssistant } from "../lib/api.ts";
import { useProductDrawer } from "../lib/hooks.ts";
import { OrderCard, type OrderDecision } from "./order-card.tsx";
import { Button } from "./ui.tsx";

const TOOLS: Record<string, string> = {
  get_inventory_status: "Checking stock levels",
  get_demand_forecast: "Reading the demand forecast",
  get_stockout_risk: "Measuring stock-out risk",
  calculate_reorder_quantity: "Calculating order quantities",
  get_abc_xyz_classification: "Looking up ABC/XYZ classes",
  get_supplier_lead_time: "Measuring supplier lead times",
  generate_purchase_order_draft: "Preparing a purchase order draft",
};

interface Step { id: string; name: string; input: unknown; done?: { ok: boolean; milliseconds: number; summary: string } }
type Item =
  | { kind: "question"; text: string }
  | { kind: "reply"; mode: "claude" | "rules"; notice: string | null; steps: Step[]; text: string; skus: string[]; orders: DraftOrder[]; decided: boolean; error?: string; running: boolean };
type Reply = Extract<Item, { kind: "reply" }>;

const blank = (): Reply => ({ kind: "reply", mode: "rules", notice: null, steps: [], text: "", skus: [], orders: [], decided: false, running: true });

function apply(reply: Reply, event: AssistantEvent): Reply {
  switch (event.type) {
    case "start": return { ...reply, mode: event.mode, notice: event.notice };
    case "tool_start": return { ...reply, steps: [...reply.steps, { id: event.id, name: event.name, input: event.input }] };
    case "tool_end": return { ...reply, steps: reply.steps.map((s) => (s.id === event.id ? { ...s, done: event } : s)) };
    case "answer": return { ...reply, mode: event.mode, text: event.text, skus: event.skus };
    case "approval": return { ...reply, orders: [...reply.orders, event.order] };
    case "error": return { ...reply, error: event.message };
    case "done": return { ...reply, running: false };
  }
}

/** Bold, lists and paragraphs: all that answers use. Text is never inserted as HTML. */
function Rich({ text }: { text: string }) {
  const inline = (line: string): ReactNode => line.split(/(\*\*[^*]+\*\*)/).map((part, i) => (part.startsWith("**") && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : <Fragment key={i}>{part}</Fragment>));
  return (
    <div className="grid gap-3">
      {text.split(/\n{2,}/).map((block, i) => {
        const lines = block.split("\n");
        return lines.every((l) => /^[-*] /.test(l))
          ? <ul key={i} className="grid list-disc gap-1 pl-5 marker:text-soft">{lines.map((l, j) => <li key={j}>{inline(l.slice(2))}</li>)}</ul>
          : <p key={i}>{lines.map((l, j) => <Fragment key={j}>{j > 0 && <br />}{inline(l)}</Fragment>)}</p>;
      })}
    </div>
  );
}

export function Conversation({ suggestions, first, today, compact = false }: { suggestions: string[]; first?: string | null; today: string; compact?: boolean }) {
  const [items, setItems] = useState<Item[]>([]);
  const [text, setText] = useState("");
  const thread = useRef(crypto.randomUUID());
  const turn = useRef<HTMLParagraphElement>(null);
  const asked = useRef(false);
  const { open } = useProductDrawer();
  const last = items.at(-1);
  const running = last?.kind === "reply" && last.running;
  const waiting = items.some((i) => i.kind === "reply" && i.orders.length > 0 && !i.decided);

  const update = (change: (reply: Reply) => Reply) => setItems((all) => [...all.slice(0, -1), change(all.at(-1) as Reply)]);
  const run = async (path: "/assistant" | "/assistant/resume", body: unknown) => {
    try {
      await streamAssistant(path, body, (event) => update((r) => apply(r, event)));
    } catch (error) {
      update((r) => ({ ...r, error: (error as Error).message }));
    }
    update((r) => ({ ...r, running: false }));
    if (path === "/assistant/resume") invalidate();
  };
  const ask = (question: string) => {
    if (!question.trim() || running || waiting) return;
    setText("");
    setItems((all) => [...all, { kind: "question", text: question.trim() }, blank()]);
    void run("/assistant", { question: question.trim(), threadId: thread.current });
  };
  const decide = (orders: DraftOrder[], decisions: Record<string, OrderDecision>) => {
    setItems((all) => [...all.map((i) => (i.kind === "reply" && i.orders === orders ? { ...i, decided: true } : i)), blank()]);
    void run("/assistant/resume", { threadId: thread.current, decisions: Object.entries(decisions).map(([id, d]) => ({ id, ...d })) });
  };
  useEffect(() => {
    if (!first || asked.current) return;
    asked.current = true;
    ask(first);
  }, [first]);
  useEffect(() => {
    // Keep the latest question at the top, so its answer reads from the start.
    if (!compact) turn.current?.scrollIntoView({ block: "start", behavior: "smooth" });
  }, [items.length, running, compact]);

  return (
    <div className="grid gap-6">
      <div className="grid gap-6" aria-live="polite" aria-busy={running}>
        {items.map((item, i) => item.kind === "question" ? (
          <p key={i} ref={turn} className="appear max-w-[85%] scroll-mt-24 justify-self-end rounded-xl rounded-br-sm bg-raised px-4 py-2.5">{item.text}</p>
        ) : (
          <div key={i} className="appear grid min-w-0 gap-3">
            {item.notice && <p className="text-sm text-soft">{item.notice}</p>}
            {item.steps.length > 0 && (
              <ol className="grid gap-1.5 border-l-2 border-line pl-4 text-sm">
                {item.steps.map((s) => (
                  <li key={s.id}>
                    <details>
                      <summary className="flex list-none flex-wrap items-center gap-x-2 text-soft hover:text-ink">
                        {!s.done ? <LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> : s.done.ok ? <Check size={15} className="text-healthy" aria-hidden="true" /> : <TriangleAlert size={15} className="text-critical" aria-hidden="true" />}
                        <span>{TOOLS[s.name] ?? s.name}</span>
                        {s.done && <span className="text-ink">{s.done.summary}</span>}
                      </summary>
                      <p className="num mt-1 mb-2 overflow-x-auto text-[0.8125rem] text-soft">{s.name}({JSON.stringify(s.input)}){s.done && `, ${s.done.milliseconds} ms`}</p>
                    </details>
                  </li>
                ))}
              </ol>
            )}
            {item.running && item.steps.every((s) => s.done) && !item.text && !item.error && <p className="flex items-center gap-2 text-sm text-soft"><LoaderCircle size={15} className="animate-spin" aria-hidden="true" /> Working on it</p>}
            {item.text && <Rich text={item.text} />}
            {item.skus.length > 0 && !compact && (
              <div className="flex flex-wrap gap-1.5">{item.skus.slice(0, 6).map((sku) => <Button key={sku} size="sm" className="num" onClick={() => open(sku)}>{sku}</Button>)}</div>
            )}
            {item.orders.length > 0 && <Approvals orders={item.orders} decided={item.decided} today={today} onDecide={(d) => decide(item.orders, d)} />}
            {item.error && <p role="alert" className="flex items-start gap-2 text-critical-text"><TriangleAlert size={17} className="mt-0.5 shrink-0" aria-hidden="true" /> {item.error}</p>}
            {item.text && <p className="text-[0.8125rem] text-soft">{item.mode === "claude" ? "Written by Claude from the tool results above. Check quantities before you approve." : "Rule-based answer, filled in from the tool results. No language model was used."}</p>}
          </div>
        ))}
      </div>

      {(items.length === 0 || !compact) && !running && !waiting && (
        <ul className="flex flex-wrap gap-2" aria-label="Suggested questions">
          {suggestions.map((s) => <li key={s}><button type="button" onClick={() => ask(s)} className="rounded-lg border border-line-strong px-3 py-1.5 text-left text-sm hover:border-soft hover:bg-raised">{s}</button></li>)}
        </ul>
      )}
      <form
        className={`flex items-end gap-2 rounded-xl border border-line-strong bg-raised p-2 focus-within:border-soft ${compact || waiting ? "" : "sticky bottom-4 z-10 shadow-xl"}`}
        onSubmit={(e) => {
          e.preventDefault();
          ask(text);
        }}
      >
        <textarea
          rows={1} value={text} maxLength={600} aria-label="Ask about your inventory" disabled={waiting} placeholder={waiting ? "Approve or reject the draft first" : "Ask about stock, demand, risk or orders"}
          onChange={(e) => setText(e.target.value)} className="field-sizing-content max-h-40 min-h-9 flex-1 resize-none bg-transparent px-2 py-1.5 outline-none placeholder:text-soft"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              ask(text);
            }
          }}
        />
        <Button look="primary" type="submit" aria-label="Send" className="size-9.5 px-0!" disabled={!text.trim() || running || waiting}><ArrowUp size={18} aria-hidden="true" /></Button>
      </form>
    </div>
  );
}

/** With several suppliers there are several drafts. The graph resumes once each has a decision. */
function Approvals({ orders, decided, today, onDecide }: { orders: DraftOrder[]; decided: boolean; today: string; onDecide: (decisions: Record<string, OrderDecision>) => void }) {
  const [made, setMade] = useState<Record<string, OrderDecision>>({});
  const left = orders.filter((o) => !made[o.id]);
  const choose = (id: string, decision: OrderDecision) => {
    const next = { ...made, [id]: decision };
    setMade(next);
    if (Object.keys(next).length === orders.length) onDecide(next);
  };
  return (
    <div className="grid gap-3">
      {!decided && <p className="font-medium">{orders.length > 1 ? `${left.length} of ${orders.length} drafts need your decision.` : "This draft needs your decision."} Edit anything, then approve or reject.</p>}
      {orders.map((o) => {
        const d = made[o.id];
        if (!d) return <OrderCard key={o.id} order={o} today={today} busy={decided} onDecide={(decision) => choose(o.id, decision)} />;
        return <p key={o.id} className="rounded-lg border border-line px-4 py-3 text-sm"><strong className="num">{o.id}</strong> {o.supplier}: you chose to {d.action}</p>;
      })}
    </div>
  );
}
