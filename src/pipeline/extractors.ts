import type { Candidate, FactKind } from "../model/types.js";
import {
  classify,
  DEFAULT_TRIGGERS,
  extractCandidates,
  matchTriggers,
  scoreImportance,
  type ExtractOptions,
  type ExtractResult,
} from "./extract.js";
import { createRecordId, nowIso } from "../util/id.js";

/**
 * The seam for swapping the rule-based extractor for a model-backed one.
 *
 * Both implementations produce exactly the same `Candidate` shape, so the
 * promotion pipeline downstream does not know or care which one ran. That is
 * what makes the LLM extractor an *isomorphic replacement* rather than a
 * second, competing pipeline.
 *
 * The model is injected. This module never talks to a network, and it never
 * throws: an extraction failure yields no candidates, because losing one
 * fact is much better than losing the turn.
 */

/** A function that asks a model to complete a prompt. Injected by the host. */
export type LlmComplete = (params: {
  system: string;
  prompt: string;
}) => Promise<string>;

/** The extraction contract: raw text in, candidates out. */
export interface Extractor {
  /** Identifies the implementation: `"rule"` or `"llm"`. */
  readonly id: string;
  extract(text: string, options?: ExtractOptions): Promise<ExtractResult>;
}

const KINDS: readonly FactKind[] = ["Fact", "Preference", "Decision", "Task"];

/**
 * The rule-based extractor, adapted to the {@link Extractor} interface.
 *
 * It is the default implementation and the fallback for every other one.
 */
export function createRuleExtractor(): Extractor {
  return {
    id: "rule",
    async extract(text: string, options?: ExtractOptions): Promise<ExtractResult> {
      const agentId = options?.agentId ?? "";
      const now = options?.now ?? nowIso();
      return extractCandidates(
        [
          {
            id: createRecordId(),
            agentId,
            sessionKey: "",
            role: "user",
            text,
            createdAt: now,
          },
        ],
        { ...(options ?? { agentId }), agentId, now },
      );
    },
  };
}

/** Strip a markdown code fence that a model wrapped its answer in. */
function stripFence(answer: string): string {
  const trimmed = answer.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fence?.[1]?.trim() ?? trimmed;
}

/** The items a model answer may carry, in either accepted shape. */
function parseItems(answer: string): unknown[] {
  const parsed = JSON.parse(stripFence(answer)) as unknown;
  if (Array.isArray(parsed)) {
    return parsed;
  }
  if (typeof parsed === "object" && parsed !== null) {
    const items = (parsed as { items?: unknown }).items;
    if (Array.isArray(items)) {
      return items;
    }
  }
  throw new Error("the model answer is not a list of items");
}

/** Whether a value is one of the four fact kinds. */
function isFactKind(value: unknown): value is FactKind {
  return typeof value === "string" && (KINDS as readonly string[]).includes(value);
}

/**
 * An LLM-backed extractor.
 *
 * The model is asked for strict JSON: a list of `{ text, kind, triggers }`.
 * A malformed or unusable answer yields no candidates and no throw.
 */
export function createLlmExtractor(complete: LlmComplete): Extractor {
  return {
    id: "llm",
    async extract(text: string, options?: ExtractOptions): Promise<ExtractResult> {
      const agentId = options?.agentId ?? "";

      let answer: string;
      try {
        answer = await complete({
          system:
            "You extract durable facts from what the user said. " +
            "Answer with JSON only: an array of objects with the keys " +
            '"text" (the fact, written as a standalone sentence), ' +
            '"kind" (one of "Fact", "Preference", "Decision", "Task"), and ' +
            '"triggers" (an array of short trigger words). ' +
            "Answer with an empty array when there is nothing worth keeping. " +
            "No prose, no code fence.",
          prompt: `Extract the durable facts from the following text.\n\n${text}`,
        });
      } catch {
        // A model that is down must not take the turn down with it.
        return { candidates: [], rejected: [] };
      }

      let items: unknown[];
      try {
        items = parseItems(answer);
      } catch {
        return { candidates: [], rejected: [] };
      }

      const candidates: Candidate[] = [];
      for (const item of items) {
        if (typeof item !== "object" || item === null) continue;
        const record = item as { text?: unknown; kind?: unknown; triggers?: unknown };

        if (typeof record.text !== "string" || record.text.trim().length === 0) continue;
        const factText = record.text.trim();

        const kind = isFactKind(record.kind) ? record.kind : classify(factText);
        const triggers = Array.isArray(record.triggers)
          ? record.triggers.filter((entry): entry is string => typeof entry === "string")
          : matchTriggers(factText, DEFAULT_TRIGGERS);

        candidates.push({
          id: createRecordId(),
          // The caller knows which agent this belongs to; the extractor only
          // sees the text.
          agentId,
          text: factText,
          kind,
          evidence: [],
          aliases: [],
          triggers,
          importance: scoreImportance(factText, kind),
          // A model-derived fact is an agent-origin fact. It is never owner:
          // the owner is the one who said it.
          origin: "agent",
          state: "pending",
          createdAt: options?.now ?? nowIso(),
        });
      }

      return { candidates, rejected: [] };
    },
  };
}
