#!/usr/bin/env node
import { createConnection, ProposedFeatures } from "vscode-languageserver/node.js";
import { SolutionLanguageWorkspace } from "./solution-language-workspace.js";
import { TodlLanguageServer } from "./todl-language-server.js";

// The `todl-language-server` bin: start the thin JSON-RPC proxy over stdio. It
// composes the `solution-services/lsp` module and serves its ILanguageService to
// an external editor — the module does all analysis; this process is transport
// only. (#15)
export class Main
{
    public static Start(): void
    {
        // The transport is the client's choice on the command line (`--stdio`).
        const connection = createConnection(ProposedFeatures.all);
        new TodlLanguageServer(new SolutionLanguageWorkspace()).Listen(connection);
    }
}

Main.Start();
