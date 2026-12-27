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

// The server over a real workspace on disk.

interface Published { uri: string; version?: number; diagnostics: Diagnostic[] }

class Workspace
{
    public static readonly Good = "namespace app {\n    concept Component {\n    }\n}\n";
    public static readonly Broken = "namespace app {\n    concept Component {\n";

    private constructor(public readonly Root: string) {}

    public static async Create(t: TestContext, files: Record<string, string>): Promise<Workspace>
    {
        const root = await mkdtemp(join(tmpdir(), "todl-lsp-"));
        t.after(() => rm(root, { recursive: true, force: true }));
        const workspace = new Workspace(root);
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

    private constructor(private readonly connection: MessageConnection)
    {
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
        new TodlLanguageServer(new SolutionLanguageWorkspace()).Listen(server);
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

    // The next diagnostics of `uri` for the given version of it.
    public async Diagnostics(uri: string, version: number): Promise<Diagnostic[]>
    {
        for (;;)
        {
            const found = this.published.find((p) => p.uri === uri && p.version === version);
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
    const paths = new DocumentPaths();

    assert.equal(DocumentPaths.Normalize("c:\\work\\app\\"), "C:/work/app");
    assert.equal(paths.PathOf("file:///work/a%20b.todl"), "/work/a b.todl");
    assert.equal(paths.UriOf("/work/a b.todl"), "file:///work/a%20b.todl");
    assert.equal(paths.PathOf("untitled:1"), "untitled:1");
    assert.equal(paths.UriOf("todl-std:core.todl"), "todl-std:core.todl");
});
