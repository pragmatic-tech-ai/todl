# Legacy fixtures (do NOT migrate)

These projects deliberately keep the PRE-RENAME on-disk schema (type `meta-model` /
`architecture`, binding keys `metaModels` / `architectures`). They are the regression
proof that `ManifestParser.Normalize` backward-reads legacy projects to the current
schema (ontology / application, `ontologies` / `applications`). Leave them unmigrated.
