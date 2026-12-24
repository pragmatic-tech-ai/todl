import { test } from "node:test";
import assert from "node:assert/strict";

import { asTodlDocument, TodlDocumentError } from "../json.js";
import { CompileFoundation } from "../../stdlib/compile-foundation.js";

// A well-formed, minimal document: empty but structurally valid.
const empty = { nodes: [], edges: [] };
const oneNode = { nodes: [{ id: "n", tier: "arch", type: null, class: null, fields: [] }], edges: [] };

test("asTodlDocument returns the same object for a well-formed document", () => {
  const value = { ...oneNode, dependencies: [{ model: "dep", version: "1.0.0" }] };
  const doc = asTodlDocument(value, "model.json");
  assert.equal(doc, value);
  // The superset's extra fields survive (PackageDocument path).
  assert.deepEqual((doc as Record<string, unknown>).dependencies, [{ model: "dep", version: "1.0.0" }]);
});

test("asTodlDocument rejects a malformed empty document at the ingest boundary", () => {
  assert.throws(() => asTodlDocument({}, "bad.json"), (e: unknown) => e instanceof TodlDocumentError && /nodes/.test((e as Error).message));
});

test("asTodlDocument rejects non-object, non-array nodes/edges, and names the source", () => {
  assert.throws(() => asTodlDocument(null, "src"), /src: not a TodlDocument object/);
  assert.throws(() => asTodlDocument("x", "src"), /not a TodlDocument object/);
  assert.throws(() => asTodlDocument({ nodes: {}, edges: [] }, "src"), /"nodes" is not an array/);
  assert.throws(() => asTodlDocument({ nodes: [], edges: 1 }, "src"), /"edges" is not an array/);
});

test("asTodlDocument rejects a node without a fields array and a non-object edge", () => {
  assert.throws(() => asTodlDocument({ nodes: [{ id: "n" }], edges: [] }, "src"), /node 0 has no "fields" array/);
  assert.throws(() => asTodlDocument({ nodes: [], edges: [null] }, "src"), /edge 0 is not an object/);
});

test("regression: the malformed document that crashed ReferencesSystem is rejected before it is used", () => {
  // Before the fix a bare `{}` was cast to TodlDocument and crashed later on `document.edges.some`.
  assert.throws(() => CompileFoundation.ReferencesSystem(asTodlDocument({}, "pkg model.json")), TodlDocumentError);
  // A validated document flows through ReferencesSystem without throwing.
  assert.equal(CompileFoundation.ReferencesSystem(asTodlDocument(empty, "pkg model.json")), false);
  assert.equal(typeof CompileFoundation.ReferencesSystem(asTodlDocument(oneNode, "pkg model.json")), "boolean");
});
