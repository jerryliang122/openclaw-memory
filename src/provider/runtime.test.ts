import assert from "node:assert/strict";
import { test } from "node:test";

import type { JerryMemoryConfig } from "../config.js";
import { createMemoryService } from "../service.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { Logger } from "../util/logger.js";
import { createProviderRuntime } from "./runtime.js";
import type { MemoryCallerContext, MemoryProviderRuntime } from "./types.js";

/**
 * Tests for the store lifecycle and the provider runtime.
 *
 * These are the **degradation** paths: what happens when the store cannot be
 * opened, when the host tears the plugin down, and when two leases race on the
 * very first call. None of them is exotic — a locked file, a full disk, or a
 * host restart hits them — and each one has a specific failure mode:
 *
 * - a store that fails to open must not **poison** the plugin, or it stays
 *   broken until the process restarts;
 * - a failing open must answer the host with `{ provider: null, error }`
 *   rather than throwing, or the whole agent turn dies with it;
 * - closing one lease must not close the store the other leases are using.
 */

const CONFIG: JerryMemoryConfig = {
  dataDir: "./data",
  maxResults: 8,
  minScore: 0.05,
  autoRecall: true,
  autoCapture: true,
  maxRecordChars: 8000,
};

const SILENT: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

const CONTEXT: MemoryCallerContext = {
  authority: { kind: "operator", scopes: ["operator.admin"] },
  assertCurrent: () => {},
};

/** The parameters the host hands to `open()`. */
type OpenParams = Parameters<MemoryProviderRuntime["open"]>[0];

function openParams(agentId = "agent-a", purpose?: OpenParams["purpose"]): OpenParams {
  return {
    cfg: {} as OpenParams["cfg"],
    agentId,
    context: CONTEXT,
    ...(purpose ? { purpose } : {}),
  };
}

// ---------------------------------------------------------------------------
// The store lifecycle.
// ---------------------------------------------------------------------------

test("the store is opened once and the same instance is handed out", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    return createInMemoryBackend();
  });

  const first = await service.backend();
  const second = await service.backend();

  assert.equal(opens, 1);
  assert.equal(first, second);
  await service.close();
});

test("two leases racing on the first call open the store only once", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    return createInMemoryBackend();
  });

  const [first, second] = await Promise.all([service.backend(), service.backend()]);

  assert.equal(opens, 1, "a race must not open the file twice");
  assert.equal(first, second);
  await service.close();
});

test("the store is not opened until it is asked for", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    return createInMemoryBackend();
  });

  assert.equal(opens, 0, "reading the config must not create a database file");
  assert.equal(service.opened, false);

  await service.backend();
  assert.equal(service.opened, true);
  await service.close();
});

test("a failed open rejects and does not poison the next attempt", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    if (opens === 1) {
      throw new Error("the disk is full");
    }
    return createInMemoryBackend();
  });

  await assert.rejects(() => service.backend(), /the disk is full/);
  assert.equal(service.opened, false);

  // The next attempt must try again rather than replaying the failure forever.
  const backend = await service.backend();
  assert.ok(backend);
  assert.equal(opens, 2);
  await service.close();
});

test("closing is idempotent and closes the store exactly once", async () => {
  let closes = 0;
  const backend = createInMemoryBackend();
  const service = createMemoryService(CONFIG, SILENT, () => backend);
  const original = backend.close.bind(backend);
  backend.close = async () => {
    closes += 1;
    await original();
  };

  await service.backend();
  await service.close();
  await service.close();

  assert.equal(closes, 1);
  assert.equal(service.opened, false);
});

test("the store reopens after it was closed", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    return createInMemoryBackend();
  });

  await service.backend();
  await service.close();
  const reopened = await service.backend();

  assert.equal(opens, 2);
  assert.ok(reopened);
  await service.close();
});

test("closing a store that was never opened is harmless", async () => {
  const service = createMemoryService(CONFIG, SILENT, () => createInMemoryBackend());
  await service.close();
  assert.equal(service.opened, false);
});

// ---------------------------------------------------------------------------
// The provider runtime.
// ---------------------------------------------------------------------------

test("open hands the host a working lease", async () => {
  const service = createMemoryService(CONFIG, SILENT, () => createInMemoryBackend());
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  const result = await runtime.open(openParams());

  assert.ok(result.provider);
  assert.equal(result.error, undefined);
  await service.close();
});

test("a store that cannot be opened degrades to a null provider, not a throw", async () => {
  const service = createMemoryService(CONFIG, SILENT, () => {
    throw new Error("the disk is full");
  });
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  const result = await runtime.open(openParams());

  assert.equal(result.provider, null);
  assert.match(String(result.error), /the disk is full/);
});

test("a failing open is survivable: the host can ask again", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    if (opens === 1) {
      throw new Error("the file is locked");
    }
    return createInMemoryBackend();
  });
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  const failed = await runtime.open(openParams());
  assert.equal(failed.provider, null);

  const recovered = await runtime.open(openParams());
  assert.ok(recovered.provider, "the runtime recovers once the store comes back");
  await service.close();
});

test("the status purpose reports the failure instead of throwing too", async () => {
  const service = createMemoryService(CONFIG, SILENT, () => {
    throw new Error("the disk is full");
  });
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  const result = await runtime.open(openParams("agent-a", "status"));

  assert.equal(result.provider, null);
  assert.match(String(result.error), /the disk is full/);
});

test("closing one lease leaves the shared store open", async () => {
  const service = createMemoryService(CONFIG, SILENT, () => createInMemoryBackend());
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  await runtime.open(openParams());
  // The host names the agent whose manager it is retiring.
  await runtime.closeMemorySearchManager?.({ cfg: {} as OpenParams["cfg"], agentId: "agent-a" });

  assert.equal(service.opened, true, "one lease must not shut the store down");
  await service.close();
});

test("closing every manager shuts the shared store down", async () => {
  const service = createMemoryService(CONFIG, SILENT, () => createInMemoryBackend());
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  await runtime.open(openParams());
  await runtime.closeAllMemorySearchManagers?.();

  assert.equal(service.opened, false);
});

test("the runtime shares one backend across every lease it opens", async () => {
  let opens = 0;
  const service = createMemoryService(CONFIG, SILENT, () => {
    opens += 1;
    return createInMemoryBackend();
  });
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  await runtime.open(openParams("agent-a"));
  await runtime.open(openParams("agent-b"));

  assert.equal(opens, 1, "two agents must not open two databases");
  await service.close();
});

test("a lease is bound to the agent it was opened for", async () => {
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom({
    id: "a1",
    agentId: "agent-a",
    text: "jerry 不吃辣",
    kind: "Preference",
    origin: "owner",
    importance: 0.6,
    aliases: [],
    triggers: [],
    projectKeys: [],
    status: "active",
    evidence: [],
    revision: "rev-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });

  const service = createMemoryService(CONFIG, SILENT, () => backend);
  const runtime = createProviderRuntime({ config: CONFIG, service, logger: SILENT });

  const forA = await runtime.open(openParams("agent-a"));
  const forB = await runtime.open(openParams("agent-b"));

  const hitsA = await forA.provider!.search({ query: "辣" });
  const hitsB = await forB.provider!.search({ query: "辣" });

  assert.equal(hitsA.hits.length, 1);
  assert.equal(hitsB.hits.length, 0, "agent-b must not see agent-a's facts");
  await service.close();
});
