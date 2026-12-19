import { CTRL_LABEL, FILE_CHUNK, FILE_LABEL, PROTOCOL_V, rtcConfig } from './constants'
import { sendBlobChunks } from './dc-send'
import { IceCandidatePipeline } from './ice-pipeline'
import { attachPcLogging } from './log'
import { clearPendingBooleanResponses, type PendingBooleanResponse } from './pending'
import type { SessionRuntime } from './session-runtime'
import type { CtrlMessage, FileOfferMeta, FileSink, SignalBody } from './types'

export type Invitation = {
  peerId: string
  file?: FileOfferMeta
  respond: (accepted: boolean) => void
  signal: AbortSignal
}

export type PeerLinkCallback = {
  invite: (offer: Invitation) => void
  chatMessage: (peerId: string, text: string) => void
  fileReceived: (name: string, blob: Blob) => void
  fileOverflow: () => void
}

export class Disconnected extends Error {}
export class ConsentDenied extends Error {}

const CONSENT_MS = 60_000
const ACK_MS = 15_000

// randomUUID is unavailable on non-HTTPS LAN origins.
export function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    (n) => n.toString(16).padStart(2, '0')).join('')
}

export class PeerLink {
  readonly attemptId: string
  readonly outbound: boolean
  private readonly pc = new RTCPeerConnection(rtcConfig)
  private readonly ctrl = this.pc.createDataChannel(CTRL_LABEL, { negotiated: true, id: 0 })
  private readonly file = this.pc.createDataChannel(FILE_LABEL, { negotiated: true, id: 1 })
  private readonly ice: IceCandidatePipeline
  private readonly pending = new Map<string, PendingBooleanResponse>()
  private readonly readyPromise: Promise<boolean>
  private disconnectedTimer?: ReturnType<typeof setTimeout>
  private receiveTimer?: ReturnType<typeof setTimeout>
  private invitation?: AbortController
  private canReceiveChat = false
  private canSendChat = false
  private chatConsent?: Promise<boolean>
  private sink?: FileSink
  private sendOffset = 0
  private sendingFile?: string
  private delivered = false
  private remoteReady = false
  private localReady = false
  opened = false
  closed = false

  constructor(
    readonly id: string,
    private readonly session: SessionRuntime,
    private readonly callback: PeerLinkCallback,
    offer?: SignalBody & { type: 'offer' }
  ) {
    this.outbound = !offer
    this.attemptId = offer?.attemptId ?? newId()
    this.ice = new IceCandidatePipeline(this.pc, id)
    attachPcLogging(this.pc, id)
    this.file.binaryType = 'arraybuffer'
    this.readyPromise = this.wait('ready', 12_000)
    // Inbound negotiations do not necessarily have a local waiter.
    void this.readyPromise.catch(() => {})
    for (const channel of [this.ctrl, this.file]) {
      channel.onclose = channel.onerror = () => this.close()
      channel.onopen = () => {
        if (this.ctrl.readyState === 'open' && this.file.readyState === 'open' && !this.localReady) {
          this.localReady = true
          this.send({ v: PROTOCOL_V, kind: 'session.ready', peerId: session.id })
          this.checkReady()
        }
      }
    }
    this.ctrl.onmessage = (ev) => {
      if (this.closed) return
      try {
        const msg = JSON.parse(ev.data) as CtrlMessage
        if (msg.v === PROTOCOL_V) this.handleCtrl(msg)
      } catch {
        this.close()
      }
    }
    this.file.onmessage = (ev) => this.receiveChunk(ev.data)
    this.pc.onconnectionstatechange = () => {
      clearTimeout(this.disconnectedTimer)
      const state = this.pc.connectionState
      if (state === 'failed' || state === 'closed') this.close()
      if (state === 'disconnected') this.disconnectedTimer = setTimeout(() => this.close(), 4000)
    }
    this.pc.onicecandidate = ({ candidate }) => {
      if (candidate && !this.closed) {
        session.sendSignal(id, { type: 'ice', attemptId: this.attemptId, candidate: candidate.toJSON() })
      }
    }
    void this.negotiate(offer).catch(() => this.close())
  }

  private async negotiate(offer?: SignalBody & { type: 'offer' }) {
    if (offer) await this.applyRemote(offer.sdp)
    await this.pc.setLocalDescription()
    if (!this.closed) {
      this.session.sendSignal(this.id, {
        type: offer ? 'answer' : 'offer', attemptId: this.attemptId, sdp: this.pc.localDescription!,
      })
    }
  }

  private async applyRemote(sdp: RTCSessionDescriptionInit) {
    await this.pc.setRemoteDescription(sdp)
    await this.ice.flushEarly()
  }

  signal(body: SignalBody) {
    if (body.attemptId !== this.attemptId || this.closed) return
    if (body.type === 'ice') this.ice.onSignalIce(body.candidate)
    if (body.type === 'answer' && this.outbound) {
      void this.applyRemote(body.sdp).catch(() => this.close())
    }
  }

  private checkReady() {
    if (!this.closed && this.localReady && this.remoteReady) {
      this.opened = true
      this.finish('ready', true)
    }
  }

  async ready() {
    await this.readyPromise
    if (this.closed) throw new Disconnected()
  }

  private wait(key: string, ms: number, consent = false): Promise<boolean> {
    if (this.closed) return Promise.reject(new Disconnected())
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (consent) this.finish(key, false)
        // Never reuse a channel after an ambiguous timeout (especially raw file bytes).
        this.close()
      }, ms)
      this.pending.set(key, { timer, resolve, promiseReject: reject })
    })
  }

  private finish(key: string, value: boolean) {
    const pending = this.pending.get(key)
    if (!pending) return
    clearTimeout(pending.timer)
    this.pending.delete(key)
    pending.resolve(value)
  }

  private send(msg: CtrlMessage) {
    try {
      this.ctrl.send(JSON.stringify(msg))
    } catch {
      this.close()
    }
  }

  private ask(file: FileOfferMeta | undefined, answer: (ok: boolean) => void) {
    if (this.invitation) return answer(false)
    const controller = new AbortController()
    this.invitation = controller
    const respond = (ok: boolean) => {
      if (controller.signal.aborted) return
      this.invitation = undefined
      controller.abort()
      answer(ok)
    }
    const timer = setTimeout(() => respond(false), CONSENT_MS)
    controller.signal.addEventListener('abort', () => clearTimeout(timer), { once: true })
    this.callback.invite({ peerId: this.id, file, respond, signal: controller.signal })
  }

  private handleCtrl(msg: CtrlMessage) {
    if (msg.kind === 'session.ready') {
      if (msg.peerId !== this.id) return this.close()
      this.remoteReady = true
      return this.checkReady()
    }
    if (!this.opened) return
    switch (msg.kind) {
      case 'chat.offer': {
        const answer = (accept: boolean) => {
          if (accept) this.canReceiveChat = true
          this.send({ v: PROTOCOL_V, kind: 'chat.answer', requestId: msg.requestId, accept })
        }
        if (this.canReceiveChat) return answer(true)
        return this.ask(undefined, answer)
      }
      case 'chat.answer':
        return this.finish(`invite:${msg.requestId}`, msg.accept === true)
      case 'chat': {
        if (!this.canReceiveChat || typeof msg.text !== 'string' || !msg.text.trim()) return
        const key = `chat:${msg.messageId}`
        if (!this.session.received(this.id, key)) {
          this.callback.chatMessage(this.id, msg.text)
          this.session.remember(this.id, key)
        }
        return this.send({ v: PROTOCOL_V, kind: 'chat.ack', messageId: msg.messageId })
      }
      case 'chat.ack':
        return this.finish(`chat:${msg.messageId}`, true)
      case 'file.offer': {
        const { transferId, name, size, mime } = msg
        if (this.session.received(this.id, `file:${transferId}`)) {
          return this.send({ v: PROTOCOL_V, kind: 'file.done', transferId })
        }
        const meta = { transferId, name, size, mime }
        const answer = (accept: boolean) => {
          const partial = this.session.takeFile(this.id, meta)
          if (accept) {
            this.sink = partial ?? { ...meta, parts: [], total: 0 }
            this.watchFileProgress()
          }
          const offset = accept && partial ? partial.total : 0
          this.send({ v: PROTOCOL_V, kind: 'file.answer', transferId, accept, offset })
        }
        if (this.sink || !Number.isSafeInteger(size) || size <= 0 ||
          typeof name !== 'string' || typeof mime !== 'string') return answer(false)
        return this.ask(meta, answer)
      }
      case 'file.answer':
        if (!this.pending.has(`offer:${msg.transferId}`)) return
        this.sendOffset = msg.offset
        return this.finish(`offer:${msg.transferId}`, msg.accept === true)
      case 'file.done':
        if (msg.transferId !== this.sendingFile) return
        this.delivered = true
        this.finish(`done:${msg.transferId}`, true)
        return this.finish(`offer:${msg.transferId}`, true)
    }
  }

  private watchFileProgress() {
    clearTimeout(this.receiveTimer)
    this.receiveTimer = setTimeout(() => this.close(), 60_000)
  }

  private receiveChunk(data: unknown) {
    const sink = this.sink
    if (!sink || !(data instanceof ArrayBuffer) || !data.byteLength) return this.close()
    sink.total += data.byteLength
    if (sink.total > sink.size) {
      this.callback.fileOverflow()
      return this.close()
    }
    sink.parts.push(data)
    if (sink.total !== sink.size) return this.watchFileProgress()
    clearTimeout(this.receiveTimer)
    this.sink = undefined
    this.callback.fileReceived(sink.name, new Blob(sink.parts, { type: sink.mime }))
    this.session.remember(this.id, `file:${sink.transferId}`)
    this.send({ v: PROTOCOL_V, kind: 'file.done', transferId: sink.transferId })
  }

  async sendChatText(text: string, messageId: string) {
    if (!this.canSendChat) {
      if (!this.chatConsent) {
        const requestId = newId()
        this.chatConsent = this.wait(`invite:${requestId}`, CONSENT_MS, true)
        this.send({ v: PROTOCOL_V, kind: 'chat.offer', requestId })
      }
      this.canSendChat = await this.chatConsent
      this.chatConsent = undefined
      if (!this.canSendChat) throw new ConsentDenied()
    }
    const ack = this.wait(`chat:${messageId}`, ACK_MS)
    this.send({ v: PROTOCOL_V, kind: 'chat', messageId, text })
    await ack
  }

  async sendFileWithConsent(file: File, transferId: string) {
    if (this.sendingFile) throw new Error('File transfer already in progress')
    this.sendingFile = transferId
    this.delivered = false
    try {
      const response = this.wait(`offer:${transferId}`, CONSENT_MS, true)
      this.send({
        v: PROTOCOL_V, kind: 'file.offer', transferId, name: file.name,
        size: file.size, mime: file.type || 'application/octet-stream',
      })
      if (!await response) throw new ConsentDenied()
      if (this.delivered) return
      const chunkSize = Math.min(FILE_CHUNK, this.pc.sctp?.maxMessageSize || FILE_CHUNK)
      if (!Number.isSafeInteger(this.sendOffset) || this.sendOffset < 0 || this.sendOffset >= file.size) {
        throw new Error('Invalid file resume offset')
      }
      await sendBlobChunks(this.file, file.slice(this.sendOffset), chunkSize)
      if (!this.delivered) await this.wait(`done:${transferId}`, 60_000)
    } catch (error) {
      if (error instanceof ConsentDenied) throw error
      this.close()
      throw new Disconnected()
    } finally {
      this.sendingFile = undefined
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.opened = false
    clearTimeout(this.disconnectedTimer)
    clearTimeout(this.receiveTimer)
    this.invitation?.abort()
    if (this.sink) this.session.pauseFile(this.id, this.sink)
    this.sink = undefined
    clearPendingBooleanResponses(this.pending, new Disconnected())
    this.session.forget(this)
    this.ctrl.close()
    this.file.close()
    this.pc.close()
  }
}
