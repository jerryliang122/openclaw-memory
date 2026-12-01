import { randomUUID } from "node:crypto";

/** Stable identifier for a memory record. */
export function createRecordId(): string {
  return randomUUID();
}

/** ISO timestamp helper so record writes share one clock format. */
export function nowIso(): string {
  return new Date().toISOString();
}

/** Monotonic-ish revision marker derived from the current time. */
export function createRevision(): string {
  return `${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`;
}
