import type { ILanguageService } from "../solution-services/lsp/host/i-language-service.js";
import type { ILanguageWorkspace, LanguageWorkspaceRequest } from "../solution-services/lsp/host/i-language-workspace.js";
import type { SolutionLanguageService } from "../solution-services/lsp/index.js";
import { LspCompositionRoot } from "./lsp-composition-root.js";
import { WorkspaceDiscovery } from "./workspace-discovery.js";

// The workspace of a language server: the projects of the folders the client opened, held by a
// SolutionManagerService, and the language service over them. A change to which projects there
// are composes both again from nothing, which keeps one way of loading.
export class SolutionLanguageWorkspace implements ILanguageWorkspace
{
    private readonly discovery = new WorkspaceDiscovery();
    private request: LanguageWorkspaceRequest = { Folders: [] };
    private root = new LspCompositionRoot();
    private service: SolutionLanguageService | undefined;
    private problems: string[] = [];

    public get Service(): ILanguageService
    {
        return this.Current();
    }

    public get Problems(): readonly string[]
    {
        return this.problems;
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

    private async Load(): Promise<void>
    {
        const previous = this.service;
        const root = new LspCompositionRoot(this.request.PackageStore);
        const problems: string[] = [];
        const manager = root.Manager();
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
        this.root = root;
        this.service = undefined;
        this.problems = problems;
        previous?.dispose();
    }
}
