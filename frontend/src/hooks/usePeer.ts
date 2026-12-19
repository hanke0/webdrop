import { useEffect, useState } from 'react'
import { resolveRoomOverride, resolveSessionUser } from '../lib/room'
import { RoomSession, type PeerLinkCallback } from '../lib/webrtc'
import { JoinRejected, SignalLink } from '../lib/webrtc/signaling-ws'
import { useSearchParams } from './useSearchParams'

export function usePeer(callback: PeerLinkCallback) {
  const search = useSearchParams()
  const [peer, setPeer] = useState<RoomSession | null>(null)
  const [users, setUsers] = useState<string[]>([])
  const [retrying, setRetrying] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const user = resolveSessionUser(search)
    let room = resolveRoomOverride(search)
    let session: RoomSession | undefined
    let cancelled = false
    let failures = 0
    let timer: ReturnType<typeof setTimeout>
    const retry = () => {
      setRetrying(true)
      timer = setTimeout(connect, Math.min(500 * 2 ** failures++, 10_000))
    }
    async function connect() {
      try {
        const link = await SignalLink.open({ user, room })
        if (cancelled) return link.close()
        room = link.room
        failures = 0
        setRetrying(false)
        if (session) session.attach(link)
        else {
          session = new RoomSession(link, callback, setUsers, retry)
          setPeer(session)
        }
      } catch (err) {
        if (cancelled) return
        if (err instanceof JoinRejected && !session && failures >= 2) {
          setError(err.message)
          return
        }
        retry()
      }
    }
    void connect()
    return () => {
      cancelled = true
      clearTimeout(timer)
      session?.close()
    }
  }, [search, callback])

  return { peer, users, retrying, error }
}
