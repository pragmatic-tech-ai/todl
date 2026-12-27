import {
    type Connection, TextDocuments, TextDocumentSyncKind,
    type InitializeParams, type InitializeResult, type ServerCapabilities,
} from "vscode-languageserver/node.js";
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
        this.documents.onDidChangeContent((e) => this.Sync(connection, e.document));
        this.documents.onDidClose((e) => this.Reread(connection, this.paths.PathOf(e.document.uri)));
        connection.onDidChangeWatchedFiles(async (p) =>
        {
            for (const change of p.changes)
            {
                const path = this.paths.PathOf(change.uri);
                // An open buffer is newer than the file.
                if (this.documents.get(change.uri) === undefined) await this.Reread(connection, path);
            }
        });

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

        this.documents.listen(connection);
        connection.listen();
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
        for (const problem of this.workspace.Problems) connection.console.warn(problem);
    }

    private async Reread(connection: Connection, path: string): Promise<void>
    {
        if (!await this.workspace.Reread(path)) return;
        for (const problem of this.workspace.Problems) connection.console.warn(problem);
        for (const document of this.documents.all())
        {
            this.Service.DidChange(this.paths.PathOf(document.uri), document.getText());
        }
        for (const document of this.documents.all()) await this.Publish(connection, document);
    }

    // The edited document's text goes to the service; once it has settled, the problems of
    // every open document are sent, since one file's change can mend or break another.
    private async Sync(connection: Connection, document: TextDocument): Promise<void>
    {
        this.Service.DidChange(this.paths.PathOf(document.uri), document.getText());
        const version = document.version;
        await this.Publish(connection, document);
        for (const other of this.documents.all())
        {
            // A newer change publishes everything itself.
            if (this.documents.get(document.uri)?.version !== version) return;
            if (other.uri !== document.uri) await this.Publish(connection, other);
        }
    }

    private async Publish(connection: Connection, document: TextDocument): Promise<void>
    {
        const version = document.version;
        const service = this.Service;
        await service.WhenIdle();
        const found = await service.DiagnosticsFor(this.paths.PathOf(document.uri));
        if (this.documents.get(document.uri)?.version !== version) return;
        const diagnostics = found.map((diagnostic) => diagnostic.relatedInformation === undefined ? diagnostic : {
            ...diagnostic,
            relatedInformation: diagnostic.relatedInformation.map(
                (related) => ({ ...related, location: this.results.Location(related.location) })),
        });
        connection.sendDiagnostics({ uri: document.uri, version, diagnostics });
    }

    private static IsRenameError(v: unknown): v is RenameError
    {
        return typeof v === "object" && v !== null && typeof (v as RenameError).Error === "string";
    }
}
