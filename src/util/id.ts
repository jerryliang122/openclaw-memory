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

/**
 * The local calendar date as `YYYY-MM-DD`.
 *
 * Local, not UTC: `toISOString()` would roll over to the next or previous day
 * for anyone whose offset is far enough from zero, and a diary entry filed
 * under the wrong day is worse than one filed a few hours late. The plugin
 * runs on the user's own machine, so the machine's local calendar is the
 * user's calendar.
 *
 * The date is built from the local components rather than by slicing a string,
 * so it stays correct on every host.
 */
export function localDate(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = `${now.getMonth() + 1}`.padStart(2, "0");
  const day = `${now.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day}`;
}
