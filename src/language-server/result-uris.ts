import type { CodeAction, Location, WorkspaceEdit, WorkspaceSymbol } from "vscode-languageserver-types";
import type { DocumentPaths } from "./document-paths.js";

// Turns the paths inside the service's answers into URIs.
export class ResultUris
{
    constructor(private readonly paths: DocumentPaths) {}

    public Location(location: Location): Location
    {
        return { ...location, uri: this.paths.UriOf(location.uri) };
    }

    public Edit(edit: WorkspaceEdit): WorkspaceEdit
    {
        const result: WorkspaceEdit = { ...edit };
        if (edit.changes !== undefined)
        {
            result.changes = Object.fromEntries(
                Object.entries(edit.changes).map(([path, edits]) => [this.paths.UriOf(path), edits]));
        }
        if (edit.documentChanges !== undefined)
        {
            result.documentChanges = edit.documentChanges.map((change) =>
                "textDocument" in change
                    ? { ...change, textDocument: { ...change.textDocument, uri: this.paths.UriOf(change.textDocument.uri) } }
                    : change);
        }
        return result;
    }

    public Symbol(symbol: WorkspaceSymbol): WorkspaceSymbol
    {
        return { ...symbol, location: { ...symbol.location, uri: this.paths.UriOf(symbol.location.uri) } };
    }

    public Action(action: CodeAction): CodeAction
    {
        return action.edit === undefined ? action : { ...action, edit: this.Edit(action.edit) };
    }
}
