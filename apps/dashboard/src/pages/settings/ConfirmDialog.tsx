import type { ReactNode } from 'react'
import { Dialog, Heading, Modal, ModalOverlay } from 'react-aria-components'
import { Button } from '../../ui/Button'
import { Spinner } from '../../ui/Spinner'
import type { ErrorText } from './errors'

/** `role="alert"` error line shared by dialogs and forms. */
export function InlineError({ error }: { error: ErrorText }) {
  return (
    <div role="alert" className="text-[13px] text-bad">
      {error.message}
      {error.requestId ? (
        <div className="mt-0.5 text-muted">
          Request id: <span className="font-mono">{error.requestId}</span>
        </div>
      ) : null}
    </div>
  )
}

/** Destructive confirmation: React Aria Modal + alertdialog, Cancel has default focus. */
export function ConfirmDialog({
  isOpen,
  onClose,
  title,
  body,
  confirmLabel,
  isPending,
  error,
  onConfirm,
}: {
  isOpen: boolean
  onClose: () => void
  title: string
  body: ReactNode
  confirmLabel: string
  isPending: boolean
  error: ErrorText | null
  onConfirm: () => void
}) {
  return (
    <ModalOverlay
      isOpen={isOpen}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      isDismissable={!isPending}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4"
    >
      <Modal className="w-full max-w-[440px] rounded-xl border border-line bg-surface p-5 shadow-xl">
        <Dialog role="alertdialog" className="flex flex-col gap-3 outline-none">
          <Heading slot="title" className="m-0 text-base font-semibold text-ink">
            {title}
          </Heading>
          <div className="text-sm text-ink">{body}</div>
          {error ? <InlineError error={error} /> : null}
          <div className="mt-1 flex justify-end gap-2">
            <Button autoFocus variant="secondary" onPress={onClose}>
              {error ? 'Close' : 'Cancel'}
            </Button>
            <Button
              isDisabled={isPending}
              onPress={onConfirm}
              className="gap-1.5 border-bad bg-bad text-white"
            >
              {isPending ? <Spinner size={16} label="Working" /> : null}
              {confirmLabel}
            </Button>
          </div>
        </Dialog>
      </Modal>
    </ModalOverlay>
  )
}
