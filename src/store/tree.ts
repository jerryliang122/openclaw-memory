import type { AtomCard, Episode, EntityPage, MemoryNode } from "../model/types.js";
import type { MemoryBackend } from "./repositories.js";
import type { AttachResult, TreeEntry, TreeOptions } from "./tree-types.js";
import { createRecordId, nowIso } from "../util/id.js";

/**
 * Tree projection implementation.
 *
 * The tree is a **view**. Facts live in `AtomCard`; the tree only says where
 * a fact hangs. Everything here can be thrown away and rebuilt from the
 * atoms — that property is what makes "delete the tree, keep the facts"
 * true, and it is asserted in the tests.
 *
 * Shape:
 *
 * ```
 * root   = 一件交代的事          (Episode)
 *   branch = 这件事的一个方面     (EntityPage)
 *     leaf = 从这件事沉淀的事实   (AtomCard)
 * ```
 */

/** The key of the branch that holds facts with no project of their own. */
export const UNFILED_PAGE_KEY = "未归类";

/** The key of the root that holds facts with no episode of their own. */
export const UNFILED_EPISODE_KEY = "未归档事项";

/** Root node id of the synthesized root for unfiled facts. */
export const UNFILED_EPISODE_ID = "episode:unfiled";

/** Build the path string of a node, e.g. `订餐厅 › 忌口`. */
export function formatPath(path: string[]): string {
  return path.join(" › ");
}

/** Whether an atom is visible under the given options. */
function isVisible(atom: AtomCard, options: TreeOptions): boolean {
  if (!options.includeInactive && atom.status !== "active") return false;
  if (options.projectKeys?.length) {
    return options.projectKeys.some((key) => atom.projectKeys.includes(key));
  }
  return true;
}

/** Load the atoms the tree should show. */
async function loadAtoms(
  backend: MemoryBackend,
  options: TreeOptions,
): Promise<AtomCard[]> {
  const atoms = await backend.atoms.listAtoms(options.agentId, {
    status: options.includeInactive ? undefined : "active",
  });
  return atoms.filter((atom) => isVisible(atom, options));
}

/** Load the episodes that act as roots. */
async function loadEpisodes(
  backend: MemoryBackend,
  options: TreeOptions,
): Promise<Episode[]> {
  const episodes = await backend.episodes.list(options.agentId);
  if (options.episodeId) {
    return episodes.filter((episode) => episode.id === options.episodeId);
  }
  return episodes;
}

/** The root node of an episode. */
function episodeNode(episode: Episode): MemoryNode {
  return {
    id: episode.id,
    kind: "root",
    title: episode.title,
    path: [episode.title],
    body: episode.summary,
    importance: undefined,
    createdAt: episode.createdAt,
    updatedAt: episode.updatedAt,
  };
}

/** The root node that holds facts with no episode. */
function unfiledEpisodeNode(): MemoryNode {
  return {
    id: UNFILED_EPISODE_ID,
    kind: "root",
    title: UNFILED_EPISODE_KEY,
    path: [UNFILED_EPISODE_KEY],
    createdAt: "",
    updatedAt: "",
  };
}

/** Where a page branch hangs: an episode root, the unfiled root, or nowhere. */
type BranchPlacement = {
  /** The episode this branch hangs under, when it is visible in this view. */
  episode?: Episode;
  /** The id of the root the branch hangs under. */
  rootId: string;
  /** The title of that root, used to build the path. */
  parentTitle: string;
  /**
   * Whether the branch is outside the requested view. A page that hangs under
   * an episode the view does not include is **not** relocated to the unfiled
   * root: a view narrowed to one episode must not show another episode's
   * facts, and it must not pretend they belong to nobody.
   */
  excluded: boolean;
};

/** A branch under construction, before it is turned into a TreeEntry. */
type BranchDraft = {
  node: MemoryNode;
  leaves: AtomCard[];
};

/**
 * How good a placement is as the owner of an atom: a branch under a real
 * episode beats one under the unfiled root, which beats one that is outside
 * the view altogether.
 */
function placementRank(placement: BranchPlacement): number {
  if (placement.excluded) return 2;
  return placement.episode !== undefined ? 0 : 1;
}

/** The branch node of an entity page, under whichever root owns it. */
function pageNode(page: EntityPage, placement: BranchPlacement): MemoryNode {
  return {
    id: page.id,
    kind: "branch",
    parentId: placement.rootId,
    title: page.title,
    path: [placement.parentTitle, page.title],
    body: page.summary,
    createdAt: page.generatedAt,
    updatedAt: page.generatedAt,
  };
}

/** The leaf node of an atom. */
function atomNode(atom: AtomCard, parentPath: string[]): MemoryNode {
  const path = [...parentPath, atom.text];
  return {
    id: atom.id,
    kind: "leaf",
    title: atom.text,
    path,
    body: atom.text,
    atom,
    importance: atom.importance,
    createdAt: atom.createdAt,
    updatedAt: atom.updatedAt,
  };
}

/**
 * Build the tree for one agent.
 *
 * Every visible atom is rendered exactly once. A page owns the atoms it lists
 * and hangs under its episode when that episode exists; otherwise — including
 * when its episode id is missing from the store — it hangs under the
 * synthesized unfiled root. Atoms no page claims are grouped by their first
 * project key, under an episode that carries that key or under the unfiled
 * root. A fact with no home is never silently dropped.
 */
export async function buildTree(
  backend: MemoryBackend,
  options: TreeOptions,
): Promise<TreeEntry[]> {
  const [episodes, allEpisodes, pages, atoms] = await Promise.all([
    loadEpisodes(backend, options),
    // The full list tells a filtered-out episode apart from one that never
    // existed: the first is outside this view, the second is a dangling
    // reference whose facts still need a home.
    backend.episodes.list(options.agentId),
    backend.pages.list(options.agentId),
    loadAtoms(backend, options),
  ]);

  const limited = options.limit ? atoms.slice(0, options.limit) : atoms;
  const byId = new Map(limited.map((atom) => [atom.id, atom]));
  const episodeById = new Map(episodes.map((episode) => [episode.id, episode]));
  const knownEpisodeIds = new Set(allEpisodes.map((episode) => episode.id));
  const visibleEpisodeIds = new Set(episodes.map((episode) => episode.id));

  // A page hangs under its episode when that episode is in the view. A page
  // with no episode — or one whose episode id no longer resolves — hangs
  // under the synthesized unfiled root, so its facts stay reachable. A page
  // of an episode the view excludes is left out entirely.
  const placementOf = (page: EntityPage): BranchPlacement => {
    if (page.episodeId === undefined) {
      return {
        episode: undefined,
        rootId: UNFILED_EPISODE_ID,
        parentTitle: UNFILED_EPISODE_KEY,
        excluded: false,
      };
    }
    const episode = episodeById.get(page.episodeId);
    if (episode !== undefined) {
      return { episode, rootId: episode.id, parentTitle: episode.title, excluded: false };
    }
    if (knownEpisodeIds.has(page.episodeId)) {
      return {
        episode: undefined,
        rootId: UNFILED_EPISODE_ID,
        parentTitle: UNFILED_EPISODE_KEY,
        excluded: true,
      };
    }
    return {
      episode: undefined,
      rootId: UNFILED_EPISODE_ID,
      parentTitle: UNFILED_EPISODE_KEY,
      excluded: false,
    };
  };

  const placementByPage = new Map<string, BranchPlacement>();
  for (const page of pages) {
    placementByPage.set(page.id, placementOf(page));
  }

  /**
   * Pick the single owner of an atom when several pages claim it: the best
   * placement wins, and the lowest page id breaks a tie, so the projection
   * stays stable whatever order the pages arrive in.
   */
  const preferPage = (candidate: EntityPage, current: EntityPage): boolean => {
    const candidatePlacement = placementByPage.get(candidate.id);
    const currentPlacement = placementByPage.get(current.id);
    if (candidatePlacement === undefined || currentPlacement === undefined) return false;
    const candidateRank = placementRank(candidatePlacement);
    const currentRank = placementRank(currentPlacement);
    if (candidateRank !== currentRank) return candidateRank < currentRank;
    return candidate.id < current.id;
  };

  // Choose exactly one owner per atom. Pages that claim the same atom are
  // resolved deterministically so no leaf is rendered twice.
  const ownerOf = new Map<string, EntityPage>();
  for (const page of pages) {
    for (const atomId of page.atomIds) {
      if (!byId.has(atomId)) continue;
      const current = ownerOf.get(atomId);
      if (current === undefined || preferPage(page, current)) {
        ownerOf.set(atomId, page);
      }
    }
  }

  const branchesByRoot = new Map<string, Map<string, BranchDraft>>();
  const addLeaf = (rootId: string, branchId: string, draft: () => MemoryNode, atom: AtomCard): void => {
    let byBranch = branchesByRoot.get(rootId);
    if (byBranch === undefined) {
      byBranch = new Map<string, BranchDraft>();
      branchesByRoot.set(rootId, byBranch);
    }
    let branch = byBranch.get(branchId);
    if (branch === undefined) {
      branch = { node: draft(), leaves: [] };
      byBranch.set(branchId, branch);
    }
    branch.leaves.push(atom);
  };

  for (const atom of limited) {
    const owner = ownerOf.get(atom.id);
    if (owner !== undefined) {
      const placement = placementByPage.get(owner.id);
      // A page of an episode this view excludes takes its facts with it.
      if (placement === undefined || placement.excluded) continue;
      addLeaf(placement.rootId, owner.id, () => pageNode(owner, placement), atom);
      continue;
    }

    // Unclaimed facts use the same key rule as `regeneratePages`, so the view
    // and the stored pages describe the same grouping.
    const key = atom.projectKeys[0] ?? UNFILED_PAGE_KEY;
    const episode = episodes.find((candidate) =>
      atom.projectKeys.some((projectKey) => candidate.projectKeys.includes(projectKey)),
    );
    if (episode !== undefined) {
      const branchId = `${episode.id}:${UNFILED_PAGE_KEY}`;
      addLeaf(
        episode.id,
        branchId,
        () => ({
          id: branchId,
          kind: "branch",
          parentId: episode.id,
          title: UNFILED_PAGE_KEY,
          path: [episode.title, UNFILED_PAGE_KEY],
          createdAt: episode.createdAt,
          updatedAt: episode.updatedAt,
        }),
        atom,
      );
      continue;
    }

    // A fact that belongs to an episode this view excludes is not shown here.
    const hiddenEpisode = allEpisodes.find(
      (candidate) =>
        !visibleEpisodeIds.has(candidate.id) &&
        atom.projectKeys.some((projectKey) => candidate.projectKeys.includes(projectKey)),
    );
    if (hiddenEpisode !== undefined) continue;

    // Do not emit a second branch with the same title when a page for this
    // key already hangs under the unfiled root: file the fact there instead.
    const reuse = pages.find((page) => {
      if (page.key !== key) return false;
      const placement = placementByPage.get(page.id);
      return placement !== undefined && !placement.excluded && placement.episode === undefined;
    });
    if (reuse !== undefined) {
      const placement = placementByPage.get(reuse.id);
      if (placement !== undefined) {
        addLeaf(placement.rootId, reuse.id, () => pageNode(reuse, placement), atom);
        continue;
      }
    }

    const branchId = `${UNFILED_EPISODE_ID}:${key}`;
    addLeaf(
      UNFILED_EPISODE_ID,
      branchId,
      () => ({
        id: branchId,
        kind: "branch",
        parentId: UNFILED_EPISODE_ID,
        title: key,
        path: [UNFILED_EPISODE_KEY, key],
        createdAt: "",
        updatedAt: "",
      }),
      atom,
    );
  }

  const toEntries = (byBranch: Map<string, BranchDraft> | undefined): TreeEntry[] => {
    const children: TreeEntry[] = [];
    if (byBranch === undefined) return children;
    for (const branch of byBranch.values()) {
      if (branch.leaves.length === 0) continue;
      children.push({
        node: branch.node,
        children: branch.leaves.map((atom) => ({ node: atomNode(atom, branch.node.path), children: [] })),
      });
    }
    return children;
  };

  // Episode roots are emitted even when they have no children.
  const roots: TreeEntry[] = episodes.map((episode) => ({
    node: episodeNode(episode),
    children: toEntries(branchesByRoot.get(episode.id)),
  }));

  const unfiledChildren = toEntries(branchesByRoot.get(UNFILED_EPISODE_ID));
  if (unfiledChildren.length > 0) {
    roots.push({ node: unfiledEpisodeNode(), children: unfiledChildren });
  }

  return roots;
}

/**
 * Resolve one node by id.
 *
 * Returns `null` when the node does not exist — never a fabricated empty
 * node, so callers can tell "not found" from "found but empty".
 */
export async function getNode(
  backend: MemoryBackend,
  options: TreeOptions,
  nodeId: string,
): Promise<MemoryNode | null> {
  const tree = await buildTree(backend, options);
  const find = (entries: TreeEntry[]): MemoryNode | null => {
    for (const entry of entries) {
      if (entry.node.id === nodeId) return entry.node;
      const found = find(entry.children);
      if (found) return found;
    }
    return null;
  };
  return find(tree);
}

/**
 * The path of a leaf, as `["订餐厅", "忌口", "jerry 不吃辣"]`.
 *
 * The path is what makes a recall hit legible: the model sees which aspect
 * of which thing a fact belongs to.
 */
export async function pathOf(
  backend: MemoryBackend,
  options: TreeOptions,
  atomId: string,
): Promise<string[]> {
  const tree = await buildTree(backend, options);
  const find = (entries: TreeEntry[]): string[] | null => {
    for (const entry of entries) {
      if (entry.node.kind === "leaf" && entry.node.id === atomId) {
        return entry.node.path;
      }
      const found = find(entry.children);
      if (found) return found;
    }
    return null;
  };
  return find(tree) ?? [];
}

/**
 * Attach an atom to the tree.
 *
 * The atom's branch is chosen by its project key, or the first page of its
 * episode. When no page matches, a page is created for the atom's project
 * key so the fact always has a home.
 */
export async function attachAtom(
  backend: MemoryBackend,
  atom: AtomCard,
  episode?: Episode,
): Promise<AttachResult> {
  const pages = await backend.pages.list(atom.agentId, episode ? { episodeId: episode.id } : {});

  // Prefer a page that already carries one of the atom's project keys.
  const page =
    pages.find((candidate) =>
      atom.projectKeys.some((key) => candidate.key === key || candidate.atomIds.length === 0),
    ) ?? pages[0];

  if (page) {
    const atomIds = page.atomIds.includes(atom.id) ? page.atomIds : [...page.atomIds, atom.id];
    const updated = await backend.pages.upsert({
      ...page,
      atomIds,
      episodeId: page.episodeId ?? episode?.id,
    });
    return { page: updated, episode };
  }

  // No page yet: create one for the atom's first project key.
  const key = atom.projectKeys[0] ?? UNFILED_PAGE_KEY;
  const created = await backend.pages.upsert({
    id: createRecordId(),
    agentId: atom.agentId,
    key,
    title: key,
    atomIds: [atom.id],
    version: 1,
    generatedAt: nowIso(),
    episodeId: episode?.id,
  });
  return { page: created, episode };
}

/**
 * Rebuild the branch pages from the atoms that belong to them.
 *
 * The projection is regenerable: this is what makes "delete the tree, keep
 * the facts" true. Returns the number of pages written.
 */
export async function regeneratePages(
  backend: MemoryBackend,
  agentId: string,
): Promise<number> {
  const atoms = await backend.atoms.listAtoms(agentId, { status: "active" });
  const pages = await backend.pages.list(agentId);
  const episodes = await backend.episodes.list(agentId);

  const byKey = new Map<string, { atomIds: string[]; episodeId?: string }>();
  for (const atom of atoms) {
    const key = atom.projectKeys[0] ?? UNFILED_PAGE_KEY;
    const bucket = byKey.get(key) ?? { atomIds: [] };
    bucket.atomIds.push(atom.id);
    if (!bucket.episodeId) {
      const episode = episodes.find((candidate) =>
        atom.projectKeys.some((projectKey) => candidate.projectKeys.includes(projectKey)),
      );
      bucket.episodeId = episode?.id;
    }
    byKey.set(key, bucket);
  }

  // Pages whose atoms are all gone are retired rather than left dangling.
  for (const page of pages) {
    if (byKey.has(page.key)) continue;
    if (page.atomIds.length === 0) {
      await backend.pages.upsert({ ...page, atomIds: [] });
    }
  }

  let written = 0;
  for (const [key, bucket] of byKey) {
    const existing = pages.find((page) => page.key === key);
    await backend.pages.upsert({
      id: existing?.id ?? createRecordId(),
      agentId,
      key,
      title: existing?.title ?? key,
      summary: existing?.summary,
      episodeId: bucket.episodeId ?? existing?.episodeId,
      atomIds: bucket.atomIds,
      version: (existing?.version ?? 0) + 1,
      generatedAt: nowIso(),
    });
    written += 1;
  }
  return written;
}
