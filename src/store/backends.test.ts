import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { describeBackendContract } from "./backend-contract.test.js";
import { createInMemoryBackend } from "./in-memory-backend.js";
import { SqliteBackend } from "./sqlite-backend.js";

/**
 * The in-memory backend is a test double, so it must satisfy exactly the same
 * contract as the real storage engine. Running both against the same suite
 * is what proves the double has not drifted.
 */
describeBackendContract("in-memory backend", async () => {
  const backend = createInMemoryBackend();
  return {
    backend,
    cleanup: async () => {
      await backend.close();
    },
  };
});

describeBackendContract("sqlite backend", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-contract-"));
  const backend = new SqliteBackend(dataDir);
  return {
    backend,
    cleanup: async () => {
      await backend.close();
      await rm(dataDir, { recursive: true, force: true });
    },
  };
});

test("both backends agree on the indexed atom ids", async () => {
  const memory = createInMemoryBackend();
  const dataDir = await mkdtemp(join(tmpdir(), "jerry-memory-parity-"));
  const sqlite = new SqliteBackend(dataDir);
  try {
    const { makeAtom } = await import("./fixtures.js");
    const atom = makeAtom({ id: "atom-1", agentId: "agent-a", text: "jerry 不吃辣" });

    await memory.atoms.insertAtom(atom);
    await sqlite.atoms.insertAtom(atom);

    const memoryIds = await memory.atoms.listIndexedAtomIds("agent-a");
    const sqliteIds = await sqlite.atoms.listIndexedAtomIds("agent-a");
    assert.deepEqual(sqliteIds.sort(), memoryIds.sort());

    // Both must agree that a superseded atom left the index.
    const superseded = { ...atom, status: "superseded" as const };
    await memory.atoms.updateAtom(superseded);
    await sqlite.atoms.updateAtom(superseded);

    assert.deepEqual(
      (await sqlite.atoms.listIndexedAtomIds("agent-a")).sort(),
      (await memory.atoms.listIndexedAtomIds("agent-a")).sort(),
    );
  } finally {
    await memory.close();
    await sqlite.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
