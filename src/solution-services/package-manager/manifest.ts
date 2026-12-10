/**
 * The authored project manifest — `project.plexus` (design: todl-package-manager
 * §4). This is the source of truth for a TODL package's identity and dependencies;
 * the npm `package.json` is generated from it at pack time (see package-json.ts).
 */

import { ProjectVocabulary } from "./project-vocabulary.js";

/** The kind of TODL project a manifest describes. */
export enum ProjectType
{
  Ontology = "ontology",
  Library = "library",
  App = "application",
}

/** A pinned dependency on another TODL package — id + exact version (no ranges). */
export interface DependencyRef
{
  id: string;
  version: string;
}

/**
 * A parsed `project.plexus`. Ontologies and libraries are the same internally: both
 * carry `id` + `packageVersion` and may declare any number of `ontologies` + `libraries`
 * base references. An app carries the same bindings but is not published (it is
 * built by the application build system) and uses `name` as its id.
 */
export interface ProjectManifest
{
  type: ProjectType;
  name: string;
  /** The `project.plexus` format version — NOT the package version. */
  version: number;
  /** Package id. Ontologies and libraries carry it; an app uses `name`. */
  id?: string;
  /** Published version of the package (ontology or library). */
  packageVersion?: string;
  /** The ontologies this project is authored against (any number). */
  ontologies?: DependencyRef[];
  /** The libraries this project draws on (any number). */
  libraries?: DependencyRef[];
  /** Other apps this app composes (nested sub-graphs). */
  applications?: DependencyRef[];
}

/**
 * The fields an older `project.plexus` may still carry on disk. Pre-plural-bindings
 * projects used a singular `metaModel` and a type-specific version field (`modelVersion`,
 * `libVersion`); pre-rename projects used the plural binding keys `metaModels` /
 * `architectures` and the type values `meta-model` / `architecture`. ManifestParser maps
 * all of these onto the current schema at parse time so such projects keep loading — and
 * resolving their bases — without a manual migration.
 */
interface LegacyManifestFields
{
  metaModel?: DependencyRef;
  metaModels?: DependencyRef[];
  architectures?: DependencyRef[];
  modelVersion?: string;
  libVersion?: string;
}

/** Parses `project.plexus`, upgrading any legacy shape to the current schema. */
export class ManifestParser
{
  // Parse a `project.plexus` JSON string into a typed manifest. A legacy (pre-plural)
  // manifest is normalized to the current schema; a current one passes through unchanged.
  public static Parse(json: string): ProjectManifest
  {
    return ManifestParser.Normalize(JSON.parse(json) as ProjectManifest & LegacyManifestFields);
  }

  // Map the legacy fields onto the current schema in place, then drop them. Current
  // fields already present win, so a half-migrated manifest keeps its current bindings:
  // the type value is canonicalized (`meta-model` → `ontology`, `architecture` →
  // `application`), the legacy plural keys `metaModels` / `architectures` and the singular
  // `metaModel` become `ontologies` / `applications`, and `modelVersion` / `libVersion`
  // become `packageVersion`.
  private static Normalize(raw: ProjectManifest & LegacyManifestFields): ProjectManifest
  {
    raw.type = ProjectVocabulary.CanonicalValue(raw.type) as ProjectType;
    if ((raw.ontologies === undefined || raw.ontologies.length === 0) && raw.metaModels !== undefined && raw.metaModels.length > 0)
    {
      raw.ontologies = raw.metaModels;
    }
    if ((raw.applications === undefined || raw.applications.length === 0) && raw.architectures !== undefined && raw.architectures.length > 0)
    {
      raw.applications = raw.architectures;
    }
    if ((raw.ontologies === undefined || raw.ontologies.length === 0) && raw.metaModel !== undefined)
    {
      raw.ontologies = [raw.metaModel];
    }
    const legacyVersion = raw.modelVersion ?? raw.libVersion;
    if (raw.packageVersion === undefined && legacyVersion !== undefined)
    {
      raw.packageVersion = legacyVersion;
    }
    delete raw.metaModel;
    delete raw.metaModels;
    delete raw.architectures;
    delete raw.modelVersion;
    delete raw.libVersion;
    return raw;
  }
}

/**
 * Parse a `project.plexus` JSON string into a typed manifest. The stable functional
 * entry point (published API); delegates to {@link ManifestParser.Parse}, so legacy
 * manifests are upgraded here too.
 */
export function parseManifest(json: string): ProjectManifest
{
  return ManifestParser.Parse(json);
}
