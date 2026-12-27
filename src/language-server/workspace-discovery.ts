import { readdir, readFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { SolutionManifest } from "../solution-services/solution-manager/engine/solution-manifest.js";
import { PROJECT_MANIFEST_FILENAME } from "../solution-services/project-services/core/project-factory.js";
import { DocumentPaths } from "./document-paths.js";

/** The projects of one workspace folder. */
export interface DiscoveredProjects
{
    /** The folders holding the projects. */
    readonly Projects: readonly string[];
    /** Set when the folder has no project at all and is itself to be read as one. */
    readonly LooseFolder?: { readonly Path: string; readonly Name: string };
    readonly Problems: readonly string[];
}

// Finds the projects in a folder the client opened: the members of its solution files; else the
// folder itself when it is a project; else the projects below it; else the folder as a loose one.
export class WorkspaceDiscovery
{
    public static readonly SolutionExtension = ".pksln";
    private static readonly ScanDepth = 3;
    private static readonly SkippedFolders: ReadonlySet<string> = new Set(["node_modules", "dist"]);
    private static readonly HiddenPrefix = ".";
    private static readonly Encoding = "utf8";

    /** Whether a change to the file at `path` can change which projects there are. */
    public static DefinesMembers(path: string): boolean
    {
        return path.endsWith(WorkspaceDiscovery.SolutionExtension) || basename(path) === PROJECT_MANIFEST_FILENAME;
    }

    public async Discover(folder: string): Promise<DiscoveredProjects>
    {
        const problems: string[] = [];
        const entries = await this.Entries(folder, problems);
        const solutions = entries
            .filter((e) => e.isFile() && e.name.endsWith(WorkspaceDiscovery.SolutionExtension))
            .map((e) => e.name)
            .sort();
        if (solutions.length > 0)
        {
            const members = new Set<string>();
            for (const file of solutions) await this.AddMembers(folder, file, members, problems);
            return { Projects: [...members], Problems: problems };
        }
        const projects = await this.Scan(folder, 0, problems);
        if (projects.length > 0) return { Projects: projects, Problems: problems };
        return { Projects: [], LooseFolder: { Path: folder, Name: basename(folder) }, Problems: problems };
    }

    private async Entries(folder: string, problems: string[])
    {
        try
        {
            return await readdir(folder, { withFileTypes: true });
        }
        catch (error)
        {
            problems.push(`Cannot read ${folder}: ${String(error)}`);
            return [];
        }
    }

    private async AddMembers(folder: string, file: string, members: Set<string>, problems: string[]): Promise<void>
    {
        try
        {
            const manifest = SolutionManifest.parse(await readFile(resolve(folder, file), WorkspaceDiscovery.Encoding));
            for (const member of manifest.members) members.add(DocumentPaths.Normalize(resolve(folder, member.path)));
        }
        catch (error)
        {
            problems.push(`Cannot read the solution ${file}: ${String(error)}`);
        }
    }

    // A project's own folders are not searched for further projects.
    private async Scan(folder: string, depth: number, problems: string[]): Promise<string[]>
    {
        const entries = await this.Entries(folder, problems);
        if (entries.some((e) => e.isFile() && e.name === PROJECT_MANIFEST_FILENAME)) return [folder];
        if (depth >= WorkspaceDiscovery.ScanDepth) return [];
        const found: string[] = [];
        for (const entry of entries)
        {
            if (!entry.isDirectory() || entry.name.startsWith(WorkspaceDiscovery.HiddenPrefix)) continue;
            if (WorkspaceDiscovery.SkippedFolders.has(entry.name)) continue;
            found.push(...await this.Scan(DocumentPaths.Normalize(resolve(folder, entry.name)), depth + 1, problems));
        }
        return found;
    }
}
