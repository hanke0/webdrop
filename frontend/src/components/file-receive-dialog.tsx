import { Dialog } from './dialog'
import { Button } from './button'
import { getUserShowName } from '../lib/room'
import type { Invitation } from '../lib/webrtc'
import { useTranslation } from 'react-i18next'

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`
  const kb = n / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  const mb = kb / 1024
  if (mb < 1024) return `${mb.toFixed(1)} MB`
  return `${(mb / 1024).toFixed(1)} GB`
}

export function ReceiveDialog({ offer }: { offer: Invitation }) {
  const { t } = useTranslation()
  const section = offer.file ? 'fileRecv' : 'chatInv'
  return (
    <Dialog dismissible={false}>
      <h3 className="text-lg font-semibold text-[var(--wd-text)]">
        {t(`${section}.title`)}
      </h3>
      <p className="text-sm text-[var(--wd-muted)] py-2">
        {t(`${section}.from`, { name: getUserShowName(offer.peerId) })}
      </p>
      {offer.file && (
        <p className="text-[var(--wd-text)] py-2 break-all text-left">
          <span className="text-[var(--wd-accent)] font-medium">
            {offer.file.name}
          </span>
          <span className="text-[var(--wd-muted)] text-sm block mt-2">
            {formatBytes(offer.file.size)}
          </span>
        </p>
      )}
      <p className="text-sm text-[var(--wd-muted)] py-2 leading-relaxed">
        {t(`${section}.hint`)}
      </p>
      <div className="flex flex-col gap-2 pt-3">
        <Button variant="primary" className="w-full" handleClick={() => offer.respond(true)}>
          {t(`${section}.accept`)}
        </Button>
        <Button variant="ghost" className="w-full" handleClick={() => offer.respond(false)}>
          {t(`${section}.decline`)}
        </Button>
      </div>
    </Dialog>
  )
}
