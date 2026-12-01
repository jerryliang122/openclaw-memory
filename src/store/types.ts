/** One durable memory entry owned by a single agent. */
export type MemoryRecord = {
  /** Stable identifier, unique per store. */
  id: string;
  /** Owning agent. Records never cross agent boundaries. */
  agentId: string;
  /** Body text. */
  text: string;
  /** Optional short title used as the default excerpt label. */
  title?: string;
  /** Free-form labels. */
  tags?: string[];
  /** Project keys this record belongs to; used for project-scoped recall. */
  projectKeys?: string[];
  /** Where the record came from (`tool`, `flush`, `manual`, ...). */
  source?: string;
  /** ISO-8601 creation timestamp. */
  createdAt: string;
  /** ISO-8601 last-write timestamp. */
  updatedAt: string;
  /** Monotonic revision marker; bumped on every write. */
  revision: string;
};

/**
 * Storage contract used by the provider and the agent tools.
 *
 * The skeleton ships a local append-only implementation. Swapping in a vector
 * or hosted store only requires another implementation of this interface.
 */
export interface MemoryStore {
  /** All records owned by `agentId`, newest write last. */
  list(agentId: string): Promise<MemoryRecord[]>;
  /** One record by id, or `null`. */
  get(agentId: string, id: string): Promise<MemoryRecord | null>;
  /** Insert or replace a record. */
  put(record: MemoryRecord): Promise<MemoryRecord>;
  /** Distinct project keys present for `agentId`. */
  listProjectKeys(agentId: string): Promise<string[]>;
  /** Release file handles / timers. */
  close(): Promise<void>;
}
