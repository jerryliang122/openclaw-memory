import { Type } from "typebox";

import type { JerryMemoryConfig } from "../config.js";
import type { DiaryEntry, DiarySource, MemoryOrigin } from "../model/types.js";
import { scoreDiaryEntries } from "../recall/diary-score.js";
import type { DiaryListOptions, MemoryBackend } from "../store/repositories.js";
import { ProvenanceRejectionError } from "../store/provenance.js";
import { createRecordId, localDate, nowIso } from "../util/id.js";
import { TOOL_NAMES } from "./names.js";
import { canWrite, resolveToolScope, toolError, type ToolContextLike } from "./scope.js";

export type DiaryToolDeps = {
  config: JerryMemoryConfig;
  getBackend: () => Promise<MemoryBackend>;
};

/**
 * The tool context, plus one optional field.
 *
 * The host may inject the local date ("today") into the richer tool context.
 * `ToolContextLike` is deliberately minimal (it only declares the fields the
 * shared tools read), so the diary tools declare the one extra field they use
 * here instead of widening the shared scope type.
 *
 * The current SDK does **not** inject that field, so it is an override hook,
 * not a dependency: without it the tool falls back to the machine's local
 * calendar.
 */
type DiaryToolContext = ToolContextLike & { today?: string };

/** One directory line's text budget, matching `recall/render.ts`. */
const MAX_TEXT_CHARS = 80;
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

type AppendParams = {
  text: string;
  date?: string;
  /**
   * The schema advertises only `owner` / `agent`, but the runtime forwards
   * whatever tier arrived so the repository's provenance gate stays the one
   * and only gate (no redundant pre-check at the tool layer).
   */
  origin?: MemoryOrigin;
  source?: DiarySource;
  evidence?: string[];
};

type ReadParams = {
  dateFrom?: string;
  dateTo?: string;
  order?: "asc" | "desc";
  limit?: number;
  /** When non-empty, return the full bodies of these ids instead of a directory. */
  ids?: string[];
  /** Semantic search over the diary index; scored by the forgetting curve. */
  query?: string;
};

type DiaryEntryView = {
  id: string;
  date: string;
  source: DiarySource;
  origin: MemoryOrigin;
  text: string;
};

/** Shorten a string, marking the cut with an ellipsis. */
function truncate(text: string, max: number): string {
  if (max <= 1) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

/** One directory line: date, id, source, origin, and a short hint of the text.
 *
 * Query mode adds the score so the ordering is explainable; browse mode omits
 * it. The `MAX_TEXT_CHARS` cut is identical in both modes.
 */
function indexLine(entry: DiaryEntry, score?: number): string {
  const scorePart = score === undefined ? "" : `, score: ${score.toFixed(2)}`;
  return `- ${entry.date} (id: ${entry.id}, source: ${entry.source}, origin: ${entry.origin}${scorePart}) ${truncate(entry.text, MAX_TEXT_CHARS)}`;
}

/** Full bodies, one paragraph per entry. */
function renderBodies(entries: DiaryEntry[]): string {
  return entries
    .map(
      (entry) =>
        `[${entry.date}] (id: ${entry.id}, source: ${entry.source}, origin: ${entry.origin})\n${entry.text}`,
    )
    .join("\n\n");
}

/** Structured view of an entry; `text` is truncated in the cheap index view. */
function viewOf(entry: DiaryEntry, full: boolean): DiaryEntryView {
  return {
    id: entry.id,
    date: entry.date,
    source: entry.source,
    origin: entry.origin,
    text: full ? entry.text : truncate(entry.text, MAX_TEXT_CHARS),
  };
}

/** Build the `memory_diary_append` agent tool. */
export function createDiaryAppendTool(deps: DiaryToolDeps) {
  return (context: DiaryToolContext) => ({
    name: TOOL_NAMES.diaryAppend,
    label: "Memory diary append",
    description:
      "Append one dated, narrative diary entry — a story of a day, kept parallel to (not part of) the fact tree. The date defaults to the host-injected today.",
    parameters: Type.Object({
      text: Type.String({ description: "The narrative text of the diary entry." }),
      date: Type.Optional(
        Type.String({
          description:
            "Local date the entry belongs to, YYYY-MM-DD. Defaults to the machine's local calendar date.",
        }),
      ),
      origin: Type.Optional(
        Type.Union([Type.Literal("owner"), Type.Literal("agent")], {
          description: "Provenance tier of the entry; defaults to owner.",
        }),
      ),
      source: Type.Optional(
        Type.Union([Type.Literal("flush"), Type.Literal("manual")], {
          description: "How the entry came to be; defaults to manual.",
        }),
      ),
      evidence: Type.Optional(
        Type.Array(Type.String(), { description: "RawEvent ids backing this entry, when known." }),
      ),
    }),
    outputSchema: Type.Object(
      {
        appended: Type.Boolean(),
        id: Type.String(),
        date: Type.String(),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: AppendParams) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError(TOOL_NAMES.diaryAppend, scope.error);
      }
      if (!canWrite(context, scope.agentId)) {
        return toolError(
          TOOL_NAMES.diaryAppend,
          "this turn may only read memory; writing requires an owner-private audience",
        );
      }

      const text = params.text.trim();
      if (text.length === 0) {
        return toolError(TOOL_NAMES.diaryAppend, "text is empty");
      }
      if (text.length > deps.config.maxRecordChars) {
        return toolError(
          TOOL_NAMES.diaryAppend,
          `text is ${text.length} characters, above the ${deps.config.maxRecordChars} limit`,
        );
      }

      // The date is never parsed or timezone-shifted here: whatever arrives is
      // passed through to the store unchanged. Precedence is explicit date,
      // then a host-injected today, then the machine's local calendar. The
      // last one is the only default that can always succeed — the host does
      // not currently inject a date, and a diary tool that refuses to write
      // without one would simply never be used.
      const date = params.date ?? context.today ?? localDate();
      if (date.length === 0) {
        return toolError(TOOL_NAMES.diaryAppend, "date is empty");
      }

      const now = nowIso();
      const entry: DiaryEntry = {
        id: createRecordId(),
        agentId: scope.agentId,
        date,
        text,
        origin: params.origin ?? "owner",
        source: params.source ?? "manual",
        evidence: params.evidence ?? [],
        createdAt: now,
        updatedAt: now,
      };

      const backend = await deps.getBackend();
      // The repository owns the provenance gate (assertPersistable). The tool
      // does not pre-check origin; it only translates a rejection into the
      // uniform, non-throwing tool-error shape.
      try {
        await backend.diary.insert(entry);
      } catch (error) {
        if (error instanceof ProvenanceRejectionError) {
          return toolError(TOOL_NAMES.diaryAppend, error.message);
        }
        throw error;
      }

      return {
        content: [{ type: "text" as const, text: `Appended diary entry ${entry.id} for ${entry.date}.` }],
        details: { appended: true, id: entry.id, date: entry.date },
      };
    },
  });
}

/** Build the `memory_diary_read` agent tool. */
export function createDiaryReadTool(deps: DiaryToolDeps) {
  return (context: DiaryToolContext) => ({
    name: TOOL_NAMES.diaryRead,
    label: "Memory diary read",
    description:
      "Read diary entries. With ids, return their full bodies; with a query, show a score-ranked index-first directory (semantic search with a 30-day forgetting curve); otherwise show the date-ordered directory. dateFrom/dateTo browse a date range and never apply the forgetting curve.",
    parameters: Type.Object({
      dateFrom: Type.Optional(
        Type.String({ description: "Inclusive lower bound on date, YYYY-MM-DD." }),
      ),
      dateTo: Type.Optional(
        Type.String({ description: "Inclusive upper bound on date, YYYY-MM-DD." }),
      ),
      order: Type.Optional(
        Type.Union([Type.Literal("asc"), Type.Literal("desc")], {
          description: "Sort direction; defaults to desc (a diary is read backwards).",
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "Maximum number of index lines; defaults to 50, capped at 200.",
          minimum: 1,
          maximum: 200,
        }),
      ),
      ids: Type.Optional(
        Type.Array(Type.String(), {
          description: "Ids from a directory; when present, return their full bodies instead of a directory. Takes precedence over query.",
        }),
      ),
      query: Type.Optional(
        Type.String({
          description:
            "Semantic search over the diary index, ranked by a 30-day forgetting curve. dateFrom/dateTo restrict which days are searched; entries inside the range are still ranked by the curve.",
        }),
      ),
    }),
    outputSchema: Type.Object(
      {
        view: Type.Union([Type.Literal("index"), Type.Literal("bodies")]),
        entries: Type.Array(
          Type.Object({
            id: Type.String(),
            date: Type.String(),
            source: Type.String(),
            origin: Type.String(),
            text: Type.String(),
          }),
        ),
        total: Type.Number(),
        missing: Type.Array(Type.String()),
        /** id -> score, populated in query mode; empty otherwise. */
        scores: Type.Record(Type.String(), Type.Number()),
      },
      { additionalProperties: false },
    ),
    async execute(_id: string, params: ReadParams) {
      const scope = resolveToolScope(context);
      if ("error" in scope) {
        return toolError(TOOL_NAMES.diaryRead, scope.error);
      }

      const backend = await deps.getBackend();
      const ids = params.ids ?? [];
      // One clipped limit for every branch, applied before matchDiary so the
      // store never returns more rows than we intend to rank.
      const limit = Math.max(1, Math.min(params.limit ?? DEFAULT_LIMIT, MAX_LIMIT));

      // Design (a): one read entry point. `ids` non-empty means "I picked
      // lines from the directory" — return just those bodies, and name any id
      // that did not resolve (including ids owned by another agent) instead of
      // quietly dropping it.
      if (ids.length > 0) {
        const entries: DiaryEntry[] = [];
        const missing: string[] = [];
        for (const id of ids) {
          const entry = await backend.diary.get(scope.agentId, id);
          if (entry) {
            entries.push(entry);
          } else {
            missing.push(id);
          }
        }
        const body =
          entries.length > 0 ? renderBodies(entries) : "No diary entries found for those ids.";
        const note = missing.length > 0 ? `\n\nMissing: ${missing.join(", ")}` : "";
        return {
          content: [{ type: "text" as const, text: `${body}${note}` }],
          details: {
            view: "bodies" as const,
            entries: entries.map((entry) => viewOf(entry, true)),
            total: entries.length,
            missing,
            scores: {},
          },
        };
      }

      // Design (b): a query is an explicit semantic search over the diary
      // index. `ids` above wins over it; a query wins over plain browsing.
      const query = params.query?.trim() ?? "";
      if (query.length > 0) {
        // The limit is applied **after** scoring, never before.
        //
        // The forgetting curve reorders the results: an old entry with a
        // perfect BM25 can score below a fresh entry with a slightly worse
        // one. Clipping by BM25 first would drop exactly the fresh entries
        // the curve promotes — so the whole match set comes back, gets
        // scored, and only then is it cut to the limit.
        //
        // There is deliberately no minScore cutoff: an old but explicitly
        // matched entry stays in the result set, just ordered last (forgetting
        // is an ordering, not "not found").
        const matches = await backend.diary.matchDiary(scope.agentId, query, {
          ...(params.dateFrom ? { dateFrom: params.dateFrom } : {}),
          ...(params.dateTo ? { dateTo: params.dateTo } : {}),
        });
        const resolved = new Map<string, DiaryEntry>();
        for (const match of matches) {
          if (resolved.has(match.entryId)) {
            continue;
          }
          const entry = await backend.diary.get(scope.agentId, match.entryId);
          if (entry) {
            resolved.set(entry.id, entry);
          }
        }
        const scored = scoreDiaryEntries(matches, resolved, { query, today: context.today });
        const scores: Record<string, number> = {};
        const hits = scored.slice(0, limit);
        for (const hit of hits) {
          scores[hit.entry.id] = hit.score;
        }
        const text =
          hits.length > 0
            ? hits.map((hit) => indexLine(hit.entry, hit.score)).join("\n")
            : "No diary entries matched that query.";
        return {
          content: [{ type: "text" as const, text }],
          details: {
            view: "index" as const,
            entries: hits.map((hit) => viewOf(hit.entry, false)),
            total: hits.length,
            missing: [],
            scores,
          },
        };
      }

      // No ids and no query: index-first directory. The date range and order
      // are passed through to the repository unchanged — this explicit browse
      // never goes through the forgetting curve.
      const options: DiaryListOptions = {
        order: params.order ?? "desc",
        limit,
        ...(params.dateFrom ? { dateFrom: params.dateFrom } : {}),
        ...(params.dateTo ? { dateTo: params.dateTo } : {}),
      };
      const entries = await backend.diary.list(scope.agentId, options);

      if (entries.length === 0) {
        return {
          content: [{ type: "text" as const, text: "No diary entries are stored for this agent yet." }],
          details: {
            view: "index" as const,
            entries: [],
            total: 0,
            missing: [],
            scores: {},
          },
        };
      }

      return {
        content: [{ type: "text" as const, text: entries.map((entry) => indexLine(entry)).join("\n") }],
        details: {
          view: "index" as const,
          entries: entries.map((entry) => viewOf(entry, false)),
          total: entries.length,
          missing: [],
          scores: {},
        },
      };
    },
  });
}
