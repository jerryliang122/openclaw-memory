import assert from "node:assert/strict";
import { test } from "node:test";

import type { JerryMemoryConfig } from "../config.js";
import { makeAtom, makeEpisode, makePage } from "../store/fixtures.js";
import { createInMemoryBackend } from "../store/in-memory-backend.js";
import type { MemoryBackend } from "../store/repositories.js";
import { attachAtom } from "../store/tree.js";
import type { Logger } from "../util/logger.js";
import { CAPABILITIES, createProviderHandle, PROVIDER_ID } from "./handle.js";
import type { MemoryCallerContext } from "./types.js";

/**
 * Tests for the provider lease.
 *
 * The lease is the surface the host actually calls. Three properties matter:
 *
 * 1. **Agent isolation.** A lease is bound to one agent; it can never answer
 *    with another agent's facts.
 * 2. **Explicit absence.** A missing id is `not_found`, never an empty string
 *    that reads like "there is nothing there".
 * 3. **Reads are authorized.** A caller without a host-minted audience for the
 *    agent is refused, even though the lease itself opened fine.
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

function operatorContext(): MemoryCallerContext {
  return {
    authority: { kind: "operator", scopes: ["operator.admin"] },
    assertCurrent: () => {},
  };
}

function ownerContext(agentId: string): MemoryCallerContext {
  return {
    authority: {
      kind: "session",
      sessionKey: "session-1",
      sandboxed: false,
      audience: { kind: "owner-private", agentId },
    },
    assertCurrent: () => {},
  };
}

function hostContext(): MemoryCallerContext {
  return {
    authority: { kind: "host", operation: "status" },
    assertCurrent: () => {},
  };
}

async function seed(backend: MemoryBackend): Promise<string> {
  const atom = makeAtom({ id: "a1", text: "jerry 不吃辣", triggers: ["辣"], revision: "rev-1" });
  await backend.atoms.insertAtom(atom);
  const episode = makeEpisode({ id: "ep-1", title: "订餐厅", projectKeys: ["restaurant"] });
  await backend.episodes.insert(episode);
  await backend.pages.upsert(
    makePage({ id: "page-1", episodeId: "ep-1", key: "忌口", title: "忌口", atomIds: [] }),
  );
  await attachAtom(backend, atom, episode);
  return atom.id;
}

function lease(backend: MemoryBackend, context: MemoryCallerContext, agentId = "agent-a") {
  return createProviderHandle({
    agentId,
    backend,
    config: CONFIG,
    context,
    logger: SILENT,
  });
}

test("the capabilities advertise exactly what the plugin can serve", () => {
  assert.deepEqual(CAPABILITIES.sources, ["memory"]);
  assert.equal(CAPABILITIES.pagination, false);
  assert.equal(CAPABILITIES.projectFilter, true);
  assert.deepEqual(CAPABILITIES.candidates, ["project"]);
});

test("search returns the facts of the agent the lease is bound to", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);
  await backend.atoms.insertAtom(
    makeAtom({ id: "b1", agentId: "agent-b", text: "jerry 不吃辣" }),
  );

  const provider = lease(backend, ownerContext("agent-a"));
  const page = await provider.search({ query: "辣" });

  assert.equal(page.hits.length, 1);
  assert.equal(page.hits[0]?.reference.providerId, PROVIDER_ID);
  assert.equal(page.hits[0]?.reference.id, "a1");
  assert.equal(page.coverage, "complete");
  await backend.close();
});

test("search refuses a source the provider does not serve", async () => {
  const backend = createInMemoryBackend();
  const provider = lease(backend, ownerContext("agent-a"));
  const page = await provider.search({ query: "辣", sources: ["sessions"] });

  assert.deepEqual(page.hits, []);
  assert.match(String(page.warning), /sessions/);
  await backend.close();
});

test("search denies a caller without a host-minted audience", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);

  const provider = lease(backend, hostContext());
  await assert.rejects(() => provider.search({ query: "辣" }), /denied/);
  await backend.close();
});

test("search denies an audience minted for another agent", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);

  const provider = lease(backend, ownerContext("agent-b"), "agent-a");
  await assert.rejects(() => provider.search({ query: "辣" }), /denied/);
  await backend.close();
});

test("an operator may read", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);

  const provider = lease(backend, operatorContext());
  const page = await provider.search({ query: "辣" });
  assert.equal(page.hits.length, 1);
  await backend.close();
});

test("search marks only active facts as eligible for automatic recall", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);

  const provider = lease(backend, ownerContext("agent-a"));
  const page = await provider.search({ query: "辣" });

  assert.equal(page.hits[0]?.automaticRecall?.eligible, true);
  await backend.close();
});

test("get returns the fact with its path", async () => {
  const backend = createInMemoryBackend();
  const id = await seed(backend);

  const provider = lease(backend, ownerContext("agent-a"));
  const result = await provider.get({ reference: { providerId: PROVIDER_ID, id } });

  assert.equal(result.status, "ok");
  if (result.status !== "ok") return;
  assert.match(result.text, /jerry 不吃辣/);
  assert.equal(result.reference?.revision, "rev-1");
  await backend.close();
});

test("get reports a missing id as not_found, never as an empty fact", async () => {
  const backend = createInMemoryBackend();
  const provider = lease(backend, ownerContext("agent-a"));
  const result = await provider.get({ reference: { providerId: PROVIDER_ID, id: "nope" } });

  assert.equal(result.status, "not_found");
  await backend.close();
});

test("get ignores a reference that belongs to another provider", async () => {
  const backend = createInMemoryBackend();
  const id = await seed(backend);

  const provider = lease(backend, ownerContext("agent-a"));
  const result = await provider.get({ reference: { providerId: "someone-else", id } });

  assert.equal(result.status, "not_found");
  await backend.close();
});

test("get rejects a stale revision", async () => {
  const backend = createInMemoryBackend();
  const id = await seed(backend);

  const provider = lease(backend, ownerContext("agent-a"));
  await assert.rejects(
    () => provider.get({ reference: { providerId: PROVIDER_ID, id, revision: "rev-0" } }),
    /revision mismatch/,
  );
  await backend.close();
});

test("health answers for a caller that may not read", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);

  // The host asks for readiness on behalf of an operator who may not read
  // memory content. Reporting readiness must not depend on that.
  const provider = lease(backend, hostContext());
  const health = await provider.health();

  assert.equal(health.status, "ready");
  await backend.close();
});

test("candidates enumerate the project keys of the active facts", async () => {
  const backend = createInMemoryBackend();
  await backend.atoms.insertAtom(makeAtom({ id: "a1", projectKeys: ["dining"] }));

  const provider = lease(backend, ownerContext("agent-a"));
  const candidates = provider.candidates;
  assert.ok(candidates, "the provider enumerates candidates");
  const page = await candidates({ kind: "project" });

  assert.equal(page.hits.length, 1);
  assert.equal(page.hits[0]?.excerpt, "dining");
  await backend.close();
});

test("candidates refuse a kind the provider does not enumerate", async () => {
  const backend = createInMemoryBackend();
  const provider = lease(backend, ownerContext("agent-a"));
  const candidates = provider.candidates;
  assert.ok(candidates, "the provider enumerates candidates");
  const page = await candidates({ kind: "trigger" });

  assert.deepEqual(page.hits, []);
  assert.match(String(page.warning), /trigger/);
  await backend.close();
});

test("closing one lease leaves the shared store usable", async () => {
  const backend = createInMemoryBackend();
  await seed(backend);

  const first = lease(backend, ownerContext("agent-a"));
  await first.close();

  const second = lease(backend, ownerContext("agent-a"));
  const page = await second.search({ query: "辣" });
  assert.equal(page.hits.length, 1);
  await backend.close();
});
