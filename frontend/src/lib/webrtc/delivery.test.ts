import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConsentDenied, type Invitation } from './peer-link'
import { RoomSession } from './room-session'
import type { SignalLink } from './signaling-ws'
import type { CtrlMessage } from './types'

class Channel {
  readyState = 'connecting'
  bufferedAmount = 0
  sent: (string | ArrayBuffer)[] = []
  onopen?: () => void
  onclose?: () => void
  onmessage?: (event: { data: unknown }) => void
  send(data: string | ArrayBuffer) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 'closed'
    this.onclose?.()
  }
  receive(data: CtrlMessage | ArrayBuffer) {
    this.onmessage?.({ data: data instanceof ArrayBuffer ? data : JSON.stringify(data) })
  }
  frames() {
    return this.sent.map((data) => JSON.parse(data as string))
  }
  last() {
    return this.frames()[this.sent.length - 1]
  }
}

const remote = 'ABC123-brave-fox'
const connections: FakePc[] = []
class FakePc extends EventTarget {
  ctrl = new Channel()
  file = new Channel()
  constructor() {
    super()
    connections.push(this)
  }
  createDataChannel(label: string) {
    return label === 'webdrop-ctrl' ? this.ctrl : this.file
  }
  setLocalDescription() {}
  close() {}
  async open() {
    this.ctrl.readyState = this.file.readyState = 'open'
    this.ctrl.onopen?.()
    this.ctrl.receive({ v: 3, kind: 'session.ready', peerId: remote })
    await vi.advanceTimersByTimeAsync(0)
  }
  async answer(accept: boolean) {
    const { requestId } = this.ctrl.last()
    this.ctrl.receive({ v: 3, kind: 'chat.answer', requestId, accept })
    await vi.advanceTimersByTimeAsync(0)
  }
}

describe('room delivery', () => {
  let room: RoomSession
  const invite = vi.fn<(offer: Invitation) => void>()
  const chatMessage = vi.fn()
  const fileReceived = vi.fn()
  const retry = vi.fn()
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('RTCPeerConnection', FakePc)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const link = {
      peerId: 'ABC123-happy-cat', initialPeers: [remote],
      on: vi.fn(), sendSignal: vi.fn(), close: vi.fn(),
    } as unknown as SignalLink
    room = new RoomSession(link, { invite, chatMessage, fileReceived, fileOverflow: vi.fn() }, vi.fn(), vi.fn())
  })
  afterEach(() => {
    room.close()
    connections.length = 0
    vi.clearAllMocks()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('never sends text on refusal and does not retry a refusal', async () => {
    const sent = room.sendChat(remote, 'private', 'm', retry)
    const pc = connections[0]
    await pc.open()
    expect(pc.ctrl.last()).toEqual({ kind: 'chat.offer', v: 3, requestId: expect.any(String) })
    const rejected = expect(sent).rejects.toBeInstanceOf(ConsentDenied)
    await pc.answer(false)
    await rejected
    expect(pc.ctrl.sent.join('')).not.toContain('private')
    expect(retry).not.toHaveBeenCalled()
  })

  it('requires consent in each direction, then acknowledges duplicates without redisplaying them', async () => {
    const sent = room.sendChat(remote, 'hello', 'm', retry)
    const pc = connections[0]
    await pc.open()
    await pc.answer(true)
    expect(pc.ctrl.last()).toMatchObject({ kind: 'chat', text: 'hello' })
    pc.ctrl.receive({ kind: 'chat.ack', v: 3, messageId: 'm' })
    await sent
    const reply = { v: 3, kind: 'chat', text: 'reply', messageId: 'r' } as const
    pc.ctrl.receive(reply)
    expect(chatMessage).not.toHaveBeenCalled()
    pc.ctrl.receive({ v: 3, kind: 'chat.offer', requestId: 'i' })
    invite.mock.calls[0][0].respond(true)
    pc.ctrl.receive(reply)
    pc.ctrl.receive(reply)
    expect(chatMessage).toHaveBeenCalledTimes(1)
    expect(pc.ctrl.frames().filter((msg) => msg.kind === 'chat.ack')).toHaveLength(2)
    const next = room.sendChat(remote, 'again', 'n', retry)
    await vi.advanceTimersByTimeAsync(0)
    expect(pc.ctrl.last()).toMatchObject({ kind: 'chat', text: 'again' })
    pc.ctrl.receive({ kind: 'chat.ack', v: 3, messageId: 'n' })
    await next
  })

  it('reconnects after channel loss and missing ACK with fresh consent and the same ID', async () => {
    const sent = room.sendChat(remote, 'hello', 'stable', retry)
    await connections[0].open()
    connections[0].file.close()
    await vi.advanceTimersByTimeAsync(500)
    await connections[1].open()
    await connections[1].answer(true)
    await vi.advanceTimersByTimeAsync(16_000)
    const pc = connections[2]
    await pc.open()
    expect(pc.ctrl.last().kind).toBe('chat.offer')
    await pc.answer(true)
    expect(pc.ctrl.last().messageId).toBe('stable')
    pc.ctrl.receive({ v: 3, kind: 'chat.ack', messageId: 'stable' })
    await sent
    expect(retry.mock.calls).toEqual([[true], [false], [true], [false]])
  })

  it('bounds failed negotiations and leaves the next send free to dial', async () => {
    const sent = room.sendChat(remote, 'hello', 'm', retry)
    const failed = expect(sent).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(110_000)
    await failed
    expect(connections).toHaveLength(7)
    const next = room.sendChat(remote, 'hello', 'm', retry)
    await connections[7].open()
    await connections[7].answer(true)
    connections[7].ctrl.receive({ v: 3, kind: 'chat.ack', messageId: 'm' })
    await next
  })

  it('requests approval per file, confirms exact size and deduplicates a repeated offer', async () => {
    const sent = room.sendChat(remote, 'hello', 'm', retry)
    const pc = connections[0]
    await pc.open()
    await pc.answer(true)
    pc.ctrl.receive({ v: 3, kind: 'chat.ack', messageId: 'm' })
    await sent
    const offer = {
      v: 3, kind: 'file.offer', transferId: 'f', size: 4, name: 'a.txt', mime: 'text/plain',
    } as const
    pc.ctrl.receive(offer)
    invite.mock.calls[0][0].respond(true)
    pc.file.receive(new ArrayBuffer(2))
    expect(pc.ctrl.last().kind).toBe('file.answer')
    expect(fileReceived).not.toHaveBeenCalled()
    pc.file.receive(new ArrayBuffer(2))
    expect(pc.ctrl.last().kind).toBe('file.done')
    pc.ctrl.receive(offer)
    expect(fileReceived).toHaveBeenCalledTimes(1)
    expect(invite).toHaveBeenCalledTimes(1)
    pc.ctrl.receive({ ...offer, transferId: 'g' })
    invite.mock.calls[1][0].respond(false)
    expect(pc.ctrl.last()).toMatchObject({ kind: 'file.answer', accept: false })
    pc.file.receive(new ArrayBuffer(4))
    expect(fileReceived).toHaveBeenCalledTimes(1)
  })

  it('expires unanswered invitations and clears the receiver prompt', async () => {
    const sent = room.sendChat(remote, 'private', 'm', retry)
    const pc = connections[0]
    await pc.open()
    pc.ctrl.receive({ v: 3, kind: 'chat.offer', requestId: 'i' })
    const rejected = expect(sent).rejects.toBeInstanceOf(ConsentDenied)
    await vi.advanceTimersByTimeAsync(60_000)
    await rejected
    expect(invite.mock.calls[0][0].signal.aborted).toBe(true)
    expect(retry).not.toHaveBeenCalled()
  })

  async function openConnection() {
    const sent = room.sendChat(remote, 'hello', 'm', retry)
    const pc = connections[connections.length - 1]
    await pc.open()
    await pc.answer(true)
    pc.ctrl.receive({ v: 3, kind: 'chat.ack', messageId: 'm' })
    await sent
    return pc
  }

  const offer = {
    v: 3, kind: 'file.offer', transferId: 'resume', size: 4, name: 'a.txt', mime: 'text/plain',
  } as const

  async function interruptReceive() {
    const pc = await openConnection()
    pc.ctrl.receive(offer)
    invite.mock.calls[0][0].respond(true)
    pc.file.receive(new TextEncoder().encode('ab').buffer)
    pc.file.close()
  }

  it('resumes only after renewed approval and assembles the exact original bytes', async () => {
    await interruptReceive()
    const pc = await openConnection()
    pc.ctrl.receive(offer)
    expect(pc.ctrl.last().kind).not.toBe('file.answer')
    invite.mock.calls[1][0].respond(true)
    expect(pc.ctrl.last()).toMatchObject({ kind: 'file.answer', accept: true, offset: 2 })
    pc.file.receive(new TextEncoder().encode('cd').buffer)
    expect(await fileReceived.mock.calls[0][1].text()).toBe('abcd')
    expect(pc.ctrl.last().kind).toBe('file.done')
  })

  it.each(['expired', 'declined', 'renamed'])('starts at zero if the partial file is %s', async (reason) => {
    await interruptReceive()
    if (reason === 'expired') await vi.advanceTimersByTimeAsync(300_000)
    const pc = await openConnection()
    if (reason === 'declined') {
      pc.ctrl.receive(offer)
      invite.mock.calls[1][0].respond(false)
    }
    pc.ctrl.receive(reason === 'renamed' ? { ...offer, name: 'other' } : offer)
    invite.mock.calls[invite.mock.calls.length - 1][0].respond(true)
    expect(pc.ctrl.last()).toMatchObject({ accept: true, offset: 0 })
  })

  it('sends only the suffix confirmed missing by the receiver after reconnect', async () => {
    const sent = room.sendFile(remote, new File(['abcdef'], 'test.txt'), retry)
    const first = connections[0]
    await first.open()
    const { transferId } = first.ctrl.last()
    first.ctrl.receive({ v: 3, kind: 'file.answer', transferId, accept: true, offset: 0 })
    await vi.advanceTimersByTimeAsync(0)
    first.ctrl.close()
    await vi.advanceTimersByTimeAsync(500)
    const next = connections[1]
    await next.open()
    expect(next.file.sent).toHaveLength(0)
    next.ctrl.receive({ v: 3, kind: 'file.answer', transferId, accept: true, offset: 3 })
    await vi.advanceTimersByTimeAsync(0)
    expect(new TextDecoder().decode(next.file.sent[0] as ArrayBuffer)).toBe('def')
    next.ctrl.receive({ v: 3, kind: 'file.done', transferId })
    await sent
  })

  it('waits for file approval and receipt, and avoids retransmitting after a lost receipt', async () => {
    const sent = room.sendFile(remote, new File(['data'], 'test.txt'), retry)
    const pc = connections[0]
    await pc.open()
    const { transferId } = pc.ctrl.last()
    expect(pc.file.sent).toHaveLength(0)
    pc.ctrl.receive({ v: 3, kind: 'file.answer', transferId, accept: true, offset: 0 })
    await vi.advanceTimersByTimeAsync(0)
    expect(pc.file.sent).toHaveLength(1)
    pc.ctrl.close()
    await vi.advanceTimersByTimeAsync(500)
    const next = connections[1]
    await next.open()
    expect(next.ctrl.last().transferId).toBe(transferId)
    next.ctrl.receive({ v: 3, kind: 'file.done', transferId })
    await sent
    expect(next.file.sent).toHaveLength(0)
  })
})
