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

/** The branch node of an entity page. */
function pageNode(page: EntityPage, parentTitle: string): MemoryNode {
  return {
    id: page.id,
    kind: "branch",
    parentId: page.episodeId,
    title: page.title,
    path: [parentTitle, page.title],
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
 * Facts that belong to no episode are filed under a synthesized "unfiled"
 * root rather than dropped — a fact you cannot find is a fact you have
 * effectively lost.
 */
export async function buildTree(
  backend: MemoryBackend,
  options: TreeOptions,
): Promise<TreeEntry[]> {
  const [episodes, pages, atoms] = await Promise.all([
    loadEpisodes(backend, options),
    backend.pages.list(options.agentId),
    loadAtoms(backend, options),
  ]);

  const limited = options.limit ? atoms.slice(0, options.limit) : atoms;
  const byId = new Map(limited.map((atom) => [atom.id, atom]));

  // Group the leaves by the page that owns them. A page owns an atom when
  // the page lists it; an atom no page lists falls back to the unfiled page.
  const leavesByPage = new Map<string, AtomCard[]>();
  const claimed = new Set<string>();
  for (const page of pages) {
    const owned = page.atomIds.map((id) => byId.get(id)).filter((atom): atom is AtomCard => Boolean(atom));
    if (owned.length > 0) {
      leavesByPage.set(page.id, owned);
      for (const atom of owned) claimed.add(atom.id);
    }
  }

  const unfiled: AtomCard[] = limited.filter((atom) => !claimed.has(atom.id));

  // Roots: the episodes, plus the synthesized root when something is unfiled.
  const roots: TreeEntry[] = [];
  const episodeById = new Map(episodes.map((episode) => [episode.id, episode]));

  for (const episode of episodes) {
    const children: TreeEntry[] = [];
    const episodePages = pages.filter((page) => page.episodeId === episode.id);
    for (const page of episodePages) {
      const leaves = leavesByPage.get(page.id) ?? [];
      if (leaves.length === 0) continue;
      children.push({
        node: pageNode(page, episode.title),
        children: leaves.map((atom) => ({ node: atomNode(atom, [episode.title, page.title]), children: [] })),
      });
    }

    // Facts of this episode that no page owns still belong to the episode.
    const loose = unfiled.filter((atom) => atom.projectKeys.some((key) => episode.projectKeys.includes(key)));
    if (loose.length > 0) {
      children.push({
        node: {
          id: `${episode.id}:${UNFILED_PAGE_KEY}`,
          kind: "branch",
          parentId: episode.id,
          title: UNFILED_PAGE_KEY,
          path: [episode.title, UNFILED_PAGE_KEY],
          createdAt: episode.createdAt,
          updatedAt: episode.updatedAt,
        },
        children: loose.map((atom) => ({ node: atomNode(atom, [episode.title, UNFILED_PAGE_KEY]), children: [] })),
      });
    }

    roots.push({ node: episodeNode(episode), children });
  }

  // Facts that belong to no episode at all.
  const episodeProjectKeys = new Set(episodes.flatMap((episode) => episode.projectKeys));
  const trulyUnfiled = unfiled.filter(
    (atom) => !atom.projectKeys.some((key) => episodeProjectKeys.has(key)),
  );
  if (trulyUnfiled.length > 0) {
    roots.push({
      node: unfiledEpisodeNode(),
      children: [
        {
          node: {
            id: `${UNFILED_EPISODE_ID}:${UNFILED_PAGE_KEY}`,
            kind: "branch",
            parentId: UNFILED_EPISODE_ID,
            title: UNFILED_PAGE_KEY,
            path: [UNFILED_EPISODE_KEY, UNFILED_PAGE_KEY],
            createdAt: "",
            updatedAt: "",
          },
          children: trulyUnfiled.map((atom) => ({
            node: atomNode(atom, [UNFILED_EPISODE_KEY, UNFILED_PAGE_KEY]),
            children: [],
          })),
        },
      ],
    });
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
