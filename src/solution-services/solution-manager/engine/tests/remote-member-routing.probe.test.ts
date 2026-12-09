import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    FakeStorage,
    Ask,
    ConfirmAsk,
    DurableApplicationStoreKey,
    type IPromptService,
    type IServiceProvider,
    type IStorage,
    type StorageEntry,
} from '@pragmatic-tech-ai/todl-runtime';
import { SolutionManagerService } from '../solution-manager-service.js';
import { ProjectLifecycle } from '../project-lifecycle.js';
import { type IStorageProviderRegistry, type IProjectFactoryRegistry } from '../host-services.js';
import { FakeProjectFactory } from './fake-project-factory.js';
import { PROJECT_MANIFEST_FILENAME } from '../../../project-services/core/project-factory.js';
import { ProjectType } from '../../../package-manager/manifest.js';
import { Project, ProjectNode, ProjectNodeKind } from '../../../project-services/core/project.js';

// PROBE: does the engine route a REMOTE (dev-environment://) solution's members
// correctly? The stub registry mirrors plexus-core's StorageService routing:
//   dev-environment://  -> RemoteStub (root IGNORED, paths forwarded VERBATIM to one shared "server" Map)
//   anything else       -> per-location local store.

class RemoteStub implements IStorage
{
    constructor(private readonly server: Map<string, string>, private readonly root: string) {}
    public get Root(): string { return this.root; }
    public async ReadText(path: string): Promise<string>
    {
        const v = this.server.get(path);
        if (v === undefined) throw new Error(`ENOENT (server): ${path}`);
        return v;
    }
    public async ReadBytes(path: string): Promise<Uint8Array>
    {
        return new TextEncoder().encode(await this.ReadText(path));
    }
    public async WriteText(path: string, content: string): Promise<void> { this.server.set(path, content); }
    public async WriteBytes(path: string, bytes: Uint8Array): Promise<void>
    {
        this.server.set(path, new TextDecoder().decode(bytes));
    }
    public async Exists(path: string): Promise<boolean>
    {
        if (this.server.has(path)) return true;
        return [...this.server.keys()].some((k) => k.startsWith(`${path}/`));
    }
    public async Delete(path: string): Promise<void>
    {
        for (const k of [...this.server.keys()])
        {
            if (k === path || k.startsWith(`${path}/`)) this.server.delete(k);
        }
    }
    public async CreateDirectory(path: string): Promise<void>
    {
        if (path !== '') this.server.set(`${path}/`, '');   // dir marker, keyed verbatim
    }
    public async Rename(from: string, to: string): Promise<void>
    {
        for (const k of [...this.server.keys()])
        {
            if (k === from || k.startsWith(`${from}/`))
            {
                this.server.set(to + k.slice(from.length), this.server.get(k)!);
                this.server.delete(k);
            }
        }
    }
    public async List(path: string): Promise<readonly StorageEntry[]>
    {
        const prefix = path === '' ? '' : `${path.replace(/\/+$/, '')}/`;
        const out = new Map<string, boolean>();
        for (const k of this.server.keys())
        {
            if (!k.startsWith(prefix) || k === prefix) continue;
            const rest = k.slice(prefix.length);
            const i = rest.indexOf('/');
            if (i < 0) out.set(rest, out.get(rest) ?? false);
            else out.set(rest.slice(0, i), true);
        }
        return [...out].map(([Name, IsDirectory]) => ({ Name, IsDirectory }));
    }
}

class RoutingRegistry implements IStorageProviderRegistry
{
    public static readonly RemoteScheme = 'dev-environment://';
    public readonly Recorded: string[] = [];
    public readonly Server = new Map<string, string>();
    public readonly Locals = new Map<string, FakeStorage>();

    public CreateStorage(location: string): IStorage
    {
        this.Recorded.push(location);
        if (location.startsWith(RoutingRegistry.RemoteScheme))
        {
            return new RemoteStub(this.Server, RoutingRegistry.RootOf(location));
        }
        const s = this.Locals.get(location) ?? new FakeStorage(location);
        this.Locals.set(location, s);
        return s;
    }

    // 'dev-environment://<env>/<rest...>' -> '<rest...>'
    public static RootOf(location: string): string
    {
        const after = location.slice(RoutingRegistry.RemoteScheme.length);
        const i = after.indexOf('/');
        return i < 0 ? '' : after.slice(i + 1);
    }
}

// FakeProjectFactory.createProject writes no manifest; real factories do. Write it
// so ProjectLifecycle's subsequent OpenProject has something to read.
class ManifestWritingFactory extends FakeProjectFactory
{
    async createProject(storage: IStorage, name: string): Promise<Project>
    {
        await storage.WriteText(PROJECT_MANIFEST_FILENAME, JSON.stringify({ type: 'architecture', name, version: 1 }));
        await storage.WriteText('model.todl', '// new');
        return new Project('fake', name, storage.Root, new ProjectNode(name, '', ProjectNodeKind.Folder));
    }
}

class Prompts implements IPromptService
{
    async Ask<R>(request: Ask<R>): Promise<R>
    {
        if (request instanceof ConfirmAsk) return true as R;
        throw new Error('unhandled');
    }
    Confirm(): Promise<boolean> { return Promise.resolve(true); }
    PickFolder(): Promise<string | undefined> { return Promise.resolve(undefined); }
    PickFile(): Promise<string | undefined> { throw new Error('nyi'); }
    PromptText(): Promise<string | undefined> { throw new Error('nyi'); }
    Choose<T>(): Promise<T | undefined> { throw new Error('nyi'); }
}

class Harness
{
    public readonly registry = new RoutingRegistry();
    public readonly svc: SolutionManagerService;
    public readonly provider: IServiceProvider;

    constructor(factory: FakeProjectFactory)
    {
        const factories: IProjectFactoryRegistry = {
            factoryFor: (type: string) => (type === 'architecture' ? factory : undefined),
            All: () => [],
        } as IProjectFactoryRegistry;
        const prompts = new Prompts();
        const packages = { resolve: async () => { throw new Error('no compose'); } };
        this.provider = {
            get: (token: unknown) => (token === DurableApplicationStoreKey ? undefined : undefined),
            getRequired: (token: unknown) =>
            {
                if (token === SolutionManagerService.StorageRegistryKey) return this.registry;
                if (token === SolutionManagerService.ProjectFactoryRegistryKey) return factories;
                if (token === SolutionManagerService.PromptServiceKey) return prompts;
                if (token === SolutionManagerService.PackageSourceKey) return packages;
                throw new Error('unexpected service key');
            },
            has: () => true,
        } as unknown as IServiceProvider;
        this.svc = new SolutionManagerService(this.provider);
    }

    public SeedRemoteSolution(): void
    {
        const s = this.registry.Server;
        s.set('orders.pksln', JSON.stringify({
            kind: 'todl-solution', version: 1, name: 'orders',
            members: [{ path: 'app', type: 'architecture' }], settings: {}, bags: {},
        }));
        s.set(`app/${PROJECT_MANIFEST_FILENAME}`, JSON.stringify({ type: 'architecture', name: 'app', version: 1 }));
        s.set('app/model.todl', '// app');
    }
}

test('A: remote solution members are the solution storage scoped under their relative path', async () => {
    const h = new Harness(new FakeProjectFactory());
    h.SeedRemoteSolution();
    await h.svc.OpenSolution('dev-environment://dev/orders');

    const members = h.svc.ActiveSolution!.Members.ToArray();
    assert.equal(members.length, 1);
    const m = members[0]!;
    assert.equal(m.Storage!.Root, 'orders/app');
    assert.equal(await m.Storage!.ReadText('model.todl'), '// app');
    assert.ok(await m.Storage!.Exists(PROJECT_MANIFEST_FILENAME));
    assert.deepEqual(h.registry.Recorded, ['dev-environment://dev/orders']);
    assert.ok(!h.registry.Recorded.some((l) => l.startsWith('dev-environment:/') && !l.startsWith('dev-environment://')));
    assert.equal(h.registry.Locals.size, 0);
});

test('B: ProjectLifecycle.CreateProject with no location creates into the open remote solution', async () =>
{
    const h = new Harness(new ManifestWritingFactory());
    h.SeedRemoteSolution();
    await h.svc.OpenSolution('dev-environment://dev/orders');
    const lifecycle = new ProjectLifecycle(h.provider, h.svc);

    const out = await lifecycle.CreateProject({ type: ProjectType.Architecture, name: 'newproj', bindings: {} });
    assert.equal(out.created, true);
    if (!out.created) return;

    // Files landed in the SERVER map under newproj/, not on a local store.
    assert.ok(h.registry.Server.has(`newproj/${PROJECT_MANIFEST_FILENAME}`));
    assert.ok(h.registry.Server.has('newproj/model.todl'));
    assert.equal(h.registry.Locals.size, 0);

    assert.equal(out.member.Ref.path, 'newproj');
    assert.equal(await out.member.Storage!.ReadText('model.todl'), '// new');
    h.registry.Server.set('newproj/model.todl', '// changed on server');
    assert.equal(await out.member.Storage!.ReadText('model.todl'), '// changed on server');

    // The solution manifest persisted on the server lists the new member.
    const manifest = JSON.parse(h.registry.Server.get('orders.pksln')!);
    assert.ok(manifest.members.some((m: { path: string }) => m.path === 'newproj'));
});
