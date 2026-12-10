import { test } from "node:test";
import assert from "node:assert/strict";
import { ManifestParser, parseManifest, ProjectType } from "../index.js";

// Legacy manifests that still live on disk in older projects. ManifestParser.Parse must
// upgrade them to the current schema so base resolution (which reads ontologies +
// packageVersion) sees the dependency instead of 0 bases. "Legacy" now also covers the
// pre-rename type values (meta-model / architecture) and plural keys (metaModels /
// architectures), which normalize to ontology / application and ontologies / applications.

test("legacy meta-model: modelVersion → packageVersion, type → Ontology", () =>
{
  const m = ManifestParser.Parse(JSON.stringify({
    type: "meta-model", name: "tech-architecture", version: 1,
    id: "tech-architecture", modelVersion: "0.3.0",
  }));
  assert.equal(m.type, ProjectType.Ontology);
  assert.equal(m.packageVersion, "0.3.0");
  assert.equal((m as unknown as Record<string, unknown>).modelVersion, undefined);
});

test("legacy library: libVersion → packageVersion and metaModel → ontologies[]", () =>
{
  const m = ManifestParser.Parse(JSON.stringify({
    type: "library", name: "aws", version: 1, id: "aws", libVersion: "0.1.0",
    metaModel: { id: "tech-architecture", version: "0.3.0" },
  }));
  assert.equal(m.packageVersion, "0.1.0");
  assert.deepEqual(m.ontologies, [{ id: "tech-architecture", version: "0.3.0" }]);
  assert.equal((m as unknown as Record<string, unknown>).libVersion, undefined);
  assert.equal((m as unknown as Record<string, unknown>).metaModel, undefined);
});

test("legacy architecture: type → App, singular metaModel → ontologies[] (libraries untouched)", () =>
{
  const m = ManifestParser.Parse(JSON.stringify({
    type: "architecture", name: "test_arch", version: 1,
    metaModel: { id: "tech-architecture", version: "0.2.0" },
    libraries: [{ id: "microsoft", version: "0.1.0" }],
  }));
  assert.equal(m.type, ProjectType.App);
  assert.deepEqual(m.ontologies, [{ id: "tech-architecture", version: "0.2.0" }]);
  assert.deepEqual(m.libraries, [{ id: "microsoft", version: "0.1.0" }]);
});

test("legacy plural keys metaModels[]/architectures[] → ontologies[]/applications[]", () =>
{
  const m = ManifestParser.Parse(JSON.stringify({
    type: "architecture", name: "s", version: 1,
    metaModels: [{ id: "ea", version: "1" }],
    architectures: [{ id: "n", version: "1" }],
  }));
  assert.equal(m.type, ProjectType.App);
  assert.deepEqual(m.ontologies, [{ id: "ea", version: "1" }]);
  assert.deepEqual(m.applications, [{ id: "n", version: "1" }]);
  assert.equal((m as unknown as Record<string, unknown>).metaModels, undefined);
  assert.equal((m as unknown as Record<string, unknown>).architectures, undefined);
});

test("current schema is passed through unchanged", () =>
{
  const current = {
    type: ProjectType.Library, name: "aws", version: 1, id: "aws",
    packageVersion: "0.1.0", ontologies: [{ id: "tech-architecture", version: "0.3.0" }],
  };
  assert.deepEqual(ManifestParser.Parse(JSON.stringify(current)), current);
});

test("half-migrated manifest keeps its current bindings (current wins over legacy)", () =>
{
  const m = ManifestParser.Parse(JSON.stringify({
    type: "library", name: "aws", version: 1, id: "aws",
    libVersion: "0.1.0", packageVersion: "0.2.0",
    ontologies: [{ id: "tech-architecture", version: "0.3.0" }],
    metaModels: [{ id: "stale-plural", version: "8.8.8" }],
    metaModel: { id: "stale", version: "9.9.9" },
  }));
  assert.equal(m.packageVersion, "0.2.0");
  assert.deepEqual(m.ontologies, [{ id: "tech-architecture", version: "0.3.0" }]);
});

test("forward manifest (ontology / ontologies) passes through unchanged", () =>
{
  const m = ManifestParser.Parse(JSON.stringify({
    type: "ontology", name: "x", version: 1,
    ontologies: [{ id: "ea", version: "1.0.0" }],
  }));
  assert.equal(m.type, ProjectType.Ontology);
  assert.deepEqual(m.ontologies, [{ id: "ea", version: "1.0.0" }]);
});

test("parseManifest delegates to ManifestParser (legacy normalized through the shim)", () =>
{
  const m = parseManifest(JSON.stringify({
    type: "meta-model", name: "mm", version: 1, id: "mm", modelVersion: "1.2.3",
  }));
  assert.equal(m.type, ProjectType.Ontology);
  assert.equal(m.packageVersion, "1.2.3");
});
