import type { FileOfferMeta, FileSink, SignalBody } from './types'

export interface SessionRuntime {
  readonly id: string
  sendSignal(to: string, body: SignalBody): void
  forget(link: import('./peer-link').PeerLink): void
  received(peer: string, key: string): boolean
  remember(peer: string, key: string): void
  pauseFile(peer: string, sink: FileSink): void
  takeFile(peer: string, meta: FileOfferMeta): FileSink | undefined
}
