import type { SearchHit } from "./search.js";

/**
 * Index-first rendering of recall results.
 *
 * The premise (borrowed from talewell): feeding the model five wrong memories
 * costs more than missing five. So the first view is a *directory* — where the
 * fact hangs, what triggers it, how important it is, its id — and never the
 * whole body. The model picks the line it actually wants, then asks for the
 * full text through `renderBodies`.
 *
 * The bound matters as much as the layout. A fact's text is its own title in
 * the tree, so an unbounded directory line would quietly carry the whole body
 * and the "cheap first view" would cost exactly as much as the expensive one.
 */

/** Budget for the whole directory, in characters. */
const DEFAULT_MAX_CHARS = 1200;

/** Budget for one fact's text inside a directory line. */
const MAX_TEXT_CHARS = 80;

/** Budget for the branch part of a directory line. */
const MAX_PATH_CHARS = 80;

/** Options for {@link renderIndex}. */
export type RenderOptions = {
  /** Budget for the whole directory, in characters. Defaults to 1200. */
  maxChars?: number;
};

/** A rendered directory and the ids it advertises. */
export type RenderedIndex = {
  /** The directory lines. */
  text: string;
  /** The ids of the hits, in the same order as the lines. */
  ids: string[];
};

/** Shorten a string, marking the cut with an ellipsis. */
function truncate(text: string, max: number): string {
  if (max <= 1) return "";
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

/**
 * Where the fact hangs, with the fact's own text kept short.
 *
 * The tree path ends with the fact's text, so the branch part and the text
 * part are budgeted separately: the branch tells the model *which aspect* it
 * is looking at and must survive, the text is only a hint and may be cut.
 */
function locationOf(hit: SearchHit): string {
  const text = truncate(hit.atom.text, MAX_TEXT_CHARS);
  const path = hit.path;
  if (path.length === 0) {
    return text;
  }

  // The last path element is the fact itself whenever the tree placed it.
  const branch = path[path.length - 1] === hit.atom.text ? path.slice(0, -1) : path;
  if (branch.length === 0) {
    return text;
  }
  return `${truncate(branch.join(" › "), MAX_PATH_CHARS)} › ${text}`;
}

/** One directory line: where the fact hangs, not what it says in full. */
function indexLine(hit: SearchHit): string {
  const triggers = hit.atom.triggers.length > 0 ? hit.atom.triggers.join("/") : "-";
  return `- ${locationOf(hit)} (id: ${hit.atom.id}, importance: ${hit.atom.importance.toFixed(2)}, triggers: ${triggers})`;
}

/**
 * Renders the directory.
 *
 * The whole directory is clipped to `maxChars`: lines that do not fit are
 * dropped whole (never truncated mid-line), and rendering stops there so the
 * ids always line up 1:1 with the lines.
 */
export function renderIndex(hits: SearchHit[], options?: RenderOptions): RenderedIndex {
  const maxChars = options?.maxChars ?? DEFAULT_MAX_CHARS;
  const budget = Number.isFinite(maxChars) && maxChars > 0 ? maxChars : 0;

  const lines: string[] = [];
  const ids: string[] = [];
  for (const hit of hits) {
    const line = indexLine(hit);
    const candidate = lines.length === 0 ? line : `${lines.join("\n")}\n${line}`;
    if (candidate.length > budget) break;
    lines.push(line);
    ids.push(hit.atom.id);
  }

  return { text: lines.join("\n"), ids };
}

/**
 * Renders the full text of the given hits, one paragraph per hit.
 *
 * The caller is expected to pass the ids it selected from the directory, so
 * this is where the model finally pays the token cost.
 */
export function renderBodies(hits: SearchHit[]): string {
  return hits
    .map((hit) => `[${hit.path.join(" › ")}] (id: ${hit.atom.id})\n${hit.atom.text}`)
    .join("\n\n");
}
