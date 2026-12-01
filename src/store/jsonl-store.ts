import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import type { MemoryRecord, MemoryStore } from "./types.js";

/**
 * Local append-only JSONL store.
 *
 * One file per agent (`<dataDir>/<agentId>.jsonl`). Appends are the only write
 * path, so a crash can lose at most the record being written, and the file can
 * be inspected with ordinary shell tools.
 */
export class JsonlMemoryStore implements MemoryStore {
  private readonly dir: string;
  private readonly cache = new Map<string, MemoryRecord>();
  private loaded = false;

  constructor(dir: string) {
    this.dir = dir;
  }

  private fileFor(agentId: string): string {
    return path.join(this.dir, `${encodeURIComponent(agentId)}.jsonl`);
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    await mkdir(this.dir, { recursive: true });
    const files = await this.listAgentFiles();
    for (const file of files) {
      const raw = await readFile(file, "utf8");
      for (const line of raw.split("\n")) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as MemoryRecord;
          if (typeof parsed?.id === "string" && typeof parsed?.agentId === "string") {
            this.cache.set(parsed.id, parsed);
          }
        } catch {
          // A partially written line is skipped; the next write repairs the file.
        }
      }
    }
  }

  private async listAgentFiles(): Promise<string[]> {
    const { readdir } = await import("node:fs/promises");
    try {
      const entries = await readdir(this.dir);
      return entries.filter((name) => name.endsWith(".jsonl")).map((name) => path.join(this.dir, name));
    } catch {
      return [];
    }
  }

  async list(agentId: string): Promise<MemoryRecord[]> {
    await this.ensureLoaded();
    const records: MemoryRecord[] = [];
    for (const record of this.cache.values()) {
      if (record.agentId === agentId) records.push(record);
    }
    records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return records;
  }

  async get(agentId: string, id: string): Promise<MemoryRecord | null> {
    await this.ensureLoaded();
    const record = this.cache.get(id);
    if (!record || record.agentId !== agentId) return null;
    return record;
  }

  async put(record: MemoryRecord): Promise<MemoryRecord> {
    await this.ensureLoaded();
    const existing = this.cache.get(record.id);
    const next: MemoryRecord = {
      ...record,
      createdAt: existing?.createdAt ?? record.createdAt,
      updatedAt: record.updatedAt,
      revision: record.revision,
    };
    const file = this.fileFor(next.agentId);
    await mkdir(path.dirname(file), { recursive: true });
    await appendFile(file, `${JSON.stringify(next)}\n`, "utf8");
    this.cache.set(next.id, next);
    return next;
  }

  async listProjectKeys(agentId: string): Promise<string[]> {
    const records = await this.list(agentId);
    const keys = new Set<string>();
    for (const record of records) {
      for (const key of record.projectKeys ?? []) keys.add(key);
    }
    return [...keys].sort();
  }

  async close(): Promise<void> {
    this.cache.clear();
    this.loaded = false;
  }
}

/** Create the default local store for a resolved data directory. */
export function createMemoryStore(dataDir: string): MemoryStore {
  return new JsonlMemoryStore(dataDir);
}

/** Whether a data directory already holds a store. Used by health reporting. */
export function storeExists(dataDir: string): boolean {
  return existsSync(dataDir);
}

/** Replace the store file for an agent. Kept for future maintenance tooling. */
export async function rewriteAgentFile(dataDir: string, agentId: string, records: MemoryRecord[]): Promise<void> {
  const file = path.join(dataDir, `${encodeURIComponent(agentId)}.jsonl`);
  const body = records.map((record) => JSON.stringify(record)).join("\n");
  await mkdir(dataDir, { recursive: true });
  await writeFile(file, body.length > 0 ? `${body}\n` : "", "utf8");
}
