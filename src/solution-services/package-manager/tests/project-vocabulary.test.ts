import { test } from "node:test";
import assert from "node:assert/strict";
import { ProjectVocabulary } from "../index.js";

// ProjectVocabulary.CanonicalValue maps the legacy serialized project-type / package-kind
// strings forward to the renamed values, and passes everything else through unchanged, so
// every read site can normalize a value read back from disk or a published package.json.

test("CanonicalValue maps legacy meta-model → ontology", () =>
{
  assert.equal(ProjectVocabulary.CanonicalValue("meta-model"), "ontology");
});

test("CanonicalValue maps legacy architecture → application", () =>
{
  assert.equal(ProjectVocabulary.CanonicalValue("architecture"), "application");
});

test("CanonicalValue passes through forward values unchanged", () =>
{
  assert.equal(ProjectVocabulary.CanonicalValue("ontology"), "ontology");
  assert.equal(ProjectVocabulary.CanonicalValue("application"), "application");
});

test("CanonicalValue leaves library unchanged", () =>
{
  assert.equal(ProjectVocabulary.CanonicalValue("library"), "library");
});

test("CanonicalValue passes an unknown value through unchanged", () =>
{
  assert.equal(ProjectVocabulary.CanonicalValue("totally-unknown"), "totally-unknown");
});
