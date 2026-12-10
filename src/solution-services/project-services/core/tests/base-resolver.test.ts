import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { PackageKind, type PackageRef } from '../../../../publish/publish.js'
import type { TodlDocument } from '../../../../compiler-services/emit/json.js'
import type { IPackageSource, SourcedPackage } from '../../../todl-build-system/package-source.js'
import { RecursiveProjectReferencesResolver } from '../base-resolver.js'

// A source serving a fixed graph of compiled packages by id, so the resolver's uniform
// walk over ontologies + libraries can be exercised without any storage.
class MapSource implements IPackageSource
{
    constructor(private readonly byId: ReadonlyMap<string, SourcedPackage>) {}

    public TryGet(reference: PackageRef): Promise<SourcedPackage | undefined>
    {
        return Promise.resolve(this.byId.get(reference.id))
    }
}

function pkg(nodeId: string, deps: readonly PackageRef[] = []): SourcedPackage
{
    const doc: TodlDocument = { nodes: [{ id: nodeId, type: 'concept', attrs: {} } as never], edges: [] }
    return { Document: doc, Dependencies: deps }
}

const ref = (id: string, version = '1.0.0'): { id: string; version: string } => ({ id, version })

describe('RecursiveProjectReferencesResolver — multiple base references', () =>
{
    test('resolves every meta-model in a plural ontologies binding', async () =>
    {
        const source = new MapSource(new Map([
            ['core', pkg('CoreConcept')],
            ['extra', pkg('ExtraConcept')],
        ]))

        const { bases, problems } = await RecursiveProjectReferencesResolver.Resolve(source, {
            ontologies: [ref('core'), ref('extra')],
        })

        assert.deepEqual(problems, [])
        assert.equal(bases.length, 2)
        const ids = bases.flatMap((b) => b.nodes.map((n) => n.id))
        assert.ok(ids.includes('CoreConcept') && ids.includes('ExtraConcept'))
    })

    test('resolves meta-models and libraries together, transitively', async () =>
    {
        const source = new MapSource(new Map([
            ['core', pkg('CoreConcept')],
            ['ext', pkg('ExtConcept', [{ kind: PackageKind.Ontology, ...ref('core') }])], // ext depends on core
            ['lib', pkg('LibTerm', [{ kind: PackageKind.Ontology, ...ref('core') }])],
        ]))

        const { bases, problems } = await RecursiveProjectReferencesResolver.Resolve(source, {
            ontologies: [ref('ext')],
            libraries: [ref('lib')],
        })

        assert.deepEqual(problems, [])
        // ext + lib + core (deduped once despite both depending on it) = 3 bases.
        assert.equal(bases.length, 3)
    })

    test('resolves an architecture binding, transitively', async () =>
    {
        const source = new MapSource(new Map([
            ['child', pkg('ChildInstance')],
            ['parent', pkg('ParentInstance', [{ kind: PackageKind.App, ...ref('child') }])],
        ]))

        const { bases, problems } = await RecursiveProjectReferencesResolver.Resolve(source, {
            applications: [ref('parent')],
        })

        assert.deepEqual(problems, [])
        assert.equal(bases.length, 2)
        const ids = bases.flatMap((b) => b.nodes.map((n) => n.id))
        assert.ok(ids.includes('ParentInstance') && ids.includes('ChildInstance'))
    })

    test('labels an unresolved application as application, not ontology', async () =>
    {
        const source = new MapSource(new Map())

        const { problems } = await RecursiveProjectReferencesResolver.Resolve(source, {
            applications: [ref('ghost')],
        })

        assert.equal(problems.length, 1)
        assert.match(problems[0]!, /application "ghost@1\.0\.0" is not published/)
    })

    test('reports each unresolved reference without failing the others', async () =>
    {
        const source = new MapSource(new Map([['core', pkg('CoreConcept')]]))

        const { bases, problems } = await RecursiveProjectReferencesResolver.Resolve(source, {
            ontologies: [ref('core'), ref('missing')],
        })

        assert.equal(bases.length, 1)
        assert.equal(problems.length, 1)
        assert.match(problems[0]!, /missing/)
    })

    test('a dependency on todl.system is satisfied by the compile foundation, not fetched', async () =>
    {
        const source = new MapSource(new Map([
            ['owned', pkg('OwnedConcept', [{ kind: PackageKind.Ontology, ...ref('todl.system') }])],
        ]))

        const { bases, problems } = await RecursiveProjectReferencesResolver.Resolve(source, {
            ontologies: [ref('owned')],
        })

        assert.deepEqual(problems, [])
        assert.equal(bases.length, 1)
    })
})
