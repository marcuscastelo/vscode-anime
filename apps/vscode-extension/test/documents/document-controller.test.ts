import { parseAnlDocument } from '@marucs-anime/anl-adapter'
import { describe, expect, it, vi } from 'vitest'

import { planNextEpisode } from '../../src/commands/next-episode-plan.js'
import {
  createDocumentController,
  type Scheduler,
} from '../../src/documents/document-controller.js'

const createManualScheduler = () => {
  const callbacks = new Map<number, () => void>()
  let nextHandle = 0
  const scheduler: Scheduler = {
    cancel: (handle) => {
      callbacks.delete(handle as number)
    },
    schedule: (callback) => {
      const handle = nextHandle++
      callbacks.set(handle, callback)
      return handle
    },
  }
  return {
    flush: () => {
      for (const [handle, callback] of [...callbacks]) {
        callbacks.delete(handle)
        callback()
      }
    },
    scheduler,
  }
}

describe('document controller', () => {
  it('exposes a location-free core history alongside editor parsing state', () => {
    const manual = createManualScheduler()
    const controller = createDocumentController({
      onParsed: () => undefined,
      parse: parseAnlDocument,
      scheduler: manual.scheduler,
    })
    controller.update({
      text: '12/10/2026\nFrieren:\n20:00 - 20:20 01',
      uri: 'file:///history.anl',
      version: 1,
    })
    expect(controller.get('file:///history.anl')?.history).toEqual([
      {
        kind: 'manual',
        watch: {
          showTitle: 'Frieren',
          episode: 1,
          completed: true,
          people: [],
          startedAt: { kind: 'local', date: '2026-10-12', time: '20:00' },
          endedAt: { kind: 'local', date: '2026-10-12', time: '20:20' },
        },
      },
    ])
  })

  it('parses initial documents synchronously', () => {
    const manual = createManualScheduler()
    const onParsed = vi.fn()
    const controller = createDocumentController({
      onParsed,
      parse: parseAnlDocument,
      scheduler: manual.scheduler,
    })
    controller.update({ text: '01/01/2022', uri: 'file:///a.anl', version: 1 })
    expect(controller.get('file:///a.anl')).toBeDefined()
    expect(onParsed).toHaveBeenCalledTimes(1)
  })

  it('keeps only the latest scheduled version', () => {
    const manual = createManualScheduler()
    const onParsed = vi.fn()
    const controller = createDocumentController({
      onParsed,
      parse: parseAnlDocument,
      scheduler: manual.scheduler,
    })

    controller.update({ text: '01/01/2022', uri: 'file:///a.anl', version: 1 }, 100)
    controller.update({ text: '02/01/2022', uri: 'file:///a.anl', version: 2 }, 100)
    manual.flush()

    expect(onParsed).toHaveBeenCalledTimes(1)
    expect(controller.get('file:///a.anl')?.version).toBe(2)
  })

  it('isolates documents and removes closed state', () => {
    const manual = createManualScheduler()
    const controller = createDocumentController({
      onParsed: () => undefined,
      parse: parseAnlDocument,
      scheduler: manual.scheduler,
    })
    controller.update({ text: '01/01/2022', uri: 'file:///a.anl', version: 1 })
    controller.update({ text: '02/01/2022', uri: 'file:///b.anl', version: 1 })
    manual.flush()

    expect(controller.get('file:///a.anl')?.result.document.dates[0]?.value).toBe('01/01/2022')
    expect(controller.get('file:///b.anl')?.result.document.dates[0]?.value).toBe('02/01/2022')
    controller.close('file:///a.anl')
    expect(controller.get('file:///a.anl')).toBeUndefined()
    expect(controller.get('file:///b.anl')).toBeDefined()
  })

  it('cancels every pending parse on dispose', () => {
    const manual = createManualScheduler()
    const onParsed = vi.fn()
    const controller = createDocumentController({
      onParsed,
      parse: parseAnlDocument,
      scheduler: manual.scheduler,
    })
    controller.update({ text: '', uri: 'file:///a.anl', version: 1 }, 100)
    controller.dispose()
    manual.flush()
    expect(onParsed).not.toHaveBeenCalled()
  })

  it('reuses the cached parse when the snapshot is unchanged', () => {
    const manual = createManualScheduler()
    const onParsed = vi.fn()
    const parse = vi.fn(parseAnlDocument)
    const controller = createDocumentController({ onParsed, parse, scheduler: manual.scheduler })
    const snapshot = { text: '01/04/2022', uri: 'file:///a.anl', version: 1 }

    controller.update(snapshot)
    const first = controller.synchronize(snapshot)
    const second = controller.synchronize(snapshot)

    expect(second).toBe(first)
    expect(parse).toHaveBeenCalledTimes(1)
    expect(onParsed).toHaveBeenCalledTimes(1)
  })

  it('reparses when the text changed without a version bump', () => {
    const manual = createManualScheduler()
    const parse = vi.fn(parseAnlDocument)
    const controller = createDocumentController({
      onParsed: () => undefined,
      parse,
      scheduler: manual.scheduler,
    })

    controller.update({ text: '01/04/2022', uri: 'file:///a.anl', version: 1 })
    const state = controller.synchronize({ text: '02/04/2022', uri: 'file:///a.anl', version: 1 })

    expect(state.result.document.dates[0]?.value).toBe('02/04/2022')
    expect(parse).toHaveBeenCalledTimes(2)
  })

  it('plans the next episode from the edited buffer while a debounced parse is pending', () => {
    const manual = createManualScheduler()
    const onParsed = vi.fn()
    const controller = createDocumentController({
      onParsed,
      parse: parseAnlDocument,
      scheduler: manual.scheduler,
    })
    const uri = 'file:///history.anl'
    const saved = '01/04/2022\nFrieren:\n20:00 - 20:24 01'
    const edited = `${saved}\n20:25 - 20:40 02`

    controller.update({ text: saved, uri, version: 1 })
    controller.update({ text: edited, uri, version: 2 }, 100)
    expect(controller.get(uri)?.version).toBe(1)

    const state = controller.synchronize({ text: edited, uri, version: 2 })
    expect(planNextEpisode(state.result.document, 3)).toEqual({ tag: 'insert', text: '03' })

    manual.flush()
    expect(onParsed).toHaveBeenCalledTimes(2)
  })
})
