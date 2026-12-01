import { Type } from "typebox";

import type { JerryMemoryConfig } from "../config.js";
import type { Candidate, FactKind } from "../model/types.js";
import { activeEnhancements } from "../enhance.js";
import { classify, DEFAULT_TRIGGERS, matchTriggers, scoreImportance } from "../pipeline/extract.js";
import { resolveReviewItems } from "../pipeline/disambiguate.js";
import { maybeConsolidate } from "../pipeline/consolidate.js";
import { promoteCandidates } from "../pipeline/promote.js";
import type { MemoryBackend } from "../store/repositories.js";
import { canWrite, resolveToolScope, toolError } from "./scope.js";
import type { ToolContextLike } from "./scope.js";
import { createRecordId, createRevision, nowIso } from "../util/id.js";

export type WriteToolDeps = {
  config: JerryMemoryConfig;
  getBackend: () => Promise<MemoryBackend>;
};

type RememberOutcome = "promoted" | "merged" | "superseded" | "review" | "rejected";

type RememberParams = {
  text: string;
  projectKeys?: string[];
  kind?: FactKind;
  triggers?: string[];
};

/** Build the `memory_remember` agent tool. */
export function createRememberTool(deps: WriteToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_remember",
    label: "Memory remember",
    description:
      "Store a durable fact stated by the owner in this agent's long-term memory, phrased so it still makes sense in a later session.",
    parameters: Type.Object({
      text: Type.String({
        description: "The fact to remember, written so it still makes sense in a later session.",
      }),
      projectKeys: Type.Optional(
        Type.Array(Type.String(), { description: "Project keys to stamp onto the stored memory." }),
      ),
      kind: Type.Optional(
        Type.Union(
          [
            Type.Literal("Fact"),
            Type.Literal("Preference"),
            Type.Literal("Decision"),
            Type.Literal("Task"),
          ],
          { description: "Semantic class of the fact; inferred from the text when omitted." },
        ),
      ),
      triggers: Type.Optional(
        Type.Array(Type.String(), { description: "Trigger phrases; inferred from the text when omitted." }),
      ),
    }),
    outputSchema: Type.Object(
      {
        stored: Type.Boolean(),
        outcome: Type.Union([
          Type.Literal("promoted"),
          Type.Literal("merged"),
          Type.Literal("superseded"),
          Type.Literal("review"),
          Type.Literal("rejected"),
        ]),
        atomId: Type.Optional(Type.String()),
        reason: Type.Optional(Type.String()),
        atomIds: Type.Array(Type.String()),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: RememberParams) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError("memory_remember", scope.error);
      }
      if (!canWrite(context, scope.agentId)) {
        return toolError("memory_remember", "this turn may only read memory; writing requires an owner-private audience");
      }

      const text = params.text.trim();
      if (text.length === 0) {
        return toolError("memory_remember", "text is empty");
      }
      if (text.length > deps.config.maxRecordChars) {
        return toolError(
          "memory_remember",
          `text is ${text.length} characters, above the ${deps.config.maxRecordChars} limit`,
        );
      }

      // The rule-based classifier is the default. When a model-backed
      // extractor is registered *and* allowed, it may refine the kind and the
      // trigger words — but never what the caller stated explicitly.
      const enhancements = activeEnhancements(deps.config);
      let kind = params.kind;
      let triggers = params.triggers && params.triggers.length > 0 ? params.triggers : undefined;

      if (kind === undefined || triggers === undefined) {
        const extracted = enhancements.extractor
          ? await enhancements.extractor
              .extract(text, { agentId: scope.agentId })
              .catch(() => ({ candidates: [], rejected: [] }))
          : null;
        const first = extracted?.candidates[0];
        kind = kind ?? first?.kind ?? classify(text);
        triggers = triggers ?? first?.triggers ?? matchTriggers(text, DEFAULT_TRIGGERS);
      }
      const candidate: Candidate = {
        id: createRecordId(),
        agentId: scope.agentId,
        text,
        kind,
        evidence: [],
        aliases: [],
        triggers,
        importance: scoreImportance(text, kind),
        // Provenance is structural: an owner-stated fact may be persisted, so
        // the promotion worker never routes it through the untrusted gate.
        origin: "owner",
        state: "pending",
        createdAt: nowIso(),
      };

      const backend = await deps.getBackend();
      // The promotion worker updates candidate state; inserting first keeps
      // that update from becoming a silent no-op.
      await backend.atoms.insertCandidate(candidate);
      const result = await promoteCandidates(backend, [candidate], {
        agentId: scope.agentId,
        projectKeys: params.projectKeys,
      });

      // Review items are the pipeline's honest "I cannot tell". When a
      // disambiguator is registered *and* allowed, it gets to answer — and
      // every decision it makes is journalled.
      if (result.review.length > 0 && enhancements.disambiguator) {
        const resolved = await resolveReviewItems(
          backend,
          result.review,
          enhancements.disambiguator,
          { agentId: scope.agentId, projectKeys: params.projectKeys },
        ).catch(() => []);
        for (const item of resolved) {
          if (item.verdict === "unclear") continue;
          const index = result.review.findIndex(
            (entry) => entry.candidate.id === item.candidateId,
          );
          if (index >= 0) result.review.splice(index, 1);
        }
      }

      // A write is one of the two moments consolidation runs at. It is
      // throttled, and a failure here must never fail the write itself: the
      // fact is already stored.
      await maybeConsolidate(backend, { agentId: scope.agentId }).catch(() => null);

      const promotedIds = result.promoted.map((atom) => atom.id);
      const mergedIds = result.merged.map((atom) => atom.id);
      const supersededIds = result.superseded.map((atom) => atom.id);
      const reviewIds = result.review.flatMap((item) => item.conflictingAtomIds);
      const atomIds = [...new Set([...supersededIds, ...promotedIds, ...mergedIds, ...reviewIds])];

      let outcome: RememberOutcome = "promoted";
      if (result.superseded.length > 0) outcome = "superseded";
      else if (result.merged.length > 0) outcome = "merged";
      else if (result.review.length > 0) outcome = "review";
      else if (result.rejected.length > 0) outcome = "rejected";

      const atomId =
        outcome === "review" || outcome === "rejected" ? undefined : (promotedIds[0] ?? mergedIds[0]);
      const reason = outcome === "review" ? result.review[0]?.reason : undefined;
      const stored = outcome === "promoted" || outcome === "merged" || outcome === "superseded";

      let message: string;
      switch (outcome) {
        case "superseded": {
          const oldId = result.superseded[0]?.id;
          message =
            oldId && atomId
              ? `Replaced memory ${oldId} with ${atomId}.`
              : "Replaced an older memory.";
          break;
        }
        case "merged":
          message = atomId ? `Merged into existing memory ${atomId}.` : "Merged into an existing memory.";
          break;
        case "review":
          message = `Held for review: ${reason ?? "the memory could not be resolved safely"}.`;
          break;
        case "rejected":
          message = "Rejected this memory: untrusted content is never stored.";
          break;
        default:
          message = atomId ? `Stored memory ${atomId}.` : "Stored memory.";
      }

      return {
        content: [{ type: "text" as const, text: message }],
        details: {
          stored,
          outcome,
          ...(atomId !== undefined ? { atomId } : {}),
          ...(reason !== undefined ? { reason } : {}),
          atomIds,
        },
      };
    },
  });
}

/** Build the `memory_forget` agent tool. */
export function createForgetTool(deps: WriteToolDeps) {
  return (context: ToolContextLike) => ({
    name: "memory_forget",
    label: "Memory forget",
    description:
      "Retire a stored memory by id so it stops appearing in recall; the fact stays in the audit ledger.",
    parameters: Type.Object({
      id: Type.String({ description: "The id of the memory to forget." }),
    }),
    outputSchema: Type.Object(
      {
        forgotten: Type.Boolean(),
        alreadyInactive: Type.Optional(Type.Boolean()),
        status: Type.Optional(
          Type.Union([Type.Literal("active"), Type.Literal("superseded"), Type.Literal("retired")]),
        ),
        atomId: Type.Optional(Type.String()),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: { id: string }) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError("memory_forget", scope.error);
      }
      if (!canWrite(context, scope.agentId)) {
        return toolError("memory_forget", "this turn may only read memory; writing requires an owner-private audience");
      }

      const backend = await deps.getBackend();
      const atom = await backend.atoms.getAtom(scope.agentId, params.id);
      // A missing id is a failed lookup, not a successful no-op: the agent
      // must learn that nothing was forgotten.
      if (!atom) {
        return toolError("memory_forget", `no memory with id ${params.id}`);
      }
      if (atom.status !== "active") {
        return {
          content: [{ type: "text" as const, text: `Memory ${atom.id} is already ${atom.status}.` }],
          details: { forgotten: false, alreadyInactive: true, status: atom.status },
        };
      }

      await backend.atoms.updateAtom({
        ...atom,
        status: "retired",
        updatedAt: nowIso(),
        revision: createRevision(),
      });
      await backend.journal.append({
        id: createRecordId(),
        agentId: scope.agentId,
        action: "retire",
        subjectId: atom.id,
        detail: `retired atom ${atom.id} on explicit request`,
        createdAt: nowIso(),
      });

      return {
        content: [{ type: "text" as const, text: `Forgot memory ${atom.id}.` }],
        details: { forgotten: true, atomId: atom.id },
      };
    },
  });
}
