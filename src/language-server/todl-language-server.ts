import {
    type Connection, TextDocuments, TextDocumentSyncKind,
    MessageType, ShowMessageNotification,
    type InitializeParams, type InitializeResult, type ServerCapabilities,
} from "vscode-languageserver/node.js";
import type { IDisposable } from "@pragmatic-tech-ai/todl-runtime";
import { TextDocument } from "vscode-languageserver-textdocument";
import type { CodeActionParams, CompletionParams, DocumentSymbolParams, FoldingRangeParams,
    HoverParams, DefinitionParams, ReferenceParams, RenameParams, PrepareRenameParams,
    DocumentFormattingParams, SignatureHelpParams, SemanticTokensParams, WorkspaceSymbolParams } from "vscode-languageserver/node.js";
import type { ILanguageService } from "../solution-services/lsp/host/i-language-service.js";
import type { ILanguageWorkspace } from "../solution-services/lsp/host/i-language-workspace.js";
import type { RenameError } from "../solution-services/lsp/analysis/rename-provider.js";
import { SemanticTokensProvider } from "../solution-services/lsp/analysis/semantic-tokens-provider.js";
import { DocumentPaths } from "./document-paths.js";
import { ResultUris } from "./result-uris.js";

/** What a client may pass as `initializationOptions`. */
export interface TodlInitializationOptions
{
    /** A folder of published packages to resolve dependencies from. */
    packageStore?: string;
}

// A thin, out-of-process JSON-RPC LSP server: a TRANSPORT ADAPTER over the
// `solution-services/lsp` module. It owns no resolver and re-implements no
// analysis — every request delegates 1:1 to the workspace's ILanguageService, the
// same module an in-process host (Plexus/Monaco) consumes directly. External
// editors that cannot host the module in-process (a VS Code extension, the Mural
// editor, …) drive it over this transport instead. (#15)
export class TodlLanguageServer
{
    private static readonly PackageStoreVariable = "TODL_PACKAGE_STORE";

    private readonly documents = new TextDocuments(TextDocument);
    private readonly paths = new DocumentPaths();
    private readonly results = new ResultUris(this.paths);
    // The problems the client has been told of.
    private readonly told = new Set<string>();
    // The documents whose problems the client is showing.
    private readonly shown = new Set<string>();
    private watching: IDisposable | undefined;
    // The document edited last, whose problems are sent first.
    private edited: string | undefined;
    private publishing = false;
    private stale = false;

    constructor(private readonly workspace: ILanguageWorkspace) {}

    private get Service(): ILanguageService
    {
        return this.workspace.Service;
    }

    // Advertise exactly the capabilities the ILanguageService backs. Changes arrive as
    // ranges; the document store applies them and the service is given the whole text.
    private static Capabilities(): ServerCapabilities
    {
        return {
            textDocumentSync: TextDocumentSyncKind.Incremental,
            completionProvider: {},
            hoverProvider: true,
            definitionProvider: true,
            referencesProvider: true,
            renameProvider: { prepareProvider: true },
            documentSymbolProvider: true,
            foldingRangeProvider: true,
            workspaceSymbolProvider: true,
            signatureHelpProvider: { triggerCharacters: ["(", ","] },
            codeActionProvider: true,
            documentFormattingProvider: true,
            semanticTokensProvider: { legend: SemanticTokensProvider.Legend, full: true },
        };
    }

    // Wire every LSP handler to the service and begin listening on `connection`.
    public Listen(connection: Connection): void
    {
        connection.onInitialize(async (params: InitializeParams): Promise<InitializeResult> =>
        {
            await this.Open(connection, params);
            return { capabilities: TodlLanguageServer.Capabilities() };
        });

        // Live-buffer channel + push diagnostics. A newly opened document also raises the
        // change event.
        this.documents.onDidOpen((e) => this.paths.Remember(e.document.uri));
        this.documents.onDidChangeContent((e) => this.Run(connection, () => this.Sync(connection, e.document)));
        this.documents.onDidClose((e) => this.Run(connection, () => this.Closed(connection, e.document.uri)));
        connection.onDidChangeWatchedFiles((p) => this.Run(connection, () => this.Changed(
            connection,
            // An open buffer is newer than the file.
            p.changes.map((change) => this.paths.PathOf(change.uri)).filter((path) => !this.IsOpen(path)))));

        connection.onCompletion((p: CompletionParams) => this.Service.CompletionsAt(this.paths.PathOf(p.textDocument.uri), p.position));
        connection.onHover((p: HoverParams) => this.Service.HoverAt(this.paths.PathOf(p.textDocument.uri), p.position));
        connection.onDefinition(async (p: DefinitionParams) =>
        {
            const found = await this.Service.DefinitionAt(this.paths.PathOf(p.textDocument.uri), p.position);
            return found === null ? null : this.results.Location(found);
        });
        connection.onReferences(async (p: ReferenceParams) =>
        {
            const found = await this.Service.ReferencesAt(this.paths.PathOf(p.textDocument.uri), p.position, p.context.includeDeclaration);
            return found.map((location) => this.results.Location(location));
        });
        connection.onPrepareRename((p: PrepareRenameParams) => this.Service.PrepareRename(this.paths.PathOf(p.textDocument.uri), p.position));
        connection.onRenameRequest(async (p: RenameParams) =>
        {
            const edits = await this.Service.RenameEdits(this.paths.PathOf(p.textDocument.uri), p.position, p.newName);
            if (TodlLanguageServer.IsRenameError(edits)) throw new Error(edits.Error);
            return this.results.Edit(edits);
        });
        connection.onDocumentSymbol((p: DocumentSymbolParams) => this.Service.DocumentSymbols(this.paths.PathOf(p.textDocument.uri)));
        connection.onFoldingRanges((p: FoldingRangeParams) => this.Service.FoldingRanges(this.paths.PathOf(p.textDocument.uri)));
        connection.onWorkspaceSymbol(async (p: WorkspaceSymbolParams) =>
            (await this.Service.WorkspaceSymbols(p.query)).map((symbol) => this.results.Symbol(symbol)));
        connection.onSignatureHelp((p: SignatureHelpParams) => this.Service.SignatureHelpAt(this.paths.PathOf(p.textDocument.uri), p.position));
        connection.onCodeAction(async (p: CodeActionParams) =>
            (await this.Service.CodeActions(this.paths.PathOf(p.textDocument.uri), p.range, p.context.diagnostics))
                .map((action) => this.results.Action(action)));
        connection.onDocumentFormatting((p: DocumentFormattingParams) => this.Service.FormatDocument(this.paths.PathOf(p.textDocument.uri)));
        connection.languages.semanticTokens.on((p: SemanticTokensParams) => this.Service.SemanticTokens(this.paths.PathOf(p.textDocument.uri)));

        connection.onShutdown(() => this.dispose());

        this.documents.listen(connection);
        connection.listen();
    }

    /** Stops watching the workspace. */
    public dispose(): void
    {
        this.watching?.dispose();
        this.workspace.dispose();
    }

    // Loads the solution of the folders the client opened.
    private async Open(connection: Connection, params: InitializeParams): Promise<void>
    {
        const uris = params.workspaceFolders?.map((folder) => folder.uri)
            ?? (params.rootUri ? [params.rootUri] : []);
        const folders = uris.map((uri) => this.paths.PathOf(uri));
        if (folders.length === 0 && params.rootPath) folders.push(DocumentPaths.Normalize(params.rootPath));
        const options = (params.initializationOptions ?? {}) as TodlInitializationOptions;
        const store = options.packageStore ?? process.env[TodlLanguageServer.PackageStoreVariable];
        await this.workspace.Open(store ? { Folders: folders, PackageStore: store } : { Folders: folders });
        this.Watch(connection);
        this.Report(connection);
    }

    // A notification has nobody to answer to: a failure is logged and the server carries on.
    private Run(connection: Connection, work: () => Promise<void>): void
    {
        work().catch((error: unknown) => connection.console.error(String(error)));
    }

    // Problems are republished whenever the service's graph changes, also by files it watches
    // itself.
    private Watch(connection: Connection): void
    {
        this.watching?.dispose();
        this.watching = this.Service.GraphChanged.subscribe(
            () => this.Run(connection, () => this.PublishAll(connection)));
    }

    // Tells the user, once each, what of the workspace is not being analysed and why.
    private Report(connection: Connection): void
    {
        const current = new Set(this.workspace.Problems);
        for (const problem of this.told)
        {
            if (!current.has(problem)) this.told.delete(problem);
        }
        for (const problem of current)
        {
            if (this.told.has(problem)) continue;
            this.told.add(problem);
            connection.console.warn(problem);
            this.Run(connection, () => connection.sendNotification(
                ShowMessageNotification.type, { type: MessageType.Warning, message: problem }));
        }
    }

    private IsOpen(path: string): boolean
    {
        const key = this.paths.Key(path);
        return this.documents.all().some((document) => this.paths.Key(this.paths.PathOf(document.uri)) === key);
    }

    // Files changed on disk, or their buffers were closed.
    private async Changed(connection: Connection, paths: readonly string[]): Promise<void>
    {
        const reloaded = (await Promise.all(paths.map((path) => this.workspace.Reread(path)))).includes(true);
        if (reloaded)
        {
            // The new service has no buffers and nobody watching it.
            for (const document of this.documents.all())
            {
                this.Service.DidChange(this.paths.PathOf(document.uri), document.getText());
            }
            this.Watch(connection);
        }
        this.Report(connection);
        await this.PublishAll(connection);
    }

    private async Closed(connection: Connection, uri: string): Promise<void>
    {
        // What the client shows for it now is about the discarded buffer.
        this.shown.add(uri);
        const path = this.paths.PathOf(uri);
        await this.Changed(connection, this.IsOpen(path) ? [] : [path]);
    }

    // The edited document's text goes to the service; once it has settled, the problems of
    // every document are sent, since one file's change can mend or break another.
    private async Sync(connection: Connection, document: TextDocument): Promise<void>
    {
        this.Service.DidChange(this.paths.PathOf(document.uri), document.getText());
        this.edited = document.uri;
        await this.PublishAll(connection);
    }

    // Sends the problems of the open documents and of those the client still shows some for. A
    // request made while this runs starts it over, so what it sends last is current.
    private async PublishAll(connection: Connection): Promise<void>
    {
        this.stale = true;
        if (this.publishing) return;
        this.publishing = true;
        try
        {
            while (this.stale)
            {
                this.stale = false;
                const uris = new Set<string>(this.edited === undefined ? [] : [this.edited]);
                for (const document of this.documents.all()) uris.add(document.uri);
                for (const uri of this.shown) uris.add(uri);
                for (const uri of uris)
                {
                    await this.Publish(connection, uri);
                    if (this.stale) break;
                }
            }
        }
        finally
        {
            this.publishing = false;
        }
    }

    private async Publish(connection: Connection, uri: string): Promise<void>
    {
        const open = this.documents.get(uri);
        // Closed since it was edited, and nothing shown for it.
        if (open === undefined && !this.shown.has(uri)) return;
        const version = open?.version;
        const service = this.Service;
        await service.WhenIdle();
        const found = await service.DiagnosticsFor(this.paths.PathOf(uri));
        // Edited, closed or reloaded meanwhile: whatever did that publishes again.
        if (this.Service !== service || this.documents.get(uri)?.version !== version) return;
        this.Report(connection);
        if (found.length > 0) this.shown.add(uri);
        else this.shown.delete(uri);
        const diagnostics = found.map((diagnostic) => diagnostic.relatedInformation === undefined ? diagnostic : {
            ...diagnostic,
            relatedInformation: diagnostic.relatedInformation.map(
                (related) => ({ ...related, location: this.results.Location(related.location) })),
        });
        await connection.sendDiagnostics(
            version === undefined ? { uri, diagnostics } : { uri, version, diagnostics });
    }

    private static IsRenameError(v: unknown): v is RenameError
    {
        return typeof v === "object" && v !== null && typeof (v as RenameError).Error === "string";
    }
}
