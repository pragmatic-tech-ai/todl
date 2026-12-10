// Generate src/solution-services/project-services/core/scaffold.generated.ts from the scaffold .md
// sources. Like the prelude, the agent-support docs must be string constants
// embedded in the module so they survive bundling to a single file (esbuild/CJS),
// where import.meta.url and sibling-file reads break. The .md files under
// scaffold/ stay the hand-editable source of truth; run this to sync.
import { readFileSync, writeFileSync } from "node:fs";

// Each entry: the exported constant name ← its scaffold .md source (relative to
// src/solution-services/project-services/core/scaffold/). Shared TODL docs first, then per-project-type
// CLAUDE.md roots and guides.
const SOURCES = [
  { name: "TODL_MANUAL_SOURCE", file: "todl-manual.md" },
  { name: "TODL_RULES_SOURCE", file: "todl-rules.md" },
  { name: "APP_CLAUDE_ROOT", file: "app/claude-root.md" },
  { name: "ONTOLOGY_CLAUDE_ROOT", file: "ontology/claude-root.md" },
  { name: "ONTOLOGY_GUIDE", file: "ontology/ontology-guide.md" },
  { name: "ONTOLOGY_NEW_CONCEPT", file: "ontology/new-concept.md" },
  { name: "LIBRARY_CLAUDE_ROOT", file: "library/claude-root.md" },
];

const read = (file) =>
  readFileSync(new URL(`../src/solution-services/project-services/core/scaffold/${file}`, import.meta.url), "utf8");

let out = "// GENERATED from src/solution-services/project-services/core/scaffold/*.md by scripts/gen-scaffold.mjs — do not edit by hand.\n";
for (const { name, file } of SOURCES) {
  out += `export const ${name} = ${JSON.stringify(read(file))};\n`;
}
writeFileSync(new URL("../src/solution-services/project-services/core/scaffold.generated.ts", import.meta.url), out);
console.log("wrote src/solution-services/project-services/core/scaffold.generated.ts");
