import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { PassThrough } from "node:stream";
import { createConnection } from "vscode-languageserver/node.js";
import {
    StreamMessageReader, StreamMessageWriter, createMessageConnection, type MessageConnection,
} from "vscode-jsonrpc/node.js";
import type { Diagnostic } from "vscode-languageserver-types";
import { TodlLanguageServer } from "../todl-language-server.js";
import { SolutionLanguageWorkspace } from "../solution-language-workspace.js";
import { DocumentPaths } from "../document-paths.js";
import { WorkspaceDiscovery } from "../workspace-discovery.js";

// The server over a real workspace on disk.

interface Published { uri: string; version?: number; diagnostics: Diagnostic[] }

class Workspace
{
    public static readonly Good = "namespace app {\n    concept Component {\n    }\n}\n";
    public static readonly Broken = "namespace app {\n    concept Component {\n";

    public static readonly Base = "namespace app {\n    concept Base {\n    }\n}\n";
    public static readonly Derived = "namespace app {\n    concept Kid : Base {\n    }\n}\n";

    // Disposed before the folder is removed, so that nothing still watches it.
    public readonly Servers: { dispose(): void }[] = [];

    private constructor(public readonly Root: string) {}

    public static async Create(t: TestContext, files: Record<string, string>): Promise<Workspace>
    {
        const root = await mkdtemp(join(tmpdir(), "todl-lsp-"));
        const workspace = new Workspace(root);
        t.after(async () =>
        {
            for (const server of workspace.Servers) server.dispose();
            await rm(root, { recursive: true, force: true });
        });
        for (const [path, text] of Object.entries(files)) await workspace.Write(path, text);
        return workspace;
    }

    public static Manifest(name: string): string
    {
        return JSON.stringify({ type: "application", name, version: 1 });
    }

    public async Write(path: string, text: string): Promise<void>
    {
        await mkdir(dirname(join(this.Root, path)), { recursive: true });
        await writeFile(join(this.Root, path), text, "utf8");
    }

    public Uri(path: string): string
    {
        return pathToFileURL(join(this.Root, path)).href;
    }
}

class Client
{
    private readonly published: Published[] = [];
    private waiting: (() => void) | undefined;

    public readonly Messages: string[] = [];

    private constructor(private readonly connection: MessageConnection)
    {
        connection.onNotification("window/showMessage", (params: { message: string }) =>
        {
            this.Messages.push(params.message);
        });
        connection.onNotification("textDocument/publishDiagnostics", (params: Published) =>
        {
            this.published.push(params);
            this.waiting?.();
        });
    }

    public static async Start(workspace: Workspace): Promise<Client>
    {
        const toServer = new PassThrough();
        const toClient = new PassThrough();
        const server = createConnection(new StreamMessageReader(toServer), new StreamMessageWriter(toClient));
        const todl = new TodlLanguageServer(new SolutionLanguageWorkspace());
        workspace.Servers.push(todl);
        todl.Listen(server);
        const connection = createMessageConnection(new StreamMessageReader(toClient), new StreamMessageWriter(toServer));
        const client = new Client(connection);
        connection.listen();
        await connection.sendRequest("initialize", {
            processId: null, rootUri: pathToFileURL(workspace.Root).href, capabilities: {},
        });
        return client;
    }

    public Open(uri: string, text: string): Promise<void>
    {
        return this.connection.sendNotification("textDocument/didOpen",
            { textDocument: { uri, languageId: "todl", version: 1, text } });
    }

    public Replace(uri: string, version: number, text: string): Promise<void>
    {
        return this.connection.sendNotification("textDocument/didChange",
            { textDocument: { uri, version }, contentChanges: [{ text }] });
    }

    public Request<T>(method: string, params: object): Promise<T>
    {
        return this.connection.sendRequest(method, params) as Promise<T>;
    }

    public Close(uri: string): Promise<void>
    {
        return this.connection.sendNotification("textDocument/didClose", { textDocument: { uri } });
    }

    public Touch(uri: string): Promise<void>
    {
        return this.connection.sendNotification("workspace/didChangeWatchedFiles", { changes: [{ uri, type: 2 }] });
    }

    // The next diagnostics of `uri` for the given version of it.
    public Diagnostics(uri: string, version: number): Promise<Diagnostic[]>
    {
        return this.Published(uri, (p) => p.version === version);
    }

    // What is published from now on.
    public Forget(): void
    {
        this.published.length = 0;
    }

    public async Published(uri: string, matches: (p: Published) => boolean): Promise<Diagnostic[]>
    {
        for (;;)
        {
            const found = this.published.find((p) => p.uri === uri && matches(p));
            if (found !== undefined) return found.diagnostics;
            await new Promise<void>((resolve) => { this.waiting = resolve; });
        }
    }
}

test("a project's files are analysed: problems, folding and semantic tokens", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "project.plexus": Workspace.Manifest("app"),
        "model.todl": Workspace.Good,
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("model.todl");
    await client.Open(uri, Workspace.Good);

    assert.deepEqual(await client.Diagnostics(uri, 1), []);
    const folds = await client.Request<unknown[]>("textDocument/foldingRange", { textDocument: { uri } });
    assert.ok(folds.length > 0, "folding ranges");
    const tokens = await client.Request<{ data: number[] }>("textDocument/semanticTokens/full", { textDocument: { uri } });
    assert.ok(tokens.data.length > 0, "semantic tokens");

    await client.Replace(uri, 2, Workspace.Broken);

    assert.ok((await client.Diagnostics(uri, 2)).length > 0, "a problem for the unclosed block");
});

test("the members of a solution file are the projects", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "all.pksln": JSON.stringify({
            kind: "todl-solution", version: 1, name: "all",
            members: [{ path: "one", type: "application" }],
        }),
        "one/project.plexus": Workspace.Manifest("one"),
        "one/model.todl": Workspace.Broken,
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("one/model.todl");

    await client.Open(uri, Workspace.Broken);

    assert.ok((await client.Diagnostics(uri, 1)).length > 0);
});

test("a folder of loose files is analysed as one project", async (t) =>
{
    const workspace = await Workspace.Create(t, { "loose.todl": Workspace.Broken });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("loose.todl");

    await client.Open(uri, Workspace.Broken);

    assert.ok((await client.Diagnostics(uri, 1)).length > 0);
});

test("paths and URIs translate both ways, keeping the client's spelling", () =>
{
    const paths = new DocumentPaths(false);
    assert.equal(paths.PathOf("file:///work/%2F.todl"), "file:///work/%2F.todl");

    assert.equal(DocumentPaths.Normalize("c:\\work\\app\\"), "C:/work/app");
    assert.equal(paths.PathOf("file:///work/a%20b.todl"), "/work/a b.todl");
    paths.Remember("file:///work/a%20%62.todl");
    assert.equal(paths.UriOf("/work/a b.todl"), "file:///work/a%20%62.todl");
    assert.equal(paths.PathOf("untitled:1"), "untitled:1");
    assert.equal(paths.UriOf("todl-std:core.todl"), "todl-std:core.todl");
});

test("a URI that names no file here leaves the server running", async (t) =>
{
    const workspace = await Workspace.Create(t, { "loose.todl": Workspace.Broken });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("loose.todl");

    await client.Open("file:///odd%2Fname.todl", Workspace.Broken);
    await client.Open(uri, Workspace.Broken);

    assert.ok((await client.Diagnostics(uri, 1)).length > 0);
});

test("closing a file takes away the problems of its discarded text", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "project.plexus": Workspace.Manifest("app"),
        "model.todl": Workspace.Good,
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("model.todl");
    await client.Open(uri, Workspace.Broken);
    assert.ok((await client.Diagnostics(uri, 1)).length > 0);
    client.Forget();

    await client.Close(uri);

    assert.deepEqual(await client.Published(uri, (p) => p.version === undefined), []);
});

test("a file changed on disk is reflected in the open documents that depend on it", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "project.plexus": Workspace.Manifest("app"),
        "a.todl": Workspace.Base,
        "b.todl": Workspace.Derived,
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("b.todl");
    await client.Open(uri, Workspace.Derived);
    assert.deepEqual(await client.Diagnostics(uri, 1), []);
    client.Forget();

    await workspace.Write("a.todl", Workspace.Good);
    await client.Touch(workspace.Uri("a.todl"));

    await client.Published(uri, (p) => p.diagnostics.length > 0);
});

test("a change event spelled differently leaves the open buffer alone", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "project.plexus": Workspace.Manifest("app"),
        "model.todl": "",
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("model.todl");
    await client.Open(uri, Workspace.Good);
    await client.Diagnostics(uri, 1);

    await client.Touch(uri.replace("model.todl", "%6Dodel.todl"));
    const symbols = await client.Request<unknown[]>("textDocument/documentSymbol", { textDocument: { uri } });

    assert.ok(symbols.length > 0);
});

test("of two projects with one name the second is left out, and the user told", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "x/project.plexus": Workspace.Manifest("same"),
        "x/a.todl": Workspace.Base,
        "x/b.todl": Workspace.Derived,
        "y/project.plexus": Workspace.Manifest("same"),
        "y/c.todl": Workspace.Good,
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("x/b.todl");

    await client.Open(uri, Workspace.Derived);

    assert.deepEqual(await client.Diagnostics(uri, 1), []);
    assert.ok(client.Messages.some((m) => m.includes("also called same")), client.Messages.join("\n"));
});

test("a solution file that cannot be read does not turn analysis off", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "all.pksln": "<<<<<<< ours",
        "one/project.plexus": Workspace.Manifest("one"),
        "one/model.todl": Workspace.Broken,
    });
    const client = await Client.Start(workspace);
    const uri = workspace.Uri("one/model.todl");

    await client.Open(uri, Workspace.Broken);

    assert.ok((await client.Diagnostics(uri, 1)).length > 0);
    assert.ok(client.Messages.some((m) => m.includes("all.pksln")), client.Messages.join("\n"));
});

test("overlapping reloads end with what is on disk", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "one/project.plexus": Workspace.Manifest("one"),
        "one/model.todl": Workspace.Good,
    });
    const server = new SolutionLanguageWorkspace();
    workspace.Servers.push(server);
    await server.Open({ Folders: [DocumentPaths.Normalize(workspace.Root)] });

    await workspace.Write("two/project.plexus", Workspace.Manifest("two"));
    await workspace.Write("two/model.todl", "namespace two {\n    concept Second {\n    }\n}\n");
    const first = server.Reread(join(workspace.Root, "two/project.plexus"));
    await workspace.Write("three/project.plexus", Workspace.Manifest("three"));
    await workspace.Write("three/model.todl", "namespace three {\n    concept Third {\n    }\n}\n");
    const second = server.Reread(join(workspace.Root, "three/project.plexus"));

    assert.deepEqual(await Promise.all([first, second]), [true, true]);
    for (const member of ["two", "three"])
    {
        const path = DocumentPaths.Normalize(join(workspace.Root, member, "model.todl"));
        server.Service.DidChange(path, Workspace.Good);
        assert.ok((await server.Service.DocumentSymbols(path)).length > 0, member);
    }
});

test("where case does not tell files apart, members are spelled as the disk spells them", async (t) =>
{
    const workspace = await Workspace.Create(t, {
        "all.pksln": JSON.stringify({
            kind: "todl-solution", version: 1, name: "all",
            members: [{ path: "One", type: "application" }],
        }),
        "one/project.plexus": Workspace.Manifest("one"),
    });
    const paths = new DocumentPaths(true);

    const found = await new WorkspaceDiscovery(paths).Discover(DocumentPaths.Normalize(workspace.Root));

    assert.deepEqual(found.Projects, [DocumentPaths.Normalize(join(workspace.Root, "one"))]);
    assert.equal(paths.Key("/Work/A.todl"), paths.Key("/work/a.todl"));
});
