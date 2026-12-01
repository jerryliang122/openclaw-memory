import type { AtomCard, Candidate, FactKind, JournalEntry } from "../model/types.js";
import type { MemoryBackend } from "../store/repositories.js";
import { createRecordId, createRevision, nowIso } from "../util/id.js";

/**
 * Promotion: candidate (L1) -> atom (L2), with the audit ledger (L4).
 *
 * The rules here are fixed by `docs/adr/ADR-002-promotion-conflict-rules.md`
 * and follow upstream octop-memory's promotion worker:
 *
 * - **Dedup** by exact normalized assertion signature, not by a similarity
 *   threshold. A threshold would call 「leo 不吃辣」 and 「leo 不吃香菜」
 *   similar and wrongly merge two facts that coexist.
 * - **Conflict** only when the negation polarity flips AND the two texts
 *   share enough meaningful content. Upstream is deliberately conservative:
 *   "we'd rather miss a true conflict than flag two unrelated atoms."
 * - Anything ambiguous goes to `review` instead of being resolved silently.
 */

export type PromoteOptions = {
  agentId: string;
  /** Fixed timestamp for the whole batch. Defaults to now. */
  now?: string;
  /** Project keys stamped onto newly created atoms. */
  projectKeys?: string[];
};

/** A candidate that could not be safely resolved and needs a human (or M6 LLM). */
export type ReviewItem = {
  candidate: Candidate;
  reason: string;
  conflictingAtomIds: string[];
};

export type PromoteResult = {
  /** Newly created atoms. */
  promoted: AtomCard[];
  /** Atoms that absorbed a duplicate candidate. */
  merged: AtomCard[];
  /** Atoms that were replaced by a newer fact. */
  superseded: AtomCard[];
  /** Candidates held back for review. */
  review: ReviewItem[];
  /** Candidates refused outright (untrusted provenance). */
  rejected: Candidate[];
};

/**
 * Negation markers.
 *
 * Kept in sync with the upstream extractor on purpose: an extractor that warns
 * "lost negation" must agree with the promotion worker that detects
 * "atom A says X but candidate B says NOT-X". See ADR-002.
 *
 * `"no "` carries a trailing space so it does not match "noise" or "norm".
 */
const NEGATION_TOKENS = [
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
] as const;

/** English function words that carry no topical signal. */
const ENGLISH_STOP_WORDS = new Set([
  "the", "a", "an", "is", "are", "was", "were", "be", "to", "of", "for",
  "and", "or", "but", "in", "on", "at", "by", "with", "i", "you", "he",
  "she", "we", "they", "it", "this", "that", "these", "those",
]);

/** Chinese function words that carry no topical signal. */
const CHINESE_STOP_WORDS = new Set([
  "的", "了", "是", "在", "我", "你", "他", "她", "我们", "他们", "和", "与",
  "或", "也", "都", "就", "要", "把", "对", "用", "被", "让", "给",
]);

/** Punctuation stripped from the edges of a normalized assertion. */
const EDGE_PUNCTUATION = ".,;:!?\"'()[]{}<>。，、；：！？「」『』（）【】";

/** Kinds that are append-only: a new task or decision never cancels an old one. */
const APPEND_ONLY_KINDS: ReadonlySet<FactKind> = new Set<FactKind>(["Task", "Decision"]);

/**
 * Normalize an assertion for comparison: lowercase, collapse whitespace, and
 * strip edge punctuation. 「  Jerry   不吃辣。 」 becomes 「jerry 不吃辣」.
 */
export function normalizeAssertion(text: string): string {
  return text
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^[.,;:!?"'()[\]{}<>。，、；：！？「」『』（）【】]+/, "")
    .replace(/[.,;:!?"'()[\]{}<>。，、；：！？「」『』（）【】]+$/, "")
    .trim();
}

/** True when the text carries a negation marker. */
export function hasNegation(text: string): boolean {
  const haystack = text.toLowerCase();
  return NEGATION_TOKENS.some((token) => haystack.includes(token));
}

/**
 * Topical tokens of a text: ASCII words plus individual CJK ideographs, with
 * function words removed.
 *
 * Not a real tokenizer — a cheap filter so that two sentences about the same
 * topic can be recognized without pulling in a segmentation library.
 */
export function contentTokens(text: string): Set<string> {
  const normalized = normalizeAssertion(text);
  const tokens = new Set<string>();

  for (const word of normalized.split(" ")) {
    if (!word) continue;
    const cleaned = word.replace(/^[.,;:!?"'()[\]{}<>]+/, "").replace(/[.,;:!?"'()[\]{}<>]+$/, "");
    if (cleaned && !ENGLISH_STOP_WORDS.has(cleaned)) {
      tokens.add(cleaned);
    }
  }

  for (const char of normalized) {
    if (char >= "\u4e00" && char <= "\u9fff" && !CHINESE_STOP_WORDS.has(char)) {
      tokens.add(char);
    }
  }

  return tokens;
}

/**
 * Do two assertions discuss the same topic?
 *
 * Conservative: we would rather miss a true conflict than flag two
 * unrelated atoms. Three shared content tokens is the bar.
 */
export function sharesMeaningfulOverlap(a: string, b: string, minOverlap = 3): boolean {
  const left = contentTokens(a);
  const right = contentTokens(b);
  let shared = 0;
  for (const token of left) {
    if (right.has(token)) shared += 1;
    if (shared >= minOverlap) return true;
  }
  return false;
}

/**
 * Do two assertions share a subject prefix?
 *
 * "Subject prefix" is the part of the assertion that names *what* is being
 * talked about, as opposed to the value it carries. 「我住杭州」and「我住上海」
 * share the subject 「我住」and differ only in the value; 「我住杭州」and
 * 「我喜欢杭州的秋天」share only 「我」, so they are different subjects.
 *
 * The bar is two CJK characters or two latin words. A single character or
 * word is too weak — 「我」appears in almost every Chinese sentence, and
 * 「the」in every English one.
 *
 * Used to tell a *slot* attribute (one current value) from a *set* attribute
 * (many true values at once).
 */
export function sharesSubjectPrefix(a: string, b: string): boolean {
  const left = normalizeAssertion(a);
  const right = normalizeAssertion(b);
  if (!left || !right) return false;

  // Latin: compare word by word.
  const leftWords = left.split(" ").filter(Boolean);
  const rightWords = right.split(" ").filter(Boolean);
  let sharedWords = 0;
  while (
    sharedWords < leftWords.length &&
    sharedWords < rightWords.length &&
    leftWords[sharedWords] === rightWords[sharedWords]
  ) {
    sharedWords += 1;
  }
  if (sharedWords >= 2) return true;

  // CJK: compare the character sequence, two characters is the bar.
  const cjk = (text: string): string[] => [...text].filter((char) => char >= "\u4e00" && char <= "\u9fff");
  const leftCjk = cjk(left);
  const rightCjk = cjk(right);
  let sharedChars = 0;
  while (
    sharedChars < leftCjk.length &&
    sharedChars < rightCjk.length &&
    leftCjk[sharedChars] === rightCjk[sharedChars]
  ) {
    sharedChars += 1;
  }
  return sharedChars >= 2;
}

/** Unique union preserving order. */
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

/** Build the atom a promoted candidate becomes. */
export function buildAtom(
  candidate: Candidate,
  options: PromoteOptions,
  now: string,
  supersedes?: string,
): AtomCard {
  const atom: AtomCard = {
    id: createRecordId(),
    agentId: options.agentId,
    text: candidate.text,
    kind: candidate.kind,
    origin: candidate.origin,
    importance: candidate.importance ?? 0.5,
    aliases: candidate.aliases ?? [],
    triggers: candidate.triggers ?? [],
    projectKeys: options.projectKeys ?? [],
    status: "active",
    evidence: candidate.evidence ?? [],
    revision: createRevision(),
    createdAt: now,
    updatedAt: now,
  };
  if (supersedes !== undefined) atom.supersedes = supersedes;
  return atom;
}

/**
 * Record the candidate's final state.
 *
 * A candidate may not be in the store yet (the caller hands us candidates
 * directly), so insert it first when needed — otherwise the state change
 * would silently do nothing.
 */
async function markCandidate(
  backend: MemoryBackend,
  candidate: Candidate,
  state: "promoted" | "merged" | "dropped",
): Promise<void> {
  const existing = await backend.atoms.getCandidate(candidate.agentId, candidate.id);
  if (!existing) {
    await backend.atoms.insertCandidate({ ...candidate, state });
    return;
  }
  await backend.atoms.updateCandidateState(candidate.agentId, candidate.id, state);
}

/** Append one audit-ledger entry. */
async function journal(
  backend: MemoryBackend,
  options: PromoteOptions,
  action: JournalEntry["action"],
  subjectId: string,
  detail: string,
  now: string,
): Promise<void> {
  await backend.journal.append({
    id: createRecordId(),
    agentId: options.agentId,
    action,
    subjectId,
    detail,
    createdAt: now,
  });
}

/**
 * Promote candidates into atoms.
 *
 * Each candidate takes exactly one path: rejected (untrusted), merged
 * (duplicate), superseded (the fact was corrected), review (ambiguous), or
 * promoted (a new fact).
 */
export async function promoteCandidates(
  backend: MemoryBackend,
  candidates: Candidate[],
  options: PromoteOptions,
): Promise<PromoteResult> {
  const result: PromoteResult = {
    promoted: [],
    merged: [],
    superseded: [],
    review: [],
    rejected: [],
  };
  const now = options.now ?? nowIso();

  for (const candidate of candidates) {
    // 1. Untrusted content never becomes a fact. It is also never written to
    //    the store: the provenance gate rejects it at the storage boundary.
    if (candidate.origin === "untrusted") {
      result.rejected.push(candidate);
      await journal(
        backend,
        options,
        "reject",
        candidate.id,
        `rejected untrusted candidate ${candidate.id}: content from an untrusted origin is never persisted`,
        now,
      );
      continue;
    }

    const activeAtoms = await backend.atoms.listAtoms(options.agentId, { status: "active" });
    const sameKind = activeAtoms.filter((atom) => atom.kind === candidate.kind);
    const otherKind = activeAtoms.filter((atom) => atom.kind !== candidate.kind);

    const normCandidate = normalizeAssertion(candidate.text);
    const appendOnly = APPEND_ONLY_KINDS.has(candidate.kind);

    // 2. Dedup: exact normalized signature match against the atom text or
    //    one of its aliases.
    const duplicate = sameKind.find((atom) => {
      if (normCandidate === normalizeAssertion(atom.text)) return true;
      return atom.aliases.some((alias) => normCandidate === normalizeAssertion(alias));
    });

    if (duplicate) {
      const enriched: AtomCard = {
        ...duplicate,
        evidence: union(duplicate.evidence, candidate.evidence ?? []),
        aliases: union(duplicate.aliases, candidate.aliases ?? []),
        triggers: union(duplicate.triggers, candidate.triggers ?? []),
        updatedAt: now,
        revision: createRevision(),
      };
      await backend.atoms.updateAtom(enriched);
      await markCandidate(backend, candidate, "merged");
      await journal(
        backend,
        options,
        "merge",
        duplicate.id,
        `merged candidate ${candidate.id} into atom ${duplicate.id}`,
        now,
      );
      result.merged.push(enriched);
      continue;
    }

    // 3. Conflict: negation polarity flipped on the same topic.
    const newNegation = hasNegation(candidate.text);
    const conflicting = appendOnly
      ? []
      : sameKind.filter(
          (atom) => hasNegation(atom.text) !== newNegation && sharesMeaningfulOverlap(candidate.text, atom.text),
        );

    if (conflicting.length === 1) {
      const old = conflicting[0]!;
      const replacement = buildAtom(candidate, options, now, old.id);

      await backend.atoms.updateAtom({
        ...old,
        status: "superseded",
        supersededBy: replacement.id,
        updatedAt: now,
        revision: createRevision(),
      });
      await backend.atoms.insertAtom(replacement);
      await markCandidate(backend, candidate, "promoted");
      await journal(
        backend,
        options,
        "supersede",
        old.id,
        `superseded atom ${old.id} with ${replacement.id}: negation polarity flip`,
        now,
      );
      result.superseded.push({ ...old, status: "superseded", supersededBy: replacement.id });
      result.promoted.push(replacement);
      continue;
    }

    // 4. Review: anything we cannot resolve without guessing.
    //
    //    Same polarity but a different value is the ambiguous case. It splits
    //    two ways:
    //
    //    - A negated preference enumerates a SET: 「leo 不吃辣」and
    //      「leo 不吃香菜」are both true at once, so the new fact is promoted
    //      alongside the old one.
    //    - A positive attribute names a SLOT: 「我住杭州」and「我住上海」cannot
    //      both be the current address. We cannot tell which one is current
    //      lexically, so the candidate is held for review rather than
    //      guessed at. The existing atom is left untouched.
    //
    //    Tasks and decisions are append-only: a same-polarity variant is a
    //    second task, not a replacement. A flipped polarity there may be a
    //    cancellation, so it goes to review.
    const crossKindOverlap = otherKind.filter((atom) =>
      sharesMeaningfulOverlap(candidate.text, atom.text),
    );
    const samePolarityOverlap = sameKind.filter(
      (atom) => hasNegation(atom.text) === newNegation && sharesMeaningfulOverlap(candidate.text, atom.text),
    );
    // A polarity flip that append-only kinds are not allowed to supersede.
    const appendOnlyFlip =
      appendOnly &&
      sameKind.some(
        (atom) => hasNegation(atom.text) !== newNegation && sharesMeaningfulOverlap(candidate.text, atom.text),
      );
    // A slot attribute whose value changed: same subject, different value.
    //
    // This check does NOT go through the upstream overlap gate. Upstream's
    // gate needs three shared content tokens, which short Chinese sentences
    // never reach: 「我住杭州」and「我住上海」share only 「住」. The subject
    // prefix is the stronger signal for "same attribute, new value".
    const slotChange = sameKind.find(
      (atom) =>
        hasNegation(atom.text) === newNegation &&
        normalizeAssertion(atom.text) !== normalizeAssertion(candidate.text) &&
        sharesSubjectPrefix(candidate.text, atom.text) &&
        // A negated preference enumerates a SET: 「leo 不吃辣」and
        // 「leo 不吃香菜」are both true at once, so the new fact coexists
        // with the old one instead of replacing it.
        !(newNegation && atom.kind === "Preference"),
    );

    let reason: string | undefined;
    if (conflicting.length > 1) {
      reason = "conflicts with multiple atoms";
    } else if (crossKindOverlap.length > 0) {
      const kinds = [...new Set(crossKindOverlap.map((atom) => atom.kind))].join(", ");
      reason = `conflicts with an atom of a different kind: ${kinds}`;
    } else if (appendOnlyFlip) {
      reason = "append-only kind with a flipped polarity: possible cancellation";
    } else if (slotChange) {
      // The subject is the same and the value differs: this may be a
      // correction, but we cannot tell which value is current lexically, so
      // the candidate is held for review instead of guessing.
      reason = "same subject with a different value: possible correction";
    }

    if (reason !== undefined) {
      result.review.push({
        candidate,
        reason,
        conflictingAtomIds: [...conflicting, ...crossKindOverlap].map((atom) => atom.id),
      });
      continue;
    }

    // 5. Promote: a new fact.
    const atom = buildAtom(candidate, options, now);
    await backend.atoms.insertAtom(atom);
    await markCandidate(backend, candidate, "promoted");
    await journal(
      backend,
      options,
      "promote",
      atom.id,
      `promoted candidate ${candidate.id}`,
      now,
    );
    result.promoted.push(atom);
  }

  return result;
}
