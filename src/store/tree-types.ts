/**
 * Tree projection contract: the view that turns facts into a navigable
 * hierarchy.
 *
 * The tree is a **projection**, never a second home for a fact. The fact
 * itself only ever lives in `AtomCard`; a tree leaf carries a reference to
 * its atom, and a branch carries a list of atom ids. Deleting the projection
 * must never lose a fact — it can always be rebuilt from the atoms.
 *
 * Shape (per issue #13 and `docs/MEMORY-MODELS.md` section seven):
 *
 * ```
 * root   = 一件交代的事          (Episode)
 *   branch = 这件事的一个方面     (EntityPage)
 *     leaf = 从这件事沉淀的事实   (AtomCard)
 * ```
 *
 * Note the semantic swap with upstream: upstream's `root` is an
 * organizational node and its `Episode` is an event memory. We merge the two
 * — our `Episode` IS the root (see issue #6 and ADR-001).
 *
 * This module holds only the shared types. The implementation lives in
 * `src/store/tree.ts`.
 */

import type { AtomCard, Episode, EntityPage, MemoryNode } from "../model/types.js";

/** Options for reading the tree. */
export type TreeOptions = {
  agentId: string;
  /** Restrict to one episode (one root) and its subtree. */
  episodeId?: string;
  /** Restrict to leaves carrying at least one of these project keys. */
  projectKeys?: string[];
  /** Include leaves whose atom is superseded or retired. Off by default. */
  includeInactive?: boolean;
  /** Maximum number of leaves returned. */
  limit?: number;
};

/** A node of the tree with its children resolved. */
export type TreeEntry = {
  node: MemoryNode;
  children: TreeEntry[];
};

/**
 * Where an atom hangs in the tree.
 *
 * A fact always has a home. An atom whose episode is unknown is filed under
 * the unfiled root rather than dropped — a fact you cannot find is a fact
 * you have effectively lost.
 */
export type AtomPlacement = {
  episodeId?: string;
  pageKey?: string;
  pageId?: string;
};

/** The result of attaching an atom to the tree. */
export type AttachResult = {
  page: EntityPage;
  episode?: Episode;
};
