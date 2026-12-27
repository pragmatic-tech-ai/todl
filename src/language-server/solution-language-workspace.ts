import type { ILanguageService } from "../solution-services/lsp/host/i-language-service.js";
import type { ILanguageWorkspace, LanguageWorkspaceRequest } from "../solution-services/lsp/host/i-language-workspace.js";
import type { SolutionLanguageService } from "../solution-services/lsp/index.js";
import { parseManifest } from "../solution-services/package-manager/manifest.js";
import { PROJECT_MANIFEST_FILENAME } from "../solution-services/project-services/core/project-factory.js";
import { DocumentPaths } from "./document-paths.js";
import { LspCompositionRoot } from "./lsp-composition-root.js";
import { WorkspaceDiscovery } from "./workspace-discovery.js";

// The workspace of a language server: the projects of the folders the client opened, held by a
// SolutionManagerService, and the language service over them. A change to which projects there
// are composes both again from nothing, which keeps one way of loading. Loads run one after
// another, each reading what is on disk when it starts, so the last one to finish is the newest.
export class SolutionLanguageWorkspace implements ILanguageWorkspace
{
    private readonly paths = new DocumentPaths();
    private readonly discovery = new WorkspaceDiscovery(this.paths);
    private request: LanguageWorkspaceRequest = { Folders: [] };
    private root = new LspCompositionRoot();
    private service: SolutionLanguageService | undefined;
    private problems: string[] = [];
    // The last load asked for, and the one among them that has not started yet.
    private tail: Promise<void> = Promise.resolve();
    private queued: Promise<void> | undefined;

    public get Service(): ILanguageService
    {
        return this.Current();
    }

    public get Problems(): readonly string[]
    {
        const failure = this.service?.LastGraphBuildError;
        return failure === undefined
            ? this.problems
            : [...this.problems, `The solution cannot be analysed as a whole: ${failure}`];
    }

    public async Open(request: LanguageWorkspaceRequest): Promise<void>
    {
        this.request = request;
        await this.Load();
    }

    public async Reread(path: string): Promise<boolean>
    {
        if (WorkspaceDiscovery.DefinesMembers(path))
        {
            await this.Load();
            return true;
        }
        this.Current().DidDelete(path);
        return false;
    }

    private Current(): SolutionLanguageService
    {
        this.service ??= this.root.LanguageService();
        return this.service;
    }

    // A load that has not started yet will see this change too, so it serves the caller.
    private Load(): Promise<void>
    {
        if (this.queued !== undefined) return this.queued;
        const load = this.tail.then(() =>
        {
            this.queued = undefined;
            return this.Compose();
        });
        this.queued = load;
        this.tail = load.catch(() => undefined);
        return load;
    }

    /** Lets go of what is loaded, its file watchers included. */
    public dispose(): void
    {
        this.service?.dispose();
        this.service = undefined;
        this.root.Provider.dispose();
    }

    private async Compose(): Promise<void>
    {
        const root = new LspCompositionRoot(this.request.PackageStore);
        const problems: string[] = [];
        const manager = root.Manager();
        const opened = new Set<string>();
        const identities = new Map<string, string>();
        for (const folder of this.request.Folders)
        {
            const found = await this.discovery.Discover(folder);
            problems.push(...found.Problems);
            const projects = [...found.Projects];
            if (found.LooseFolder !== undefined)
            {
                root.Storages.AdoptLooseFolder(found.LooseFolder.Path, found.LooseFolder.Name);
                projects.push(found.LooseFolder.Path);
            }
            for (const project of projects)
            {
                const key = this.paths.Key(project);
                if (opened.has(key)) continue;
                opened.add(key);
                const identity = await SolutionLanguageWorkspace.IdentityOf(root, project);
                const first = identity === undefined ? undefined : identities.get(identity);
                if (first !== undefined)
                {
                    problems.push(`The project at ${project} is left out: the project at ${first} is also called ${identity}.`);
                    continue;
                }
                if (identity !== undefined) identities.set(identity, project);
                try
                {
                    await manager.OpenProject(project);
                }
                catch (error)
                {
                    problems.push(`Cannot open the project at ${project}: ${String(error)}`);
                }
            }
        }
        // Taken now, not when the load began: it may have been built in the meantime.
        const previousRoot = this.root;
        const previous = this.service;
        this.root = root;
        this.service = undefined;
        this.problems = problems;
        previous?.dispose();
        previousRoot.Provider.dispose();
    }

    // The id the project's nodes are known by, which the graph holds only once; undefined when
    // the manifest cannot be read, which opening the project then reports.
    private static async IdentityOf(root: LspCompositionRoot, project: string): Promise<string | undefined>
    {
        try
        {
            const manifest = parseManifest(await root.Storages.CreateStorage(project).ReadText(PROJECT_MANIFEST_FILENAME));
            return manifest.id ?? manifest.name;
        }
        catch
        {
            return undefined;
        }
    }
}
