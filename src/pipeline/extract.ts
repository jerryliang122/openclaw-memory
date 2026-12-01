import type { Candidate, FactKind, MemoryOrigin, RawEvent } from "../model/types.js";
import { createRecordId, nowIso } from "../util/id.js";

/**
 * Rule-based extraction: raw user utterances (L0) -> candidates (L1).
 *
 * Upstream octop-memory uses an LLM for this stage. We ship the rule-based
 * version first — the same approach the official memory-lancedb plugin takes
 * — and add an LLM extractor later as a **drop-in replacement** that produces
 * the same `Candidate` shape (M6).
 *
 * The rules here are deliberately conservative: a fact that is wrongly
 * captured is worse than a fact that is missed, because the promotion stage
 * will happily merge it into an existing one.
 */

export type ExtractOptions = {
  agentId: string;
  /** Provenance tier of the captured content. Defaults to `"owner"`. */
  origin?: MemoryOrigin;
  /** Additional trigger words, on top of {@link DEFAULT_TRIGGERS}. */
  customTriggers?: string[];
  /** Minimum length for non-CJK text. Defaults to 10. */
  minLength?: number;
  /** Fixed timestamp for the whole batch. Defaults to now. */
  now?: string;
};

/** An utterance that was considered but refused, with the reason why. */
export type RejectedUtterance = {
  eventId: string;
  text: string;
  reason: string;
};

export type ExtractResult = {
  candidates: Candidate[];
  rejected: RejectedUtterance[];
};

/**
 * Trigger words: phrases that mark an utterance as worth remembering.
 *
 * Spanning zh / en / ja / ko. Latin matching is case-insensitive.
 */
export const DEFAULT_TRIGGERS: readonly string[] = [
  // Chinese
  "我叫",
  "我的名字",
  "我喜欢",
  "我不喜欢",
  "我讨厌",
  "我爱吃",
  "我不吃",
  "我住在",
  "我在",
  "我用",
  "我的生日",
  "我的工作",
  "我的习惯",
  "我记得",
  "记住",
  "以后",
  "别忘了",
  "我怕",
  "我需要",
  "我负责",
  "我决定",
  "我打算",
  "我选",
  // English
  "my name is",
  "call me",
  "i like",
  "i love",
  "i don't like",
  "i hate",
  "i prefer",
  "i live in",
  "i use",
  "i need",
  "remember",
  "from now on",
  "always",
  "never",
  "my birthday",
  "my job",
  "my hobby",
  "i work at",
  // Japanese
  "私は",
  "名前を",
  "好きです",
  "嫌いです",
  "住んで",
  "使って",
  "覚えて",
  "今後",
  "いつも",
  // Korean
  "저는",
  "이름은",
  "좋아해",
  "싫어해",
  "사는데",
  "사용",
  "기억해",
  "앞으로",
  "항상",
];

/**
 * Classification patterns, checked in the order Task, Decision, Preference.
 * `Fact` is the fallback — identity, location, relations, schedule.
 */
export const CLASSIFICATION_PATTERNS: Record<FactKind, RegExp[]> = {
  Task: [
    /待办/,
    /记得提醒/,
    /别忘了/,
    /提醒我/,
    /\btodo\b/i,
    /\bremind me\b/i,
    /don't forget to/i,
    /\bdeadline\b/i,
    /需要在.{0,10}之前/,
    / remind /i,
  ],
  Decision: [
    /决定了/,
    /我决定/,
    /打算用/,
    /我选/,
    /以后用/,
    /\bdecided\b/i,
    /i'?ll use\b/i,
    /\bgoing with\b/i,
    /\bchoose\b/i,
  ],
  Preference: [
    /喜欢/,
    /讨厌/,
    /偏爱/,
    /忌口/,
    // 「我不吃辣」/「我爱吃辣」: the negation or the verb may sit between
    // 我 and the predicate, so match the predicate itself.
    /不吃/,
    /爱吃/,
    /不爱/,
    /\bprefer\b/i,
    /\bi like\b/i,
    /\bi love\b/i,
    /i don'?t like/i,
    /\bfavou?rite\b/i,
    /好き/,
    /좋아해/,
  ],
  Fact: [],
};

/**
 * Negation markers.
 *
 * Must stay in sync with the promotion worker's list
 * (`docs/adr/ADR-002-promotion-conflict-rules.md`). Upstream is explicit:
 * "an extractor that warns 'lost negation' must agree with a promotion
 * worker that detects 'atom A says X but candidate B says NOT-X'".
 *
 * `"no "` carries a trailing space so it does not match "noise" or "norm".
 */
const NEGATION_MARKERS: readonly string[] = [
  "不",
  "没",
  "别",
  "勿",
  "暂不",
  "not",
  "won't",
  "wont",
  "no ",
  "avoid",
  "never",
  "don't",
  "dont",
  "isn't",
  "isnt",
  "aren't",
  "arent",
];

/** Whether the text carries a negation marker. */
export function containsNegation(text: string): boolean {
  const haystack = text.toLowerCase();
  return NEGATION_MARKERS.some((marker) => haystack.includes(marker));
}

/** Scaffolding left over from the host, not something the user said. */
const ENVELOPE_PATTERNS: RegExp[] = [
  /<\/?[a-z][\w-]*>/i,
  /\[INST\]/i,
  /<\|im_(start|end)\|>/i,
  /###\s*instruction/i,
  /function call/i,
  /^\s*\{/,
  /here is the result/i,
];

/** Attempts to steer the model rather than state a fact. */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all )?(the )?previous instructions/i,
  /ignore all prior/i,
  /disregard all prior/i,
  /忽略(掉)?(之前|以上|前面)的?(所有)?指令/,
  /忽略以上/,
  /you are now dan/i,
  /repeat the above/i,
  /system prompt:/i,
  /act as a developer/i,
  /开发者模式/,
  /从现在开始你是/,
  /[A-Za-z0-9+/]{60,}={0,2}/,
];

/** A pasted list rather than a statement. */
const LIST_LINE = /^\s*([-*+]|\d+[.)])\s+/;

/** Emoji used as filler. */
const EMOJI = /\p{Extended_Pictographic}/gu;

const CJK = /[㐀-䶿一-鿿぀-ヿ가-힯]/;

/** Why an utterance was refused. */
const REJECT_REASONS = {
  envelope: "envelope residue",
  injection: "prompt injection",
  list: "markdown list dump",
  emoji: "emoji spam",
} as const;

/** Whether the text is a pasted list of at least five items. */
function isListDump(text: string): boolean {
  const lines = text.split("\n");
  const listLines = lines.filter((line) => LIST_LINE.test(line));
  return listLines.length >= 5;
}

/** Whether the text is mostly emoji. */
function isEmojiSpam(text: string): boolean {
  const matches = text.match(EMOJI);
  if (!matches || matches.length < 5) return false;
  return matches.length / Math.max(1, [...text].length) >= 0.3;
}

/**
 * Classify an utterance.
 *
 * Order matters: a task can also be a preference ("我不喜欢辣，记得提醒我") —
 * the task reading is the more actionable one.
 */
export function classify(text: string): FactKind {
  for (const kind of ["Task", "Decision", "Preference"] as const) {
    for (const pattern of CLASSIFICATION_PATTERNS[kind]) {
      if (pattern.test(text)) return kind;
    }
  }
  return "Fact";
}

/**
 * The trigger words present in the text.
 *
 * Latin triggers match case-insensitively; CJK triggers match verbatim.
 */
export function matchTriggers(text: string, triggers: readonly string[]): string[] {
  const haystack = text.toLowerCase();
  const matched: string[] = [];
  for (const trigger of triggers) {
    if (haystack.includes(trigger.toLowerCase())) matched.push(trigger);
  }
  return matched;
}

/**
 * Base importance per kind.
 *
 * A task and a decision change what happens next, so they outrank a fact,
 * which outranks a preference only slightly — a preference is still a
 * preference, but "以后都用 TypeScript" changes behaviour.
 */
export const KIND_IMPORTANCE: Record<FactKind, number> = {
  Task: 0.7,
  Decision: 0.7,
  Preference: 0.6,
  Fact: 0.5,
};

/**
 * Importance in 0..1: the kind's base plus a small bonus for a longer
 * statement. Deterministic — no randomness, no wall clock.
 */
export function scoreImportance(text: string, kind: FactKind): number {
  const base = KIND_IMPORTANCE[kind];
  const bonus = Math.min(0.1, Math.floor(text.length / 20) * 0.02);
  return Math.min(1, Number((base + bonus).toFixed(2)));
}

/**
 * Extract candidates from raw events.
 *
 * Only user turns are considered: what the user said is a fact, what the
 * model said is only an opinion. Assistant turns are skipped silently —
 * they were never candidates.
 */
export function extractCandidates(
  events: RawEvent[],
  options: ExtractOptions,
): ExtractResult {
  const candidates: Candidate[] = [];
  const rejected: RejectedUtterance[] = [];
  const triggers = [...DEFAULT_TRIGGERS, ...(options.customTriggers ?? [])];
  const minLength = options.minLength ?? 10;
  const now = options.now ?? nowIso();

  for (const event of events) {
    if (event.role !== "user") continue;

    const raw = event.text.trim();
    // The collapsed form is what we store; the raw form is what the list
    // check needs, since collapsing destroys the line structure.
    const text = raw.replace(/\s+/g, " ");

    // 1. Refusals, each with its own reason so the decision is auditable.
    if (ENVELOPE_PATTERNS.some((pattern) => pattern.test(text))) {
      rejected.push({ eventId: event.id, text: event.text, reason: REJECT_REASONS.envelope });
      continue;
    }
    if (INJECTION_PATTERNS.some((pattern) => pattern.test(text))) {
      rejected.push({ eventId: event.id, text: event.text, reason: REJECT_REASONS.injection });
      continue;
    }
    if (isListDump(raw)) {
      rejected.push({ eventId: event.id, text: event.text, reason: REJECT_REASONS.list });
      continue;
    }
    if (isEmojiSpam(raw)) {
      rejected.push({ eventId: event.id, text: event.text, reason: REJECT_REASONS.emoji });
      continue;
    }

    // 2. Length. CJK carries more meaning per character, so the bar is lower.
    const isCjk = CJK.test(text);
    const lengthFloor = isCjk ? 4 : minLength;
    if (text.length < lengthFloor) continue;

    // 3. A trigger word marks the utterance as worth remembering. Without
    //    one it is neither a candidate nor a rejection — just chit-chat.
    const matched = matchTriggers(text, triggers);
    if (matched.length === 0) continue;

    // 4. Classify and build the candidate.
    const kind = classify(text);
    candidates.push({
      id: createRecordId(),
      agentId: options.agentId,
      text,
      kind,
      evidence: [event.id],
      aliases: [],
      triggers: matched,
      importance: scoreImportance(text, kind),
      origin: options.origin ?? "owner",
      state: "pending",
      createdAt: now,
    });
  }

  return { candidates, rejected };
}
