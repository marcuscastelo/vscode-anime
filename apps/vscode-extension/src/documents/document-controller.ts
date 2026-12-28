import { type ParseAnlResult, toWatchRecords } from '@marucs-anime/anl-adapter'
import type { WatchRecord } from '@marucs-anime/core'

export type DocumentSnapshot = Readonly<{ text: string; uri: string; version: number }>

export type ParsedDocumentState = DocumentSnapshot &
  Readonly<{ result: ParseAnlResult; history: readonly WatchRecord[] }>

export type Scheduler = Readonly<{
  cancel: (handle: unknown) => void
  schedule: (callback: () => void, delayMs: number) => unknown
}>

export type DocumentController = Readonly<{
  close: (uri: string) => void
  dispose: () => void
  get: (uri: string) => ParsedDocumentState | undefined
  synchronize: (snapshot: DocumentSnapshot) => ParsedDocumentState
  update: (snapshot: DocumentSnapshot, delayMs?: number) => void
}>

export type DocumentControllerDependencies = Readonly<{
  onParsed: (state: ParsedDocumentState) => void
  parse: (source: string) => ParseAnlResult
  scheduler: Scheduler
}>

export const systemScheduler: Scheduler = {
  cancel: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  schedule: (callback, delayMs) => setTimeout(callback, delayMs),
}

export const createDocumentController = (
  dependencies: DocumentControllerDependencies,
): DocumentController => {
  const states = new Map<string, ParsedDocumentState>()
  const pending = new Map<string, unknown>()

  const cancelPending = (uri: string): void => {
    const handle = pending.get(uri)
    if (handle !== undefined) dependencies.scheduler.cancel(handle)
    pending.delete(uri)
  }

  const close = (uri: string): void => {
    cancelPending(uri)
    states.delete(uri)
  }

  const parseSnapshot = (snapshot: DocumentSnapshot): ParsedDocumentState => {
    const result = dependencies.parse(snapshot.text)
    const state = { ...snapshot, result, history: toWatchRecords(result.document) }
    states.set(snapshot.uri, state)
    dependencies.onParsed(state)
    return state
  }

  return {
    close,
    dispose: () => {
      for (const uri of pending.keys()) cancelPending(uri)
      states.clear()
    },
    get: (uri) => states.get(uri),
    synchronize: (snapshot) => {
      const cached = states.get(snapshot.uri)
      if (
        cached !== undefined &&
        cached.version === snapshot.version &&
        cached.text === snapshot.text
      ) {
        return cached
      }
      cancelPending(snapshot.uri)
      return parseSnapshot(snapshot)
    },
    update: (snapshot, delayMs = 0) => {
      cancelPending(snapshot.uri)
      if (delayMs <= 0) {
        parseSnapshot(snapshot)
        return
      }
      const handle = dependencies.scheduler.schedule(() => {
        pending.delete(snapshot.uri)
        parseSnapshot(snapshot)
      }, delayMs)
      pending.set(snapshot.uri, handle)
    },
  }
}
