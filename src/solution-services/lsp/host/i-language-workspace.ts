import type { ILanguageService } from "./i-language-service.js";

/** What the client told the server about its workspace. */
export interface LanguageWorkspaceRequest
{
    /** The workspace folders, as paths with forward slashes. */
    readonly Folders: readonly string[];
    /** A folder of published packages to resolve dependencies from. */
    readonly PackageStore?: string;
}

// The contract between a language server and the workspace it serves: the server says which
// folders the client opened and what changed on disk; the workspace loads the solution in them
// and hands out the language service over it. Documents are named by their paths.
export interface ILanguageWorkspace
{
    /** The service over what is loaded. A reload replaces it, so hosts must not keep it. */
    readonly Service: ILanguageService;
    /** What could not be loaded, for the host to log. */
    readonly Problems: readonly string[];
    /** Loads the solution in the folders, replacing what was loaded. */
    Open(request: LanguageWorkspaceRequest): Promise<void>;
    /**
     * A file changed on disk, or its buffer was closed: forget any buffer and read it again.
     * Answers true when that reloaded the workspace, so the host must send its open buffers again.
     */
    Reread(path: string): Promise<boolean>;
    /** Lets go of what is loaded, its file watchers included. */
    dispose(): void;
}
