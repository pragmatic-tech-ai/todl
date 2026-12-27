import {
    type Ask, type IPromptService, type IStorage, type StorageEntry,
} from "@pragmatic-tech-ai/todl-runtime";
import { NodeFsStorage } from "@pragmatic-tech-ai/todl-runtime/node";
import type { PackageSource } from "../domain/domain.js";
import { ProjectType } from "../solution-services/package-manager/manifest.js";
import type { IStorageProviderRegistry, IProjectFactoryRegistry } from "../solution-services/solution-manager/engine/host-services.js";
import {
    PROJECT_MANIFEST_FILENAME, type IProjectFactory, type ProjectFileFormat,
} from "../solution-services/project-services/core/project-factory.js";

// The host services the SolutionManagerService needs, as a language server has them: it reads
// projects and never writes, asks nobody anything, and publishes nothing.

// A folder of loose .todl files, presented as an application project so that it is analysed
// like one. Only the manifest is made up; everything else is the folder's own.
class LooseFolderStorage implements IStorage
{
    private static readonly ManifestVersion = 1;

    constructor(private readonly inner: IStorage, private readonly name: string) {}

    public get Root(): string { return this.inner.Root; }

    public ReadText(path: string): Promise<string>
    {
        if (path !== PROJECT_MANIFEST_FILENAME) return this.inner.ReadText(path);
        return Promise.resolve(JSON.stringify(
            { type: ProjectType.App, name: this.name, version: LooseFolderStorage.ManifestVersion }));
    }

    public ReadBytes(path: string): Promise<Uint8Array> { return this.inner.ReadBytes(path); }
    public WriteText(path: string, content: string): Promise<void> { return this.inner.WriteText(path, content); }
    public WriteBytes(path: string, bytes: Uint8Array): Promise<void> { return this.inner.WriteBytes(path, bytes); }
    public Exists(path: string): Promise<boolean> { return this.inner.Exists(path); }
    public Delete(path: string): Promise<void> { return this.inner.Delete(path); }
    public CreateDirectory(path: string): Promise<void> { return this.inner.CreateDirectory(path); }
    public Rename(from: string, to: string): Promise<void> { return this.inner.Rename(from, to); }
    public List(path: string): Promise<readonly StorageEntry[]> { return this.inner.List(path); }
}

export class WorkspaceStorages implements IStorageProviderRegistry
{
    private readonly loose = new Map<string, string>();

    /** Treats the folder at `location`, which has no manifest, as a project called `name`. */
    public AdoptLooseFolder(location: string, name: string): void
    {
        this.loose.set(location, name);
    }

    public CreateStorage(location: string): IStorage
    {
        const storage = new NodeFsStorage(location);
        const name = this.loose.get(location);
        return name === undefined ? storage : new LooseFolderStorage(storage, name);
    }
}

// Opening a project here only has to succeed: the language service reads its files itself. The
// product's factories write scaffold files on open, which a language server must not.
class ReadOnlyProjectFactory implements IProjectFactory
{
    private static readonly Refusal = "A language server does not create or save projects.";

    public readonly title = "Project";
    public readonly description = "A project opened for language services.";
    public readonly formats: readonly ProjectFileFormat[] = [];

    constructor(public readonly typeId: string) {}

    public createProject(): Promise<never>
    {
        return Promise.reject(new Error(ReadOnlyProjectFactory.Refusal));
    }

    public openProject(): ReturnType<IProjectFactory["openProject"]>
    {
        return Promise.resolve({} as Awaited<ReturnType<IProjectFactory["openProject"]>>);
    }

    public saveProject(): Promise<never>
    {
        return Promise.reject(new Error(ReadOnlyProjectFactory.Refusal));
    }
}

export class ReadOnlyProjectFactories implements IProjectFactoryRegistry
{
    public factoryFor(typeId: string): IProjectFactory
    {
        return new ReadOnlyProjectFactory(typeId);
    }

    public All(): readonly IProjectFactory[]
    {
        return Object.values(ProjectType).map((type) => new ReadOnlyProjectFactory(type));
    }
}

export class SilentPrompts implements IPromptService
{
    private static readonly Unanswerable = "A language server cannot ask the user.";

    public Ask<R>(_request: Ask<R>): Promise<R> { return Promise.reject(new Error(SilentPrompts.Unanswerable)); }
    public Confirm(): Promise<boolean> { return Promise.resolve(false); }
    public PickFolder(): Promise<undefined> { return Promise.resolve(undefined); }
    public PickFile(): Promise<undefined> { return Promise.resolve(undefined); }
    public PromptText(): Promise<undefined> { return Promise.resolve(undefined); }
    public Choose(): Promise<undefined> { return Promise.resolve(undefined); }
}

export class NoPublishedPackages implements PackageSource
{
    private static readonly Unavailable = "No package source is registered.";

    public resolve(): Promise<never> { return Promise.reject(new Error(NoPublishedPackages.Unavailable)); }
    public versions(): Promise<readonly string[]> { return Promise.resolve([]); }
}

