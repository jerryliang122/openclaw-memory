import type { MemoryBackend } from "../store/repositories.js";
import { buildTree } from "../store/tree.js";
import type { TreeEntry } from "../store/tree-types.js";

/**
 * Health and consistency checks for one agent's store.
 *
 * The doctor answers the question an operator actually has: "can I trust this
 * store right now?". It never mutates anything — diagnosis and repair are
 * separate acts, and a tool that silently fixes things cannot be trusted to
 * tell you what was wrong.
 */

/**
 * One check and its outcome.
 *
 * `severity` classifies the check **by what breaks when it fails** — it is a
 * property of the check, not of this run. A check that passed still carries
 * its severity, because "the lexical index agrees" is an error-severity check
 * whether or not it agreed this time.
 *
 * That makes `severity` the wrong thing to filter on when you want to know
 * what is wrong *now*: use `ok === false`, or read {@link DoctorReport.problems}.
 */
export type DoctorCheck = {
  name: string;
  /** Whether this check passed in this run. */
  ok: boolean;
  /** How bad it is **when it fails**: `error` breaks recall, `warning` is untidy but harmless. */
  severity: "error" | "warning" | "info";
  detail: string;
  /** The specific ids involved, when the check is about a set difference. */
  ids?: string[];
};

/** The full report. */
export type DoctorReport = {
  agentId: string;
  /** True when no error-severity check failed. */
  ok: boolean;
  /** The checks that failed, in the order they ran. */
  problems: DoctorCheck[];
  /** Every check, passed and failed. */
  checks: DoctorCheck[];
  counts: {
    atoms: number;
    activeAtoms: number;
    episodes: number;
    pages: number;
    journal: number;
  };
};

/**
 * Run every consistency check for one agent.
 *
 * `ok` is true when no check reported an `error`. Warnings and information do
 * not make the store untrustworthy — a store with unfiled facts is untidy,
 * not broken.
 */
export async function runDoctor(backend: MemoryBackend, agentId: string): Promise<DoctorReport> {
  const [atoms, episodes, pages, journal, indexedIds] = await Promise.all([
    backend.atoms.listAtoms(agentId),
    backend.episodes.list(agentId),
    backend.pages.list(agentId),
    backend.journal.list(agentId),
    backend.atoms.listIndexedAtomIds(agentId),
  ]);

  const checks: DoctorCheck[] = [];
  const atomIds = new Set(atoms.map((atom) => atom.id));
  const activeAtoms = atoms.filter((atom) => atom.status === "active");

  // 1. The lexical index and the atom table must agree. If they drift, recall
  //    silently returns nothing for a fact that is really there.
  const indexed = new Set(indexedIds);
  const activeIds = new Set(activeAtoms.map((atom) => atom.id));
  const missingFromIndex = [...activeIds].filter((id) => !indexed.has(id));
  const indexedButGone = [...indexed].filter((id) => !atomIds.has(id));
  checks.push({
    name: "lexical-index-consistency",
    ok: missingFromIndex.length === 0 && indexedButGone.length === 0,
    severity: "error",
    detail:
      missingFromIndex.length === 0 && indexedButGone.length === 0
        ? "the lexical index and the atom table agree"
        : `${missingFromIndex.length} active atoms are not indexed, ${indexedButGone.length} indexed atoms are gone`,
    ...(missingFromIndex.length > 0 || indexedButGone.length > 0
      ? { ids: [...missingFromIndex, ...indexedButGone] }
      : {}),
  });

  // 2. Pages must not point at facts that no longer exist.
  const danglingPageAtoms = pages.flatMap((page) =>
    page.atomIds.filter((id) => !atomIds.has(id)),
  );
  checks.push({
    name: "page-atom-references",
    ok: danglingPageAtoms.length === 0,
    severity: "warning",
    detail:
      danglingPageAtoms.length === 0
        ? "every page reference resolves"
        : `${danglingPageAtoms.length} page references point at missing facts`,
    ...(danglingPageAtoms.length > 0 ? { ids: danglingPageAtoms } : {}),
  });

  // 3. Pages must hang under an episode that exists.
  const episodeIds = new Set(episodes.map((episode) => episode.id));
  const danglingPages = pages
    .filter((page) => page.episodeId !== undefined && !episodeIds.has(page.episodeId))
    .map((page) => page.id);
  checks.push({
    name: "page-episode-references",
    ok: danglingPages.length === 0,
    severity: "warning",
    detail:
      danglingPages.length === 0
        ? "every page hangs under an existing episode"
        : `${danglingPages.length} pages hang under a missing episode`,
    ...(danglingPages.length > 0 ? { ids: danglingPages } : {}),
  });

  // 4. A supersede chain must be walkable in both directions.
  const brokenSupersede = atoms
    .filter(
      (atom) =>
        (atom.supersedes !== undefined && !atomIds.has(atom.supersedes)) ||
        (atom.supersededBy !== undefined && !atomIds.has(atom.supersededBy)),
    )
    .map((atom) => atom.id);
  checks.push({
    name: "supersede-chain",
    ok: brokenSupersede.length === 0,
    severity: "warning",
    detail:
      brokenSupersede.length === 0
        ? "every supersede chain resolves"
        : `${brokenSupersede.length} atoms point at a missing predecessor or successor`,
    ...(brokenSupersede.length > 0 ? { ids: brokenSupersede } : {}),
  });

  // 5. Facts that no page owns are shown under the unfiled branch. That is a
  //    legal state, not a fault — but it is worth knowing about.
  const claimed = new Set(pages.flatMap((page) => page.atomIds));
  const unfiled = activeAtoms.filter((atom) => !claimed.has(atom.id)).map((atom) => atom.id);
  checks.push({
    name: "unfiled-facts",
    ok: true,
    severity: "info",
    detail:
      unfiled.length === 0
        ? "every active fact hangs under a page"
        : `${unfiled.length} active facts hang under the unfiled branch`,
    ...(unfiled.length > 0 ? { ids: unfiled } : {}),
  });

  // 6. The tree is a projection of the facts: every active atom must be a
  //    leaf. A fact in the atom table but absent from the tree can never be
  //    found by the tree tools, so this is recall-breaking, not untidy.
  const tree = await buildTree(backend, { agentId });
  const treeLeafIds = new Set<string>();
  const collectLeaves = (entries: TreeEntry[]): void => {
    for (const entry of entries) {
      if (entry.node.kind === "leaf") treeLeafIds.add(entry.node.id);
      collectLeaves(entry.children);
    }
  };
  collectLeaves(tree);
  const missingFromTree = activeAtoms.filter((atom) => !treeLeafIds.has(atom.id)).map((atom) => atom.id);
  checks.push({
    name: "tree-coverage",
    ok: missingFromTree.length === 0,
    severity: "error",
    detail:
      missingFromTree.length === 0
        ? "every active fact appears in the tree"
        : `${missingFromTree.length} active facts are missing from the tree`,
    ...(missingFromTree.length > 0 ? { ids: missingFromTree } : {}),
  });

  const problems = checks.filter((check) => !check.ok);

  return {
    agentId,
    ok: problems.every((problem) => problem.severity !== "error"),
    problems,
    checks,
    counts: {
      atoms: atoms.length,
      activeAtoms: activeAtoms.length,
      episodes: episodes.length,
      pages: pages.length,
      journal: journal.length,
    },
  };
}
