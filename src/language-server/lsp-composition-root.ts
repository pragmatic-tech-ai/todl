import { CompositionRoot } from "@pragmatic-tech-ai/todl-runtime";
import { NodeFsStorage } from "@pragmatic-tech-ai/todl-runtime/node";
import { LspServicesEngine } from "../solution-services/lsp/index.js";
import { SolutionLanguageService } from "../solution-services/lsp/index.js";
import { SolutionManagerService } from "../solution-services/solution-manager/engine/solution-manager-service.js";
import { PackageStoreKey, StoragePackageStore } from "../solution-services/todl-build-system/package-store.js";
import {
    NoPublishedPackages, ReadOnlyProjectFactories, SilentPrompts, WorkspaceStorages,
} from "./workspace-services.js";

// Builds the language-service composition the out-of-process server drives: a plain
// CompositionRoot with the `solution-services/lsp` module applied, over the
// SolutionManagerService that holds the workspace's projects. The module is the single
// symbol authority — this host adds only what reading a workspace needs. (#15)
export class LspCompositionRoot extends CompositionRoot
{
    public readonly Storages = new WorkspaceStorages();

    constructor(packageStore?: string)
    {
        super();
        this.AddModule(LspServicesEngine);
        this.Provider.registerInstance(SolutionManagerService.StorageRegistryKey, this.Storages);
        this.Provider.registerInstance(SolutionManagerService.ProjectFactoryRegistryKey, new ReadOnlyProjectFactories());
        this.Provider.registerInstance(SolutionManagerService.PromptServiceKey, new SilentPrompts());
        this.Provider.registerInstance(SolutionManagerService.PackageSourceKey, new NoPublishedPackages());
        this.Provider.register(SolutionManagerService.Key, (provider) => new SolutionManagerService(provider));
        if (packageStore !== undefined)
        {
            this.Provider.registerInstance(PackageStoreKey, new StoragePackageStore(new NodeFsStorage(packageStore)));
        }
    }

    public Manager(): SolutionManagerService
    {
        return this.Provider.getRequired(SolutionManagerService.Key);
    }

    // Built on first use, so that the projects opened in the manager before are its members
    // from the start.
    public LanguageService(): SolutionLanguageService
    {
        return this.Provider.getRequired(SolutionLanguageService.Key);
    }
}
