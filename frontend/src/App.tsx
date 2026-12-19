import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'react-hot-toast'
import { useTranslation } from 'react-i18next'
import fileDownload from 'js-file-download'
import { Card } from './components/card'
import { ErrorPage } from './components/error-page'
import { ReceiveDialog } from './components/file-receive-dialog'
import i18n from './i18n'
import { Fresh } from './components/fresh'
import { LanguageSwitch } from './components/language-switch'
import { List } from './components/list'
import { LoadingPage } from './components/loading-page'
import { Main } from './components/main'
import {
  ChatLine,
  PeerDialog,
  PeerDialogState,
} from './components/peer-dialog'
import { UserHead } from './components/user-head'
import { UserText } from './components/user-text'
import { usePeer } from './hooks/usePeer'
import { ConsentDenied, newId, type Invitation, type PeerLinkCallback } from './lib/webrtc'
import { getUserShowName } from './lib/room'

const generateListItem = (id: string) => {
  const name = getUserShowName(id)
  return (
    <div className="wd-peer-tile cursor-pointer flex flex-col items-center gap-2 rounded-2xl p-3 w-[5.75rem] h-[9.30rem]">
      <UserHead uid={id} size="sm" />
      <p className="text-[var(--wd-muted)] text-center text-xs font-medium leading-snug line-clamp-2 break-normal">
        {name}
      </p>
    </div>
  )
}

export default function Home() {
  const { t } = useTranslation()
  const [invitations, setInvitations] = useState<Invitation[]>([])
  const [peerUi, setPeerUi] = useState<PeerDialogState>(null)
  const activeDialog = useRef(peerUi)
  useEffect(() => {
    activeDialog.current = peerUi
  }, [peerUi])
  const [chatLines, setChatLines] = useState<Record<string, ChatLine[]>>({})
  const [listRefreshBusy, setListRefreshBusy] = useState(false)

  const handlers = useMemo<PeerLinkCallback>(() => ({
    invite(offer) {
      setInvitations((list) => [...list, offer])
      offer.signal.addEventListener('abort', () => {
        setInvitations((list) => list.filter((item) => item !== offer))
      }, { once: true })
    },
    chatMessage(peerId, text) {
      const line = { id: newId(), self: false, text }
      setChatLines((prev) => ({ ...prev, [peerId]: [...(prev[peerId] ?? []), line] }))
      const current = activeDialog.current
      if (current && (current.kind !== 'chat' || current.peerId !== peerId)) {
        toast(i18n.t('toast.chatReceived', {
          name: getUserShowName(peerId),
          preview: text.length > 60 ? `${text.slice(0, 60)}…` : text,
        }))
      }
      setPeerUi((current) => current ?? { kind: 'chat', peerId })
    },
    fileReceived(name, blob) {
      fileDownload(blob, name)
      toast.success(i18n.t('toast.fileReceived', { name }))
    },
    fileOverflow() {
      toast.error(i18n.t('toast.fileOverflow'))
    },
  }), [])
  const { peer, users, retrying, error } = usePeer(handlers)
  useEffect(() => {
    setListRefreshBusy(false)
  }, [users, retrying])
  useEffect(() => {
    if (!listRefreshBusy) return
    const timer = setTimeout(() => setListRefreshBusy(false), 5000)
    return () => clearTimeout(timer)
  }, [listRefreshBusy])

  if (error) return <ErrorPage err={error} />
  if (!peer) return <LoadingPage retrying={retrying} />

  const sendChat = (peerId: string, text: string, id = newId()) => {
    const update = (status: ChatLine['status']) => {
      setChatLines((prev) => {
        const lines = prev[peerId] ?? []
        const line = { id, self: true, text, status }
        const next = lines.some((item) => item.id === id)
          ? lines.map((item) => item.id === id ? line : item)
          : [...lines, line]
        return { ...prev, [peerId]: next }
      })
    }
    update('pending')
    peer.sendChat(peerId, text, id, (retry) => update(retry ? 'retrying' : 'pending')).then(
      () => update('sent'),
      (err) => {
        update('failed')
        if (err instanceof ConsentDenied) toast.error(t('toast.chatRejectedOrTimeout'))
      }
    )
  }

  const sendFile = async (peerId: string, file: File) => {
    const info = { name: getUserShowName(peerId), fileName: file.name }
    const id = toast.loading(t('toast.sendFileLoading', info))
    try {
      await peer.sendFile(peerId, file, (retry) => {
        toast.loading(retry ? t('peer.retrying') : t('toast.sendFileLoading', info), { id })
      })
      toast.success(t('toast.sendFileSuccess', info), { id })
      setPeerUi((current) => current === peerUi ? null : current)
    } catch (err) {
      toast.error(t(err instanceof ConsentDenied ? 'toast.fileDeclined' : 'toast.transferFailed'), { id })
    }
  }

  return (
    <>
      <PeerDialog
        key={peerUi?.peerId}
        state={peerUi}
        blocked={!!invitations.length}
        lines={peerUi?.kind === 'chat' ? chatLines[peerUi.peerId] ?? [] : []}
        open={!!peerUi}
        onClose={() => setPeerUi(null)}
        onStateChange={setPeerUi}
        onSendFile={sendFile}
        onSendChat={sendChat}
      />
      {invitations[0] && <ReceiveDialog offer={invitations[0]} />}
      <Main>
        <div className="wd-stagger flex w-full flex-col gap-4">
          <header className="text-center space-y-1 px-1">
            <p className="text-[10px] uppercase tracking-[0.22em] text-[var(--wd-muted)] font-semibold">
              {t('app.tagline')}
            </p>
            <h1 className="text-[1.75rem] sm:text-[2rem] font-semibold tracking-tight text-[var(--wd-text)]">
              {t('app.title')}
            </h1>
          </header>

          <Card>
            <UserText uid={peer.id} />
            {retrying && <p role="status" className="text-sm text-[var(--wd-muted)]">{t('peer.retrying')}</p>}
          </Card>

          <Card className="flex flex-col gap-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div className="text-left">
                <p className="text-xs font-medium text-[var(--wd-muted)]">
                  {t('app.onlineMembers')}
                </p>
                <p className="mt-0.5 flex items-baseline gap-2">
                  <span className="text-2xl font-semibold tabular-nums text-[var(--wd-text)]">
                    {users.length}
                  </span>
                  <span className="text-sm text-[var(--wd-muted)]">
                    {t('app.peopleUnit')}
                  </span>
                </p>
              </div>
              <button
                type="button"
                aria-label={t('app.refreshListAria')}
                disabled={listRefreshBusy || retrying}
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--wd-border)] bg-[var(--wd-surface)] text-[var(--wd-accent)] hover:bg-[var(--wd-surface-hover)] transition-all duration-200 active:scale-95 disabled:opacity-50"
                onClick={() => {
                  setListRefreshBusy(true)
                  peer.refreshPeers()
                }}
              >
                <Fresh
                  width={18}
                  height={18}
                  className="pointer-events-none shrink-0"
                  busy={listRefreshBusy}
                />
              </button>
            </div>

            <div className="rounded-xl border border-[var(--wd-border)] bg-[var(--wd-surface-muted)] p-3 min-h-[7rem]">
              <p className="text-[11px] uppercase tracking-wider text-[var(--wd-muted)] font-semibold mb-3 px-1 text-left">
                {t('app.peerListHint')}
              </p>
              {users.length === 0 ? (
                <p className="text-center text-sm text-[var(--wd-muted)] py-8 px-2 leading-relaxed">
                  {t('app.emptyPeerList')}
                </p>
              ) : (
                <List
                  className="flex flex-row flex-wrap justify-center gap-3 py-1"
                  items={users}
                  itemClassName="list-none"
                  getKey={(item) => item}
                  selectCallback={(item) =>
                    setPeerUi({ kind: 'menu', peerId: item })
                  }
                  genContent={generateListItem}
                />
              )}
            </div>
          </Card>

          <LanguageSwitch className="mt-8 opacity-80" />
        </div>
      </Main>
    </>
  )
}
