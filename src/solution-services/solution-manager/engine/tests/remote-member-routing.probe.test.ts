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

test('A: open existing remote solution with nested member', async () => {
    const h = new Harness(new FakeProjectFactory());
    h.SeedRemoteSolution();
    await h.svc.OpenSolution('dev-environment://dev/orders');
    console.log('A recorded CreateStorage:', JSON.stringify(h.registry.Recorded));

    const members = h.svc.ActiveSolution!.Members.ToArray();
    const m = members[0]!;
    console.log('A member resolved:', m.IsResolved, 'status:', m.Status, 'error:', m.Error,
        'member.Storage.Root:', m.Storage?.Root, 'local stores:', JSON.stringify([...h.registry.Locals.keys()]));

    // Solution storage itself is the remote one.
    assert.equal(h.registry.Recorded[0], 'dev-environment://dev/orders');
    // The member location is the COLLAPSED form (scheme '//' lost) - joinPosix bug.
    assert.ok(h.registry.Recorded.includes('dev-environment:/dev/orders/app'));
    assert.ok(!h.registry.Recorded.includes('dev-environment://dev/orders/app'));
    // Collapsed location no longer starts with 'dev-environment://' so it routes LOCAL.
    assert.deepEqual([...h.registry.Locals.keys()], ['dev-environment:/dev/orders/app']);
    assert.equal(members.length, 1);
    console.log('A member read from LOCAL store (empty) =>', m.IsResolved ? 'resolved (fake factory does not read)' : 'unresolved');
});

test('A2: the collapsed member store is empty/local, not the server', async () => {
    const h = new Harness(new FakeProjectFactory());
    h.SeedRemoteSolution();
    await h.svc.OpenSolution('dev-environment://dev/orders');
    const m = h.svc.ActiveSolution!.Members.ToArray()[0]!;
    // Server holds the member manifest, but the member's storage cannot see it.
    assert.ok(h.registry.Server.has(`app/${PROJECT_MANIFEST_FILENAME}`));
    assert.equal(await m.Storage!.Exists(PROJECT_MANIFEST_FILENAME), false);
    assert.equal(await m.Storage!.Exists('model.todl'), false);
});

test('B: ProjectLifecycle.CreateProject into an open remote solution', async () => {
    const h = new Harness(new ManifestWritingFactory());
    h.SeedRemoteSolution();
    await h.svc.OpenSolution('dev-environment://dev/orders');
    h.registry.Recorded.length = 0;
    const serverBefore = new Set(h.registry.Server.keys());

    const lc = new ProjectLifecycle(h.provider, h.svc);
    const out = await lc.CreateProject({
        type: 'architecture', name: 'newproj', location: 'dev-environment://dev/orders', bindings: {},
    });
    const added = [...h.registry.Server.keys()].filter((k) => !serverBefore.has(k));
    console.log('B recorded CreateStorage:', JSON.stringify(h.registry.Recorded));
    console.log('B outcome:', JSON.stringify(out, (k, v) => (k === 'member' ? '[member]' : v)));
    console.log('B new server keys:', JSON.stringify(added));
    console.log('B local stores:', JSON.stringify([...h.registry.Locals.keys()]));
    if (out.created)
    {
        console.log('B member path:', out.member.Ref.path, 'resolved:', out.member.IsResolved, 'root:', out.member.Storage?.Root);
    }

    // Create-time storages are correct-scheme remote (Join keeps '//'): root IGNORED
    // by RemoteFileStorage, so the project's files land at the solution ROOT.
    assert.ok(h.registry.Recorded.includes('dev-environment://dev/orders/newproj'));
    assert.ok(added.includes(PROJECT_MANIFEST_FILENAME), 'manifest landed at server root, not newproj/');
    assert.ok(!added.includes(`newproj/${PROJECT_MANIFEST_FILENAME}`));
    assert.ok(added.includes('model.todl'));
    assert.ok(added.includes('newproj/'), 'directory marker created at newproj (CreateDirectory on location storage)');
    // Re-open binds a phantom LOCAL store: solution Root is 'orders' (RootOf), the absolute remote location is
    // not under that root, so memberStorageFor joins it under 'orders' -> collapsed, local.
    assert.ok(h.registry.Recorded.includes('orders/dev-environment:/dev/orders/newproj'));
    assert.ok(h.registry.Locals.has('orders/dev-environment:/dev/orders/newproj'));
});
