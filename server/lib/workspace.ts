/** Settings, approvals and purchase-order drafts belonging to one visitor. */
import { randomUUID } from "node:crypto";
import {
  DEFAULT_SETTINGS, settingsSchema, type DraftOrder, type RecommendationRow, type Settings,
} from "../../shared/schemas.ts";
import { catalogue, explain, toRow, type Catalogue, type OpenOrder } from "./catalogue.ts";
import { addDays, longDay } from "../../shared/dates.ts";
import { HttpError } from "./errors.ts";
import { workflow, type Value } from "./workflow-store.ts";

const now = () => new Date().toISOString();

export interface Workspace {
  /** Null for a visitor who has not saved anything yet: no database is touched. */
  id: string | null;
  settings: Settings;
  openOrders: OpenOrder[];
}

export async function loadWorkspace(id: string | null, data: Catalogue): Promise<Workspace> {
  if (!id) return { id: null, settings: DEFAULT_SETTINGS, openOrders: [] };
  const db = await workflow();
  const [settings, orders] = await Promise.all([
    db.query<{ settings: string }>("SELECT settings FROM workspaces WHERE id = ?", [id]),
    db.query<OpenOrder>(
      `SELECT o.id, i.sku, i.quantity, o.expected_date AS expected FROM draft_orders o JOIN draft_order_items i ON i.draft_order_id = o.id
       WHERE o.workspace_id = ? AND o.status = 'approved' AND o.expected_date > ? AND o.order_date <= ?`,
      [id, data.businessDate, addDays(data.businessDate, 60)],
    ),
  ]);
  const parsed = settingsSchema.safeParse(JSON.parse(settings[0]?.settings ?? "{}"));
  return {
    id,
    settings: parsed.success ? parsed.data : DEFAULT_SETTINGS,
    openOrders: orders.map((o) => ({ ...o, quantity: Number(o.quantity), source: "workspace" as const })),
  };
}

let cleaned = false;

/** Creates the workspace on first use. Once per process it also clears demo data nobody has touched for 60 days. */
async function ensure(id: string): Promise<void> {
  const db = await workflow();
  await db.query(
    "INSERT INTO workspaces (id, settings, created_at, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at",
    [id, JSON.stringify(DEFAULT_SETTINGS), now(), now()],
  );
  if (cleaned) return;
  cleaned = true;
  const cutoff = new Date(Date.now() - 60 * 86_400_000).toISOString();
  await db.query("DELETE FROM workspaces WHERE updated_at < ?", [cutoff]);
  await db.query("DELETE FROM agent_writes WHERE thread_id IN (SELECT thread_id FROM agent_checkpoints WHERE created_at < ?)", [cutoff]);
  await db.query("DELETE FROM agent_checkpoints WHERE created_at < ?", [cutoff]);
}

export async function saveSettings(id: string, settings: Settings): Promise<void> {
  await ensure(id);
  const db = await workflow();
  await db.query("UPDATE workspaces SET settings = ?, updated_at = ? WHERE id = ?", [JSON.stringify(settings), now(), id]);
}

async function record(workspace: string, type: "recommendation" | "purchase_order", subject: string, action: string, detail: string, actor = "You") {
  const db = await workflow();
  await db.query(
    "INSERT INTO approval_history (id, workspace_id, subject_type, subject_id, action, detail, actor, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [randomUUID(), workspace, type, subject, action, detail, actor, now()],
  );
}

export async function history(workspace: string | null) {
  if (!workspace) return [];
  const db = await workflow();
  return db.query<{ id: string; subjectType: string; subjectId: string; action: string; detail: string; actor: string; createdAt: string }>(
    `SELECT id, subject_type AS "subjectType", subject_id AS "subjectId", action, detail, actor, created_at AS "createdAt"
     FROM approval_history WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`,
    [workspace],
  );
}

interface DecisionRow {
  sku: string;
  business_date: string;
  status: "approved" | "rejected" | "draft_created";
  quantity: number;
  order_date: string;
  note: string;
  draft_order_id: string | null;
}

/** Products whose stock calls for an order, joined with what the visitor decided about them. */
export async function recommendations(data: Catalogue, workspace: Workspace): Promise<RecommendationRow[]> {
  const db = workspace.id ? await workflow() : null;
  const decided = new Map(
    (db
      ? await db.query<DecisionRow>(
          `SELECT d.sku, d.business_date, d.status, d.quantity, d.order_date, d.note, d.draft_order_id
           FROM recommendation_decisions d LEFT JOIN draft_orders o ON o.id = d.draft_order_id
           WHERE d.workspace_id = ? AND (d.business_date = ? OR o.status = 'draft')`,
          [workspace.id!, data.businessDate],
        )
      : []
    ).map((d) => [d.sku, d]),
  );
  const rows: RecommendationRow[] = [];
  for (const item of data.items.values()) {
    const decision = decided.get(item.sku);
    const row = toRow(data, item, workspace.settings, workspace.openOrders);
    if (row.orderQuantity === 0 && !decision) continue;
    // Once an approved draft counts as incoming stock the live quantity drops to
    // zero, so a decided row is explained by the numbers it was decided on.
    const basis = decision && row.orderQuantity === 0 ? toRow(data, item, workspace.settings) : row;
    rows.push({
      ...basis,
      state: decision?.status ?? "pending",
      quantity: Number(decision?.quantity ?? row.orderQuantity),
      orderDate: decision?.order_date ?? data.businessDate,
      note: decision?.note ?? "",
      draftOrderId: decision?.draft_order_id ?? null,
      rationale: explain(basis, workspace.settings),
    });
  }
  return rows.sort((a, b) => b.stockoutProbability - a.stockoutProbability || b.exposure - a.exposure);
}

export async function decideRecommendation(
  workspaceId: string, sku: string, input: { action: "approve" | "reject" | "reset"; quantity?: number; orderDate?: string; note?: string },
): Promise<RecommendationRow> {
  const data = await catalogue();
  const item = data.items.get(sku);
  if (!item) throw new HttpError(404, "not_found", `No product has the code ${sku}`);
  await ensure(workspaceId);
  const workspace = await loadWorkspace(workspaceId, data);
  const before = (await recommendations(data, workspace)).find((r) => r.sku === sku);
  if (!before) throw new HttpError(409, "nothing_to_decide", `${item.name} does not need an order right now`);
  if (before.state === "draft_created") throw new HttpError(409, "already_drafted", `${item.name} is already on ${before.draftOrderId}`);

  const db = await workflow();
  if (input.action === "reset") {
    await db.query("DELETE FROM recommendation_decisions WHERE workspace_id = ? AND sku = ?", [workspaceId, sku]);
    await record(workspaceId, "recommendation", sku, "reopened", item.name);
  } else {
    const orderDate = input.orderDate ?? before.orderDate;
    if (orderDate < data.businessDate) throw new HttpError(422, "invalid", `The order date cannot be before ${longDay(data.businessDate)}`);
    const quantity = input.quantity ?? before.quantity;
    const status = input.action === "approve" ? "approved" : "rejected";
    await db.query(
      `INSERT INTO recommendation_decisions (workspace_id, sku, business_date, status, quantity, recommended_quantity, order_date, note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (workspace_id, sku) DO UPDATE SET business_date = excluded.business_date, status = excluded.status,
         quantity = excluded.quantity, recommended_quantity = excluded.recommended_quantity, order_date = excluded.order_date,
         note = excluded.note, draft_order_id = NULL, updated_at = excluded.updated_at`,
      [workspaceId, sku, data.businessDate, status, quantity, before.orderQuantity, orderDate, input.note ?? before.note, now()],
    );
    const edited = quantity !== before.orderQuantity ? ` (recommended ${before.orderQuantity})` : "";
    await record(workspaceId, "recommendation", sku, status, status === "approved" ? `${item.name}: ${quantity} units${edited}` : item.name);
  }
  const fresh = await recommendations(data, await loadWorkspace(workspaceId, data));
  return fresh.find((r) => r.sku === sku)!;
}

export interface DraftLine {
  sku: string;
  quantity: number;
  orderDate?: string;
  note?: string;
}

/** One draft per supplier. Refuses products that already sit on an undecided draft. */
export async function createDrafts(workspaceId: string, lines: DraftLine[], source: DraftOrder["source"]): Promise<DraftOrder[]> {
  if (!lines.length) throw new HttpError(422, "empty", "Approve at least one recommendation first");
  const data = await catalogue();
  await ensure(workspaceId);
  const workspace = await loadWorkspace(workspaceId, data);
  const db = await workflow();
  const waiting = await db.query<{ sku: string; id: string }>(
    `SELECT i.sku, o.id FROM draft_orders o JOIN draft_order_items i ON i.draft_order_id = o.id WHERE o.workspace_id = ? AND o.status = 'draft'`,
    [workspaceId],
  );
  const groups = new Map<string, (DraftLine & { recommended: number; rationale: string })[]>();
  for (const line of lines) {
    const item = data.items.get(line.sku);
    if (!item) throw new HttpError(404, "not_found", `No product has the code ${line.sku}`);
    const clash = waiting.find((w) => w.sku === line.sku);
    if (clash) throw new HttpError(409, "already_drafted", `${item.name} is already on ${clash.id}, which is waiting for a decision`);
    const row = toRow(data, item, workspace.settings, workspace.openOrders);
    const group = groups.get(item.supplierId) ?? [];
    group.push({ ...line, recommended: row.orderQuantity, rationale: explain(row, workspace.settings) });
    groups.set(item.supplierId, group);
  }

  const created: string[] = [];
  for (const [supplierId, group] of groups) {
    const first = data.items.get(group[0]!.sku)!;
    const id = `DR-${randomUUID().slice(0, 8).toUpperCase()}`;
    const orderDate = group.map((l) => l.orderDate ?? data.businessDate).sort()[0]!;
    const note = group.filter((l) => l.note).map((l) => `${data.items.get(l.sku)!.name}: ${l.note}`).join("\n");
    await db.query(
      `INSERT INTO draft_orders (id, workspace_id, supplier_id, supplier_name, status, source, order_date, expected_date, note, created_at)
       VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?)`,
      [id, workspaceId, supplierId, first.supplier, source, orderDate, addDays(orderDate, Math.ceil(first.leadTimeMean)), note, now()],
    );
    const values: Value[] = [];
    for (const l of group) values.push(id, l.sku, data.items.get(l.sku)!.name, l.quantity, l.recommended, data.items.get(l.sku)!.unitPrice, l.rationale);
    await db.query(
      `INSERT INTO draft_order_items (draft_order_id, sku, name, quantity, recommended_quantity, unit_price, rationale)
       VALUES ${group.map(() => "(?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
      values,
    );
    for (const l of group)
      await db.query(
        `INSERT INTO recommendation_decisions (workspace_id, sku, business_date, status, quantity, recommended_quantity, order_date, note, draft_order_id, updated_at)
         VALUES (?, ?, ?, 'draft_created', ?, ?, ?, ?, ?, ?)
         ON CONFLICT (workspace_id, sku) DO UPDATE SET business_date = excluded.business_date, status = excluded.status,
           quantity = excluded.quantity, order_date = excluded.order_date, draft_order_id = excluded.draft_order_id, updated_at = excluded.updated_at`,
        [workspaceId, l.sku, data.businessDate, l.quantity, l.recommended, l.orderDate ?? data.businessDate, l.note ?? "", id, now()],
      );
    await record(workspaceId, "purchase_order", id, "drafted", `${first.supplier}, ${group.length} product${group.length === 1 ? "" : "s"}`,
      source === "assistant" ? "Assistant" : "You");
    created.push(id);
  }
  return (await draftOrders(workspaceId)).filter((o) => created.includes(o.id));
}

export async function draftOrders(workspaceId: string | null): Promise<DraftOrder[]> {
  if (!workspaceId) return [];
  const db = await workflow();
  const [orders, items] = await Promise.all([
    db.query<Omit<DraftOrder, "items">>(
      `SELECT id, supplier_id AS "supplierId", supplier_name AS supplier, status, source, order_date AS "orderDate",
         expected_date AS "expectedDate", note, created_at AS "createdAt", decided_at AS "decidedAt"
       FROM draft_orders WHERE workspace_id = ? ORDER BY created_at DESC LIMIT 100`,
      [workspaceId],
    ),
    db.query<DraftOrder["items"][number] & { order: string }>(
      `SELECT i.draft_order_id AS "order", i.sku, i.name, i.quantity, i.recommended_quantity AS "recommendedQuantity",
         i.unit_price AS "unitPrice", i.rationale
       FROM draft_order_items i JOIN draft_orders o ON o.id = i.draft_order_id WHERE o.workspace_id = ? ORDER BY i.name`,
      [workspaceId],
    ),
  ]);
  return orders.map((o) => ({ ...o, items: items.filter((i) => i.order === o.id).map(({ order: _order, ...i }) => i) }));
}

/** The only way an order becomes final: an explicit human decision, recorded in the history. */
export async function decideOrder(
  workspaceId: string, id: string,
  input: { action: "approve" | "reject"; items?: { sku: string; quantity: number }[]; orderDate?: string; note?: string },
): Promise<DraftOrder> {
  const order = (await draftOrders(workspaceId)).find((o) => o.id === id);
  if (!order) throw new HttpError(404, "not_found", `There is no draft called ${id}`);
  if (order.status !== "draft") throw new HttpError(409, "already_decided", `${id} was already ${order.status}`);
  const data = await catalogue();
  const db = await workflow();
  const changes: string[] = [];
  const orderDate = input.orderDate ?? order.orderDate;
  if (input.action === "approve") {
    if (orderDate < data.businessDate) throw new HttpError(422, "invalid", `The order date cannot be before ${longDay(data.businessDate)}`);
    const wanted = new Map(input.items?.map((i) => [i.sku, i.quantity]));
    if (order.items.every((i) => (wanted.get(i.sku) ?? i.quantity) === 0)) throw new HttpError(422, "empty", "Keep at least one product, or reject the draft");
    for (const line of order.items) {
      const quantity = wanted.get(line.sku);
      if (quantity === undefined || quantity === line.quantity) continue;
      if (quantity === 0) await db.query("DELETE FROM draft_order_items WHERE draft_order_id = ? AND sku = ?", [id, line.sku]);
      else await db.query("UPDATE draft_order_items SET quantity = ? WHERE draft_order_id = ? AND sku = ?", [quantity, id, line.sku]);
      changes.push(`${line.name} ${line.quantity} to ${quantity}`);
    }
  }
  const lead = data.items.get(order.items[0]!.sku)?.leadTimeMean ?? 10;
  await db.query("UPDATE draft_orders SET status = ?, decided_at = ?, order_date = ?, expected_date = ?, note = ? WHERE id = ?", [
    input.action === "approve" ? "approved" : "rejected", now(), orderDate, addDays(orderDate, Math.ceil(lead)), input.note ?? order.note, id,
  ]);
  if (input.action === "reject")
    await db.query("UPDATE recommendation_decisions SET status = 'rejected', updated_at = ? WHERE workspace_id = ? AND draft_order_id = ?", [now(), workspaceId, id]);
  await record(workspaceId, "purchase_order", id, input.action === "approve" ? "approved" : "rejected",
    changes.length ? `${order.supplier}; edited: ${changes.join(", ")}` : order.supplier);
  return (await draftOrders(workspaceId)).find((o) => o.id === id)!;
}
