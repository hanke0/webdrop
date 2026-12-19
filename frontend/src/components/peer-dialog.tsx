import { Dialog, OpenState } from './dialog'
import { Upload } from './upload'
import { Button } from './button'
import { getUserShowName } from '../lib/room'
import { useEffect, useRef, useState } from 'react'
import toast from 'react-hot-toast'
import { useTranslation } from 'react-i18next'

export type PeerDialogState = null | { kind: 'menu' | 'file' | 'chat'; peerId: string }

export type ChatLine = {
  id: string
  self: boolean
  text: string
  status?: 'pending' | 'retrying' | 'sent' | 'failed'
}

export type PeerDialogProps = {
  state: PeerDialogState
  blocked: boolean
  lines: ChatLine[]
  open: OpenState
  onClose: () => void
  onStateChange: (next: PeerDialogState) => void
  onSendFile: (id: string, file: File) => Promise<void>
  onSendChat: (id: string, text: string, messageId?: string) => void
}

export function PeerDialog(props: PeerDialogProps) {
  const { t } = useTranslation()
  const {
    state,
    lines,
    onClose,
    onStateChange,
    onSendFile,
    onSendChat,
  } = props
  const [file, setFile] = useState(null as File | null)
  const [sendingFile, setSendingFile] = useState(false)
  const [draft, setDraft] = useState('')
  const listEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [lines.length, state?.kind])

  const name = state ? getUserShowName(state.peerId) : ''
  const pending = lines.some((line) => line.status === 'pending' || line.status === 'retrying')

  const handleDialogClose = () => {
    setFile(null)
    setSendingFile(false)
    setDraft('')
    onClose()
  }

  const submitChat = () => {
    if (state?.kind !== 'chat') {
      return
    }
    const text = draft.trim()
    if (!text) {
      return
    }
    if (pending) return
    onSendChat(state.peerId, text)
    setDraft('')
  }

  const handleSendFileClick = async () => {
    if (sendingFile) {
      return
    }
    if (!file || state?.kind !== 'file') {
      toast.error(t('peer.pickFile'))
      return
    }
    setSendingFile(true)
    try {
      await onSendFile(state.peerId, file)
    } finally {
      setSendingFile(false)
    }
  }

  if (!state) {
    return null
  }

  return (
    <Dialog dismissible={!props.blocked} open={props.open} onClose={handleDialogClose}>
      {state.kind === 'menu' && (
        <>
          <h3 className="text-lg font-semibold text-[var(--wd-text)] pr-8">
            {t('peer.with', { name })}
          </h3>
          <p className="text-sm text-[var(--wd-muted)] pb-4 pt-1">
            {t('peer.chooseAction')}
          </p>
          <div className="flex flex-col gap-2">
            <Button
              variant="primary"
              className="w-full"
              handleClick={() =>
                onStateChange({ kind: 'file', peerId: state.peerId })
              }
            >
              {t('peer.sendFile')}
            </Button>
            <Button
              variant="secondary"
              className="w-full"
              handleClick={() => onStateChange({ kind: 'chat', peerId: state.peerId })}
            >
              {t('peer.textChat')}
            </Button>
          </div>
        </>
      )}

      {state.kind === 'file' && (
        <>
          <h3 className="text-lg font-semibold text-[var(--wd-text)] pr-8">
            {t('peer.sendTo', { name })}
          </h3>
          <p className="text-xs text-[var(--wd-muted)] pt-1 pb-3">
            {t('peer.pickFileHint')}
          </p>
          <Upload callback={(f) => setFile(f)}>
            {file && (
              <span className="text-[var(--wd-accent)] break-all font-medium">
                {file.name}
              </span>
            )}
          </Upload>
          <div className="flex flex-col gap-2 mt-4">
            <Button
              variant="primary"
              className="w-full"
              disabled={sendingFile}
              handleClick={handleSendFileClick}
              cancelContent={{ txt: t('peer.sending'), state: sendingFile }}
            >
              {t('peer.send')}
            </Button>
            <Button
              variant="ghost"
              className="w-full"
              handleClick={() =>
                onStateChange({ kind: 'menu', peerId: state.peerId })
              }
            >
              {t('peer.back')}
            </Button>
          </div>
        </>
      )}

      {state.kind === 'chat' && (
        <>
          <h3 className="text-lg font-semibold text-[var(--wd-text)] pr-8">
            {t('peer.chatWith', { name })}
          </h3>
          {pending && (
            <p role="status" className="text-sm text-[var(--wd-muted)] mt-2">
              {t(lines.some((line) => line.status === 'retrying') ? 'peer.retrying' : 'peer.waitDelivery')}
            </p>
          )}
          <div className="h-56 overflow-y-auto text-left border border-[var(--wd-border)] rounded-xl p-3 mb-3 bg-[var(--wd-input-bg)] mt-2">
            {lines.length === 0 && (
              <p className="text-[var(--wd-muted)] text-sm">
                {t('peer.noMessages')}
              </p>
            )}
            {lines.map((line) => (
              <div
                key={line.id}
                className={`flex items-end gap-1.5 mb-2 ${
                  line.self ? 'justify-end' : 'justify-start'
                }`}
              >
                <div
                  className={`py-2 px-3 rounded-xl text-sm max-w-[92%] break-words transition-opacity duration-200 ${
                    line.self
                      ? 'bg-[color-mix(in_oklab,var(--wd-accent)_22%,transparent)] text-[var(--wd-text)] border border-[color-mix(in_oklab,var(--wd-accent)_35%,transparent)]'
                      : 'bg-[var(--wd-surface)] border border-[var(--wd-border)] text-[var(--wd-text)]'
                  }`}
                >
                  {line.text}
                </div>
                {line.self && (line.status === 'pending' || line.status === 'retrying') && (
                  <span
                    className="inline-block h-3.5 w-3.5 rounded-full border-2 border-[var(--wd-border-strong)] border-t-[var(--wd-accent)] animate-spin shrink-0"
                    aria-label={t('peer.delivering')}
                    role="status"
                  />
                )}
                {line.self && line.status === 'failed' && (
                  <button
                    type="button"
                    className="inline-flex items-center justify-center h-4 w-4 rounded-full bg-red-500 text-white text-[9px] font-bold shrink-0 hover:bg-red-600 active:scale-95 transition-colors cursor-pointer"
                    disabled={pending}
                    onClick={() => onSendChat(state.peerId, line.text, line.id)}
                    aria-label={t('peer.sendError')}
                    title={t('peer.sendError')}
                  >
                    !
                  </button>
                )}
              </div>
            ))}
            <div ref={listEndRef} />
          </div>
          <form
            className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end"
            onSubmit={(e) => {
              e.preventDefault()
              submitChat()
            }}
          >
            <textarea
              className="flex-1 min-h-[4.5rem] p-3 text-sm text-[var(--wd-text)] placeholder:text-[var(--wd-faint)] bg-[var(--wd-input-bg)] border border-[var(--wd-border)] rounded-xl focus:outline-none focus:ring-2 focus:ring-[var(--wd-accent-glow)] focus:border-[color-mix(in_oklab,var(--wd-accent)_45%,var(--wd-border))] resize-y transition-[box-shadow,border-color] duration-200"
              placeholder={t('peer.chatPlaceholder')}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault()
                  submitChat()
                }
              }}
            />
            <Button disabled={pending || !draft.trim()} type="submit" variant="primary" className="sm:w-auto w-full shrink-0">
              {t('peer.sendMessage')}
            </Button>
          </form>
        </>
      )}
    </Dialog>
  )
}
