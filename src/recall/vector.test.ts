import assert from "node:assert/strict";
import { test } from "node:test";

import {
  cosineSimilarity,
  createInMemoryVectorIndex,
  vectorCandidates,
} from "./vector.js";

/**
 * Tests for the vector seam.
 *
 * The property that matters: with no embedding function the plugin behaves
 * exactly as it did before — lexical only. A failing embedding must degrade
 * to "no extra candidates", never to a failed recall.
 */

test("identical vectors have similarity 1", () => {
  assert.ok(Math.abs(cosineSimilarity([1, 2, 3], [1, 2, 3]) - 1) < 1e-12);
});

test("orthogonal vectors have similarity 0", () => {
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
});

test("a zero vector has similarity 0", () => {
  assert.equal(cosineSimilarity([0, 0], [1, 1]), 0);
});

test("vectors of different lengths have similarity 0", () => {
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
});

test("the index returns the closest id first", async () => {
  const index = createInMemoryVectorIndex();
  index.set("near", [1, 0]);
  index.set("far", [0, 1]);

  const ids = await index.query([1, 0.1], 2);
  assert.equal(ids[0], "near");
});

test("the index honours the limit", async () => {
  const index = createInMemoryVectorIndex();
  index.set("a", [1, 0]);
  index.set("b", [0.9, 0.1]);
  index.set("c", [0.8, 0.2]);

  const ids = await index.query([1, 0], 2);
  assert.equal(ids.length, 2);
});

test("the index drops vectors of a different length", async () => {
  const index = createInMemoryVectorIndex();
  index.set("other-model", [1, 2, 3]);
  index.set("same-model", [1, 0]);

  const ids = await index.query([1, 0], 5);
  assert.deepEqual(ids, ["same-model"]);
});

test("the index lists the ids it knows", () => {
  const index = createInMemoryVectorIndex();
  index.set("a", [1, 0]);
  assert.deepEqual([...index.ids], ["a"]);
});

test("a failing embedding yields no candidates", async () => {
  const index = createInMemoryVectorIndex();
  index.set("a", [1, 0]);

  const ids = await vectorCandidates("query", {
    embed: async () => {
      throw new Error("the model is down");
    },
    index,
    limit: 5,
  });

  assert.deepEqual(ids, []);
});

test("an empty embedding yields no candidates", async () => {
  const index = createInMemoryVectorIndex();
  const ids = await vectorCandidates("query", {
    embed: async () => [],
    index,
    limit: 5,
  });
  assert.deepEqual(ids, []);
});

test("the candidates come back in similarity order", async () => {
  const index = createInMemoryVectorIndex();
  index.set("a", [1, 0]);
  index.set("b", [0.95, 0.05]);

  const ids = await vectorCandidates("query", {
    embed: async () => [1, 0],
    index,
    limit: 5,
  });
  assert.equal(ids[0], "a");
});
