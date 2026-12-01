import type { AtomCard, Candidate } from "../model/types.js";
import type { MemoryBackend } from "../store/repositories.js";
import { buildAtom, type ReviewItem } from "./promote.js";
import { createRecordId, createRevision, nowIso } from "../util/id.js";

/** A function that asks a model to complete a prompt. Injected by the host. */
export type LlmComplete = (params: {
  system: string;
  prompt: string;
}) => Promise<string>;

/** What the model is asked to decide about one review item. */
export type DisambiguationInput = {
  /** The candidate that could not be resolved. */
  candidate: Candidate;
  /** The existing atoms it overlaps with. */
  conflicting: AtomCard[];
};

/** The model's answer. */
export type DisambiguationDecision = {
  /**
   * "same" — the candidate restates one of the atoms and should be merged into it;
   * "different" — it is a fact of its own and should be promoted alongside them;
   * "unclear" — the model cannot tell, so the item stays in the review queue.
   */
  verdict: "same" | "different" | "unclear";
  /** Index into `conflicting` the candidate restates. Only meaningful for "same". */
  conflictIndex?: number;
  /** One sentence explaining the verdict, for the audit ledger. */
  reason: string;
};

/** Resolves one ambiguous review item. */
export type Disambiguator = (input: DisambiguationInput) => Promise<DisambiguationDecision>;

/** The default disambiguator: always gives up, so review items stay in the queue. */
export const noopDisambiguator: Disambiguator = async () => ({
  verdict: "unclear",
  reason: "no disambiguator is configured",
});

const SYSTEM_PROMPT = [
  "You resolve ambiguity between a new memory candidate and existing memory atoms.",
  "Reply with JSON only. No prose, no markdown fences, no extra keys.",
  'The JSON object must have: "verdict" (one of "same", "different", "unclear"),',
  'optional "conflictIndex" (a 0-based integer into the listed conflicting atoms,',
  'required when and only when verdict is "same"), and "reason" (one short sentence).',
  'Use "same" only when the candidate restates one specific listed atom.',
  'Use "different" when the candidate is a separate fact that should be kept alongside them.',
  'Use "unclear" when you cannot tell.',
].join("\n");

type RawDecision = {
  verdict?: unknown;
  conflictIndex?: unknown;
  reason?: unknown;
};

function stripJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return match ? (match[1] ?? "").trim() : trimmed;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function genericReason(verdict: DisambiguationDecision["verdict"]): string {
  switch (verdict) {
    case "same":
      return "The verdict is \"same\": the candidate restates an existing atom.";
    case "different":
      return "The verdict is \"different\": the candidate is a separate fact.";
    default:
      return "The verdict is \"unclear\": the model could not decide.";
  }
}

function normalizeVerdict(value: unknown): DisambiguationDecision["verdict"] {
  return value === "same" || value === "different" || value === "unclear"
    ? value
    : "unclear";
}

/** A disambiguator backed by an injected model. */
export function createLlmDisambiguator(complete: LlmComplete): Disambiguator {
  return async (input: DisambiguationInput): Promise<DisambiguationDecision> => {
    const { candidate, conflicting } = input;

    const conflictLines = conflicting
      .map(
        (atom, index) =>
          `${index}. kind=${atom.kind}; text=${JSON.stringify(atom.text)}`,
      )
      .join("\n");

    const prompt = [
      `New candidate: kind=${candidate.kind}; text=${JSON.stringify(candidate.text)}`,
      "",
      "Conflicting existing atoms:",
      conflictLines.length > 0 ? conflictLines : "(none)",
      "",
      "Does the candidate restate one of the atoms (verdict \"same\", with conflictIndex),",
      "or is it a separate fact (verdict \"different\")?",
      "If you cannot tell, reply with verdict \"unclear\".",
    ].join("\n");

    let raw: string;
    try {
      // A single call: the host owns the model, this module owns only the prompt and parsing.
      raw = await complete({ system: SYSTEM_PROMPT, prompt });
    } catch (error) {
      return {
        verdict: "unclear",
        reason: `the disambiguator failed: ${errorMessage(error)}`,
      };
    }

    let parsed: unknown;
    try {
      // A model may resolve with a non-string; treat that as an unparseable answer.
      const text = typeof raw === "string" ? raw : String(raw);
      parsed = JSON.parse(stripJsonFence(text));
    } catch (error) {
      return {
        verdict: "unclear",
        reason: `the disambiguator failed to parse the model response: ${errorMessage(error)}`,
      };
    }

    const obj: RawDecision =
      typeof parsed === "object" && parsed !== null
        ? (parsed as RawDecision)
        : {};

    let verdict = normalizeVerdict(obj.verdict);
    let conflictIndex: number | undefined;

    const rawIndex = obj.conflictIndex;
    if (
      typeof rawIndex === "number" &&
      Number.isInteger(rawIndex) &&
      rawIndex >= 0 &&
      rawIndex < conflicting.length
    ) {
      conflictIndex = rawIndex;
    } else if (verdict === "same") {
      // "same" without a valid target cannot be acted on, so hold the item for
      // review. "different" stays actionable on its own and only loses the stray
      // index; garbage fields must not strand an otherwise usable verdict.
      verdict = "unclear";
    }

    const reason =
      typeof obj.reason === "string" && obj.reason.length > 0
        ? obj.reason
        : genericReason(verdict);

    const decision: DisambiguationDecision = { verdict, reason };
    if (conflictIndex !== undefined) {
      decision.conflictIndex = conflictIndex;
    }
    return decision;
  };
}

// ---------------------------------------------------------------------------
// Applying the decisions.
// ---------------------------------------------------------------------------

/** Options for {@link resolveReviewItems}. */
export type ResolveOptions = {
  agentId: string;
  /** Fixed timestamp for the whole batch. Defaults to now. */
  now?: string;
  /** Project keys stamped onto newly promoted atoms. */
  projectKeys?: string[];
};

/** What happened to one review item. */
export type ResolvedReview = {
  candidateId: string;
  verdict: "same" | "different" | "unclear";
  reason: string;
  /** The atom the candidate was merged into, or the atom it was promoted as. */
  atomId?: string;
};

/** The union of two id lists, keeping the first occurrence order. */
function union(a: readonly string[], b: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of [...a, ...b]) {
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

/**
 * Apply the model's decisions to the review queue.
 *
 * This is the only place where a model is allowed to change the store, and it
 * is deliberately narrow:
 *
 * - `"same"` merges the candidate into the atom the model pointed at. The
 *   existing fact keeps its identity; the candidate only adds evidence.
 * - `"different"` promotes the candidate as a fact of its own, alongside the
 *   atoms it overlapped.
 * - `"unclear"` changes nothing. The item stays in the review queue.
 *
 * Every decision is journalled, so a later reader can see *why* a fact was
 * merged or promoted.
 */
export async function resolveReviewItems(
  backend: MemoryBackend,
  review: ReviewItem[],
  disambiguator: Disambiguator,
  options: ResolveOptions,
): Promise<ResolvedReview[]> {
  const now = options.now ?? nowIso();
  const resolved: ResolvedReview[] = [];

  for (const item of review) {
    const conflicting = await Promise.all(
      item.conflictingAtomIds.map((id) => backend.atoms.getAtom(options.agentId, id)),
    );
    const atoms = conflicting.filter((atom): atom is AtomCard => atom !== null);

    const decision = await disambiguator({
      candidate: item.candidate,
      conflicting: atoms,
    });

    if (decision.verdict === "same" && decision.conflictIndex !== undefined) {
      const target = atoms[decision.conflictIndex];
      if (target) {
        await backend.atoms.updateAtom({
          ...target,
          evidence: union(target.evidence, item.candidate.evidence ?? []),
          aliases: union(target.aliases, item.candidate.aliases ?? []),
          triggers: union(target.triggers, item.candidate.triggers ?? []),
          updatedAt: now,
          revision: createRevision(),
        });
        await backend.atoms.updateCandidateState(
          options.agentId,
          item.candidate.id,
          "merged",
        );
        await backend.journal.append({
          id: createRecordId(),
          agentId: options.agentId,
          action: "merge",
          subjectId: target.id,
          detail: `merged candidate ${item.candidate.id} into atom ${target.id}: ${decision.reason}`,
          createdAt: now,
        });
        resolved.push({
          candidateId: item.candidate.id,
          verdict: "same",
          reason: decision.reason,
          atomId: target.id,
        });
        continue;
      }
    }

    if (decision.verdict === "different") {
      const atom = buildAtom(item.candidate, { agentId: options.agentId, projectKeys: options.projectKeys }, now);
      await backend.atoms.insertAtom(atom);
      await backend.atoms.updateCandidateState(options.agentId, item.candidate.id, "promoted");
      await backend.journal.append({
        id: createRecordId(),
        agentId: options.agentId,
        action: "promote",
        subjectId: atom.id,
        detail: `promoted candidate ${item.candidate.id} after disambiguation: ${decision.reason}`,
        createdAt: now,
      });
      resolved.push({
        candidateId: item.candidate.id,
        verdict: "different",
        reason: decision.reason,
        atomId: atom.id,
      });
      continue;
    }

    resolved.push({
      candidateId: item.candidate.id,
      verdict: "unclear",
      reason: decision.reason,
    });
  }

  return resolved;
}
