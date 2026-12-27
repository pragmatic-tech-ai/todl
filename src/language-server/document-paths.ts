import { fileURLToPath, pathToFileURL } from "node:url";

// The language service names a document by its path (forward slashes); the protocol names it by a
// URI. This translates both ways and remembers how the client spelled each URI, so an answer
// about a document it opened carries exactly its spelling.
export class DocumentPaths
{
    private static readonly FileScheme = "file:";
    private static readonly AbsolutePath = /^(\/|[A-Za-z]:\/)/;
    private static readonly DriveLetter = /^\/?([a-z]):/i;
    private static readonly Separator = "/";

    private static readonly WindowsPlatform = "win32";

    // The client's spelling of each document it opened, by the key of its path.
    private readonly clientUris = new Map<string, string>();

    /** `foldsCase`: whether paths differing only in case name one file, as on Windows. */
    constructor(public readonly FoldsCase: boolean = process.platform === DocumentPaths.WindowsPlatform) {}

    /** A path with forward slashes, an upper-case drive letter and no trailing separator. */
    public static Normalize(path: string): string
    {
        let normal = path.replace(/\\/g, DocumentPaths.Separator)
            .replace(DocumentPaths.DriveLetter, (_match, drive: string) => `${drive.toUpperCase()}:`);
        while (normal.length > 1 && normal.endsWith(DocumentPaths.Separator) && !normal.endsWith(":/"))
            normal = normal.slice(0, -1);
        return normal;
    }

    /** What two spellings of one path have in common. */
    public Key(path: string): string
    {
        const normal = DocumentPaths.Normalize(path);
        return this.FoldsCase ? normal.toLowerCase() : normal;
    }

    /** The path a URI names; a URI that names no file on this machine is its own name. */
    public PathOf(uri: string): string
    {
        if (!uri.startsWith(DocumentPaths.FileScheme)) return uri;
        try
        {
            return DocumentPaths.Normalize(fileURLToPath(uri));
        }
        catch
        {
            // For instance a network share named on a system without such paths.
            return uri;
        }
    }

    /** Keeps the client's spelling of a document it opened. */
    public Remember(uri: string): void
    {
        this.clientUris.set(this.Key(this.PathOf(uri)), uri);
    }

    /** The URI of a name the service used. */
    public UriOf(path: string): string
    {
        const known = this.clientUris.get(this.Key(path));
        if (known !== undefined) return known;
        return DocumentPaths.AbsolutePath.test(path) ? pathToFileURL(path).href : path;
    }
}
