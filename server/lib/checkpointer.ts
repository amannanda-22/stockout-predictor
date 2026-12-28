/** LangGraph checkpoints in the workflow database, so a paused approval survives a server restart. */
import type { RunnableConfig } from "@langchain/core/runnables";
import {
  BaseCheckpointSaver, copyCheckpoint, getCheckpointId, type ChannelVersions, type Checkpoint, type CheckpointListOptions,
  type CheckpointMetadata, type CheckpointPendingWrite, type CheckpointTuple, type PendingWrite,
} from "@langchain/langgraph-checkpoint";
import { workflow } from "./workflow-store.ts";

interface Row {
  thread_id: string;
  checkpoint_ns: string;
  checkpoint_id: string;
  parent_id: string | null;
  type: string;
  checkpoint: string;
  metadata: string;
}

const encode = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64");
const decode = (text: string) => new Uint8Array(Buffer.from(text, "base64"));
const place = (config: RunnableConfig) => ({
  thread: String(config.configurable?.thread_id ?? ""),
  ns: String(config.configurable?.checkpoint_ns ?? ""),
});

export class DatabaseSaver extends BaseCheckpointSaver {
  private async tuple(row: Row): Promise<CheckpointTuple> {
    const db = await workflow();
    const writes = await db.query<{ task_id: string; channel: string; type: string; value: string }>(
      "SELECT task_id, channel, type, value FROM agent_writes WHERE thread_id = ? AND checkpoint_ns = ? AND checkpoint_id = ? ORDER BY task_id, idx",
      [row.thread_id, row.checkpoint_ns, row.checkpoint_id],
    );
    const at = (id: string) => ({ configurable: { thread_id: row.thread_id, checkpoint_ns: row.checkpoint_ns, checkpoint_id: id } });
    return {
      config: at(row.checkpoint_id),
      checkpoint: (await this.serde.loadsTyped(row.type, decode(row.checkpoint))) as Checkpoint,
      metadata: JSON.parse(row.metadata) as CheckpointMetadata,
      parentConfig: row.parent_id ? at(row.parent_id) : undefined,
      pendingWrites: await Promise.all(
        writes.map(async (w): Promise<CheckpointPendingWrite> => [w.task_id, w.channel, await this.serde.loadsTyped(w.type, decode(w.value))]),
      ),
    };
  }

  async getTuple(config: RunnableConfig): Promise<CheckpointTuple | undefined> {
    const { thread, ns } = place(config);
    const id = getCheckpointId(config);
    const db = await workflow();
    const rows = await db.query<Row>(
      `SELECT * FROM agent_checkpoints WHERE thread_id = ? AND checkpoint_ns = ? ${id ? "AND checkpoint_id = ?" : ""} ORDER BY checkpoint_id DESC LIMIT 1`,
      id ? [thread, ns, id] : [thread, ns],
    );
    return rows[0] ? this.tuple(rows[0]) : undefined;
  }

  async *list(config: RunnableConfig, options: CheckpointListOptions = {}): AsyncGenerator<CheckpointTuple> {
    const { thread, ns } = place(config);
    const before = options.before ? getCheckpointId(options.before) : undefined;
    const db = await workflow();
    const rows = await db.query<Row>(
      `SELECT * FROM agent_checkpoints WHERE thread_id = ? AND checkpoint_ns = ? ${before ? "AND checkpoint_id < ?" : ""} ORDER BY checkpoint_id DESC LIMIT ?`,
      [thread, ns, ...(before ? [before] : []), options.limit ?? 50],
    );
    for (const row of rows) yield this.tuple(row);
  }

  async put(config: RunnableConfig, checkpoint: Checkpoint, metadata: CheckpointMetadata, _versions: ChannelVersions): Promise<RunnableConfig> {
    const { thread, ns } = place(config);
    const [type, bytes] = await this.serde.dumpsTyped(copyCheckpoint(checkpoint));
    const db = await workflow();
    await db.query(
      `INSERT INTO agent_checkpoints (thread_id, checkpoint_ns, checkpoint_id, parent_id, type, checkpoint, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id) DO UPDATE SET checkpoint = excluded.checkpoint, metadata = excluded.metadata`,
      [thread, ns, checkpoint.id, getCheckpointId(config) || null, type, encode(bytes), JSON.stringify(metadata), new Date().toISOString()],
    );
    return { configurable: { thread_id: thread, checkpoint_ns: ns, checkpoint_id: checkpoint.id } };
  }

  async putWrites(config: RunnableConfig, writes: PendingWrite[], taskId: string): Promise<void> {
    const { thread, ns } = place(config);
    const db = await workflow();
    for (const [index, [channel, value]] of writes.entries()) {
      const [type, bytes] = await this.serde.dumpsTyped(value);
      await db.query(
        `INSERT INTO agent_writes (thread_id, checkpoint_ns, checkpoint_id, task_id, idx, channel, type, value) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id, task_id, idx) DO UPDATE SET channel = excluded.channel, type = excluded.type, value = excluded.value`,
        [thread, ns, getCheckpointId(config), taskId, index, String(channel), type, encode(bytes)],
      );
    }
  }

  async deleteThread(threadId: string): Promise<void> {
    const db = await workflow();
    await db.query("DELETE FROM agent_writes WHERE thread_id = ?", [threadId]);
    await db.query("DELETE FROM agent_checkpoints WHERE thread_id = ?", [threadId]);
  }
}
