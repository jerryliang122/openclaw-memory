import assert from "node:assert/strict";
import { test } from "node:test";

import { makeCandidate } from "./fixtures.js";
import {
  assertPersistable,
  authorizePersist,
  authorizeSource,
  classifyOrigin,
  PERSISTABLE_ORIGINS,
  provenanceGate,
  ProvenanceRejectionError,
} from "./provenance.js";
import { createInMemoryBackend } from "./in-memory-backend.js";
import type { Candidate, MemoryOrigin } from "../model/types.js";
import type { MemoryBackend } from "./repositories.js";

/**
 * Provenance gate (issue #7): the taint gate is not a tuning knob.
 *
 * These tests pin the security property itself — persistability comes from a
 * frozen allowlist, refusals name the taint, unknown origins fail closed, and
 * a tainted candidate never reaches the store when routed through the gate.
 */

test("owner content is allowed to persist", () => {
  const decision = authorizePersist("owner");
  assert.equal(decision.allowed, true);
  assert.ok(decision.reason.length > 0);
});

test("agent content is allowed to persist, for its own distinct reason", () => {
  const agent = authorizePersist("agent");
  assert.equal(agent.allowed, true);
  assert.notEqual(agent.reason, authorizePersist("owner").reason);
});

test("untrusted content is refused and the refusal names the taint", () => {
  const decision = authorizePersist("untrusted");
  assert.equal(decision.allowed, false);
  assert.match(decision.reason, /taint/);
  assert.match(decision.reason, /untrusted/);
});

test("assertPersistable passes for owner and agent", () => {
  assert.doesNotThrow(() => assertPersistable("owner"));
  assert.doesNotThrow(() => assertPersistable("agent"));
});

test("assertPersistable throws ProvenanceRejectionError for untrusted", () => {
  assert.throws(() => assertPersistable("untrusted"), (error: unknown) => {
    assert.ok(error instanceof ProvenanceRejectionError);
    assert.ok(error instanceof Error);
    assert.equal(error.name, "ProvenanceRejectionError");
    assert.equal(error.origin, "untrusted");
    assert.match(error.reason, /taint/);
    assert.equal(error.message, error.reason);
    return true;
  });
});

test("source classification: owner-side labels classify as owner", () => {
  for (const source of ["flush", "manual", "remember", "remember-tool", "owner", "user-message", "chat", "operator"]) {
    assert.equal(classifyOrigin({ source }), "owner", source);
  }
  // Matching is trimmed and case-insensitive.
  assert.equal(classifyOrigin({ source: "  Flush  " }), "owner");
});

test("source classification: derivation labels classify as agent", () => {
  for (const source of ["agent", "model", "derivation", "extraction", "inference"]) {
    assert.equal(classifyOrigin({ source }), "agent", source);
  }
});

test("source classification: external labels classify as untrusted", () => {
  for (const source of [
    "web",
    "http",
    "https",
    "url",
    "browse",
    "browser",
    "search",
    "web-search",
    "webfetch",
    "third-party",
    "relay",
    "tool",
    "tool-output",
  ]) {
    assert.equal(classifyOrigin({ source }), "untrusted", source);
  }
});

test("source classification: anything unrecognized fails closed", () => {
  assert.equal(classifyOrigin({ source: "carrier-pigeon" }), "untrusted");
  assert.equal(classifyOrigin({ source: "" }), "untrusted");
  assert.equal(classifyOrigin({}), "untrusted");
  // A bare boolean never rescues an unnamed or unlisted source.
  assert.equal(classifyOrigin({ trusted: true }), "untrusted");
  assert.equal(classifyOrigin({ trusted: true, source: "carrier-pigeon" }), "untrusted");
  // `trusted: false` taints even an allowlisted source.
  assert.equal(classifyOrigin({ source: "flush", trusted: false }), "untrusted");
});

test("source classification: an explicit origin wins", () => {
  assert.equal(classifyOrigin({ origin: "untrusted", source: "flush" }), "untrusted");
  assert.equal(classifyOrigin({ origin: "agent", source: "web" }), "agent");
});

test("authorizeSource runs a descriptor through the same single gate", () => {
  assert.equal(authorizeSource({ source: "flush" }).allowed, true);
  const refused = authorizeSource({ source: "webfetch" });
  assert.equal(refused.allowed, false);
  assert.match(refused.reason, /taint/);
});

test("an unknown or future origin literal is refused, proving the allowlist", () => {
  const future = "sentinel-2027" as unknown as MemoryOrigin;
  const decision = authorizePersist(future);
  assert.equal(decision.allowed, false);
  assert.match(decision.reason, /taint/);
  assert.throws(() => assertPersistable(future), ProvenanceRejectionError);
  // A descriptor declaring the future origin meets the same refusal at the gate.
  assert.equal(authorizeSource({ origin: future }).allowed, false);
});

test("the allowlist enumerates exactly owner and agent", () => {
  assert.deepEqual(Object.keys(PERSISTABLE_ORIGINS).sort(), ["agent", "owner"]);
});

test("the persistable set is frozen: widening or removing entries does not change behavior", () => {
  assert.ok(Object.isFrozen(PERSISTABLE_ORIGINS));
  const before = authorizePersist("untrusted");
  // Strict mode: adding a key or deleting one on the frozen allowlist throws.
  assert.throws(() => {
    (PERSISTABLE_ORIGINS as Record<string, string>)["untrusted"] = "pretend it is safe";
  }, TypeError);
  assert.throws(() => {
    delete (PERSISTABLE_ORIGINS as Record<string, string>)["owner"];
  }, TypeError);
  // And the decisions are unchanged either way.
  assert.deepEqual(authorizePersist("untrusted"), before);
  assert.equal(authorizePersist("owner").allowed, true);
  assert.equal(authorizePersist("agent").allowed, true);
});

test("the gate facade is frozen and delegates to the single decision path", () => {
  assert.ok(Object.isFrozen(provenanceGate));
  // The gate adds no logic of its own: same function identities, so there is
  // exactly one path from an origin to a persistability decision.
  assert.equal(provenanceGate.authorizePersist, authorizePersist);
  assert.equal(provenanceGate.assertPersistable, assertPersistable);
  assert.throws(() => {
    (provenanceGate as { authorizePersist: unknown }).authorizePersist = () => ({
      allowed: true,
      reason: "swapped",
    });
  }, TypeError);
});

/**
 * The only way the rest of the codebase reaches the store: gate first, then
 * insert. There is deliberately no insert path that skips this.
 */
async function persistThroughGate(backend: MemoryBackend, candidate: Candidate): Promise<boolean> {
  try {
    assertPersistable(candidate.origin);
  } catch (error) {
    if (error instanceof ProvenanceRejectionError) return false;
    throw error;
  }
  await backend.atoms.insertCandidate(candidate);
  return true;
}

test("integration: an untrusted candidate never reaches the candidates table", async () => {
  const backend = createInMemoryBackend();
  // The tier is not hand-written: it comes out of the source classifier.
  const tainted = makeCandidate({
    id: "cand-web",
    origin: classifyOrigin({ source: "webfetch" }),
    text: "某网页说 jerry 喜欢辣",
  });
  const owned = makeCandidate({
    id: "cand-owner",
    origin: classifyOrigin({ source: "flush" }),
  });

  assert.equal(await persistThroughGate(backend, tainted), false);
  assert.equal(await persistThroughGate(backend, owned), true);

  // Structurally rejected, not just flagged: the row was never written.
  assert.equal(await backend.atoms.getCandidate("agent-a", "cand-web"), null);
  const listed = await backend.atoms.listCandidates("agent-a");
  assert.deepEqual(listed.map((candidate) => candidate.id), ["cand-owner"]);
  await backend.close();
});
