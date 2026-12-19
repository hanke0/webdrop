import { Disconnected, newId, PeerLink, type PeerLinkCallback } from './peer-link'
import type { SessionRuntime } from './session-runtime'
import type { SignalLink } from './signaling-ws'
import type { FileOfferMeta, FileSink, SignalBody } from './types'

type RetryStatus = (retrying: boolean) => void

export class RoomSession implements SessionRuntime {
  readonly id: string
  private link?: SignalLink
  private readonly links = new Map<string, PeerLink>()
  private readonly completed = new Set<string>()
  private readonly paused = new Map<string, { sink: FileSink; timer: ReturnType<typeof setTimeout> }>()
  private readonly interrupted = new WeakMap<File, { peer: string; transferId: string }>()
  private peers = new Set<string>()
  private closed = false

  constructor(
    link: SignalLink,
    private readonly callback: PeerLinkCallback,
    private readonly roster: (ids: string[]) => void,
    private readonly disconnected: () => void
  ) {
    this.id = link.peerId
    this.attach(link)
  }

  attach(link: SignalLink) {
    this.link = link
    const update = (ids: string[]) => {
      this.peers = new Set(ids.filter((id) => id !== this.id))
      this.roster([...this.peers])
    }
    update(link.initialPeers)
    link.on('peers', update)
    link.on('peerJoin', (id) => update([...this.peers, id]))
    link.on('peerLeave', (id) => {
      this.peers.delete(id)
      this.roster([...this.peers])
    })
    link.on('signal', (from, body) => {
      if (this.closed || this.link !== link || from === this.id) return
      const current = this.links.get(from)
      if (body.type !== 'offer') return current?.signal(body)
      // Simultaneous dials: only the smaller peer ID keeps its outbound offer.
      if (current?.attemptId === body.attemptId ||
        (current?.outbound && !current.opened && this.id < from)) return
      current?.close()
      this.links.set(from, new PeerLink(from, this, this.callback, body))
    })
    link.on('close', () => {
      if (this.closed || this.link !== link) return
      this.link = undefined
      this.disconnected()
    })
  }

  refreshPeers() {
    this.link?.requestPeers()
  }

  sendSignal(to: string, body: SignalBody) {
    this.link?.sendSignal(to, body)
  }

  forget(link: PeerLink) {
    if (this.links.get(link.id) === link) this.links.delete(link.id)
  }

  received(peer: string, key: string) {
    return this.completed.has(`${peer}:${key}`)
  }

  remember(peer: string, key: string) {
    this.completed.add(`${peer}:${key}`)
    if (this.completed.size > 2048) this.completed.delete(this.completed.values().next().value!)
  }

  // Retain at most the last interrupted receive per peer, only in this room.
  pauseFile(peer: string, sink: FileSink) {
    if (this.closed || !sink.total || sink.total >= sink.size) return
    clearTimeout(this.paused.get(peer)?.timer)
    const timer = setTimeout(() => this.paused.delete(peer), 5 * 60_000)
    this.paused.set(peer, { sink, timer })
  }

  takeFile(peer: string, meta: FileOfferMeta) {
    const entry = this.paused.get(peer)
    if (!entry || entry.sink.transferId !== meta.transferId) return
    clearTimeout(entry.timer)
    this.paused.delete(peer)
    const { sink } = entry
    if (sink.name === meta.name && sink.size === meta.size && sink.mime === meta.mime) return sink
  }

  private async deliver(id: string, send: (link: PeerLink) => Promise<void>, onRetry: RetryStatus) {
    for (let attempt = 0; ; attempt++) {
      if (this.closed) throw new Disconnected()
      try {
        let link = this.links.get(id)
        if (!link) {
          if (!this.link || !this.peers.has(id)) throw new Disconnected()
          link = new PeerLink(id, this, this.callback)
          this.links.set(id, link)
        }
        await link.ready()
        if (attempt > 0) onRetry(false)
        return await send(link)
      } catch (error) {
        if (!(error instanceof Disconnected) || this.closed || attempt >= 6) throw error
        onRetry(true)
        await new Promise((resolve) => setTimeout(resolve, Math.min(500 * 2 ** attempt, 5000)))
      }
    }
  }

  sendChat(id: string, text: string, messageId: string, onRetry: RetryStatus) {
    return this.deliver(id, (link) => link.sendChatText(text, messageId), onRetry)
  }

  async sendFile(id: string, file: File, onRetry: RetryStatus) {
    // Some mobile photo pickers expose the actual length only after reading.
    if (!file.size) file = new File([await file.arrayBuffer()], file.name, { type: file.type })
    if (!file.size) throw new Error('Empty file')
    const previous = this.interrupted.get(file)
    const transferId = previous?.peer === id ? previous.transferId : newId()
    this.interrupted.delete(file)
    try {
      await this.deliver(id, (link) => link.sendFileWithConsent(file, transferId), onRetry)
    } catch (err) {
      if (err instanceof Disconnected) this.interrupted.set(file, { peer: id, transferId })
      throw err
    }
  }

  close() {
    this.closed = true
    for (const entry of this.paused.values()) clearTimeout(entry.timer)
    this.paused.clear()
    for (const link of this.links.values()) link.close()
    this.link?.close()
  }
}
