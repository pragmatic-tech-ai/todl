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

    private readonly clientUris = new Map<string, string>();

    /** A path with forward slashes, an upper-case drive letter and no trailing separator. */
    public static Normalize(path: string): string
    {
        let normal = path.replace(/\\/g, DocumentPaths.Separator)
            .replace(DocumentPaths.DriveLetter, (_match, drive: string) => `${drive.toUpperCase()}:`);
        while (normal.length > 1 && normal.endsWith(DocumentPaths.Separator) && !normal.endsWith(":/"))
            normal = normal.slice(0, -1);
        return normal;
    }

    /** The path a URI names; a URI that names no file is its own name. */
    public PathOf(uri: string): string
    {
        if (!uri.startsWith(DocumentPaths.FileScheme)) return uri;
        const path = DocumentPaths.Normalize(fileURLToPath(uri));
        this.clientUris.set(path, uri);
        return path;
    }

    /** The URI of a name the service used. */
    public UriOf(path: string): string
    {
        const known = this.clientUris.get(path);
        if (known !== undefined) return known;
        return DocumentPaths.AbsolutePath.test(path) ? pathToFileURL(path).href : path;
    }
}
