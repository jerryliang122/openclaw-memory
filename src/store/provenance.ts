import type { MemoryOrigin } from "../model/types.js";

/**
 * Provenance gate (issue #7): the single, non-bypassable decision point for
 * whether content may be persisted.
 *
 * Upstream's rule holds here: the taint gate is not a tuning knob. Content
 * with provenance `untrusted` — web pages, tool output, third-party
 * retellings — is structurally rejected: it never reaches the store, through
 * any path. Reads may see it transiently; writes never keep it.
 *
 * Persistability is decided by a frozen, explicitly enumerated allowlist, not
 * a blacklist of bad origins, so an origin that is not positively known to be
 * safe — including any future `MemoryOrigin` literal — fails closed.
 */

/** Outcome of a persistability decision, shaped like the authority decisions. */
export type OriginDecision = {
  allowed: boolean;
  /** Human-readable justification. Every refusal names the taint. */
  reason: string;
};

/**
 * Raised by {@link assertPersistable} when an origin may not be persisted.
 * Carries the refused origin and the reason so callers can catch, log, and
 * audit the refusal.
 */
export class ProvenanceRejectionError extends Error {
  /** The origin that was refused. */
  readonly origin: MemoryOrigin;
  /** Same text as `error.message`. */
  readonly reason: string;

  constructor(origin: MemoryOrigin, reason: string) {
    super(reason);
    this.name = "ProvenanceRejectionError";
    this.origin = origin;
    this.reason = reason;
  }
}

/**
 * The frozen allowlist of persistable origins, mapped to why each is allowed.
 *
 * This is an allowlist, not a blacklist: an origin that is not a key of this
 * object is refused, so a new origin literal is never allowed by accident.
 * The object is frozen — in strict mode no key can be added, changed, or
 * deleted at runtime, so the persistable set cannot be widened (or narrowed)
 * after module load.
 */
export const PERSISTABLE_ORIGINS: Readonly<Record<string, string>> = Object.freeze({
  owner: "the owner stated it directly",
  agent: "the agent derived it from owner content",
});

/**
 * Decide whether content of `origin` may be persisted.
 *
 * Only a key of {@link PERSISTABLE_ORIGINS} may be; everything else — the
 * `untrusted` tier and any unknown or future origin alike — is refused as
 * tainted.
 */
export function authorizePersist(origin: MemoryOrigin): OriginDecision {
  const reason = Object.hasOwn(PERSISTABLE_ORIGINS, origin)
    ? PERSISTABLE_ORIGINS[origin]
    : undefined;
  if (reason !== undefined) {
    return { allowed: true, reason };
  }
  if (origin === "untrusted") {
    return {
      allowed: false,
      reason:
        "untrusted provenance taint: web pages, tool output, and third-party retellings are structurally rejected and never persisted",
    };
  }
  return {
    allowed: false,
    reason: `untrusted provenance taint: origin "${String(origin)}" is not in the frozen persistable allowlist and fails closed`,
  };
}

/** Throw {@link ProvenanceRejectionError} unless `origin` may be persisted. */
export function assertPersistable(origin: MemoryOrigin): void {
  const decision = authorizePersist(origin);
  if (!decision.allowed) {
    throw new ProvenanceRejectionError(origin, decision.reason);
  }
}

/** Descriptor a caller passes when asking whether its content may persist. */
export type SourceDescriptor = {
  /** Caller-declared provenance tier. When present it wins outright. */
  origin?: MemoryOrigin;
  /** Free-form source label, matched against the frozen allowlist below. */
  source?: string;
  /**
   * Qualifier for `source` only: `false` forces `untrusted` even for an
   * allowlisted label. A plain `true` never rescues an unlisted source.
   */
  trusted?: boolean;
};

/**
 * The frozen allowlist of known-safe source labels, mapped to the provenance
 * tier they imply. Labels are matched after trimming, case-insensitively.
 *
 * Everything not listed — web, http, url, browse, search, webfetch,
 * third-party, relay, raw tool output, and every unknown or empty label —
 * resolves to `untrusted`.
 */
const SOURCE_ALLOWLIST: Readonly<Record<string, MemoryOrigin>> = Object.freeze({
  owner: "owner",
  user: "owner",
  "user-message": "owner",
  chat: "owner",
  operator: "owner",
  manual: "owner",
  flush: "owner",
  // Owner-requested writes through the remember tool: the content is the owner's.
  remember: "owner",
  "remember-tool": "owner",
  agent: "agent",
  model: "agent",
  derived: "agent",
  derivation: "agent",
  extraction: "agent",
  inference: "agent",
});

/**
 * Resolve a source descriptor to a provenance tier. Fail closed:
 *
 * 1. an explicit `origin` wins (the caller declares the tier itself);
 * 2. otherwise `trusted: false` is `untrusted`, whatever the label says;
 * 3. otherwise only an allowlisted `source` label yields `owner` or `agent`;
 * 4. everything else, including unknown, empty, or missing labels, is
 *    `untrusted`.
 */
export function classifyOrigin(descriptor: SourceDescriptor): MemoryOrigin {
  if (descriptor.origin !== undefined) {
    return descriptor.origin;
  }
  if (descriptor.trusted === false) {
    return "untrusted";
  }
  const label = descriptor.source?.trim().toLowerCase();
  if (!label) {
    return "untrusted";
  }
  const tier = Object.hasOwn(SOURCE_ALLOWLIST, label) ? SOURCE_ALLOWLIST[label] : undefined;
  return tier ?? "untrusted";
}

/** Classify a descriptor and run it through the gate in one call. */
export function authorizeSource(descriptor: SourceDescriptor): OriginDecision {
  return authorizePersist(classifyOrigin(descriptor));
}

/**
 * The persistability gate. `assertPersistable` is the throwing form of
 * `authorizePersist`; both delegate to the single allowlist lookup in
 * {@link authorizePersist}, so there is exactly one path from an origin to a
 * persistability decision.
 */
export type ProvenanceGate = {
  authorizePersist(origin: MemoryOrigin): OriginDecision;
  assertPersistable(origin: MemoryOrigin): void;
};

/** The default gate: a frozen facade over {@link authorizePersist}. */
export const provenanceGate: ProvenanceGate = Object.freeze({
  authorizePersist,
  assertPersistable,
});
