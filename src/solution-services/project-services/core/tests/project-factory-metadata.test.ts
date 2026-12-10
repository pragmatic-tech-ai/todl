import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ServiceProvider } from '@pragmatic-tech-ai/todl-runtime'
import { OntologyProjectFactory } from '../../ontology-project/ontology-project-factory.js'
import { LibraryProjectFactory } from '../../library-project/library-project-factory.js'
import { AppProjectFactory } from '../../app-project/app-project-factory.js'

// Every project factory is self-describing: it carries the stable type id and the
// New-Project gallery display metadata (title + description) that used to live in a
// mural `ProjectFactoryDefinition`. The values below are the ones the retired
// `.projectFactories:` blocks declared.
test('each factory reports its self-describing type metadata', () => {
    const p = new ServiceProvider()

    const mm = new OntologyProjectFactory(p)
    assert.equal(mm.typeId, 'ontology')
    assert.equal(mm.title, 'Ontology')
    assert.equal(mm.description, 'Author and validate TODL ontology definitions.')

    const lib = new LibraryProjectFactory(p)
    assert.equal(lib.typeId, 'library')
    assert.equal(lib.title, 'Library Project')
    assert.equal(lib.description, 'Author a technology library (taxonomy) against an ontology.')

    const arch = new AppProjectFactory(p)
    assert.equal(arch.typeId, 'application')
    assert.equal(arch.title, 'Workspace')
    assert.equal(arch.description, '')
})
