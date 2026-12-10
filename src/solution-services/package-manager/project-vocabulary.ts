/**
 * One-way normalization of the legacy serialized project-type / package-kind strings
 * to their renamed forward values (meta-model → ontology, architecture → application).
 * Every read of a `type` / `kind` value coming off disk or out of a published
 * package.json routes through here so projects and packages authored before the rename
 * keep loading. Forward values and any unknown value pass through unchanged.
 */
export class ProjectVocabulary
{
    private static readonly LegacyMetaModel = "meta-model";
    private static readonly LegacyArchitecture = "architecture";
    private static readonly Ontology = "ontology";
    private static readonly Application = "application";

    private static readonly LegacyToForward: ReadonlyMap<string, string> = new Map(
    [
        [ProjectVocabulary.LegacyMetaModel, ProjectVocabulary.Ontology],
        [ProjectVocabulary.LegacyArchitecture, ProjectVocabulary.Application],
    ]);

    /** The canonical (forward) form of a serialized project-type or package-kind value. */
    public static CanonicalValue(raw: string): string
    {
        return ProjectVocabulary.LegacyToForward.get(raw) ?? raw;
    }
}
