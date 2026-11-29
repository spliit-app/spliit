'use client'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { useToast } from '@/components/ui/use-toast'
import { Participant } from '@/generated/prisma/browser'
import { isActiveParticipant } from '@/lib/participants'
import { formatCurrency, getCurrencyFromGroup } from '@/lib/utils'
import { trpc } from '@/trpc/client'
import { useLocale, useTranslations } from 'next-intl'
import { useState } from 'react'

export function ParticipantStatus({
  group,
  participant,
  canLeave,
}: {
  group: { id: string; currency: string; currencyCode: string | null }
  participant: Participant
  canLeave: boolean
}) {
  const t = useTranslations('ParticipantStatus')
  const locale = useLocale()
  const { toast } = useToast()
  const [open, setOpen] = useState(false)
  const input = { groupId: group.id, participantId: participant.id }
  const active = isActiveParticipant(participant)
  const preview = trpc.groups.participantLeavePreview.useQuery(input, {
    enabled: open && active,
    staleTime: 0,
  })
  const status = trpc.groups.setParticipantStatus.useMutation()
  const utils = trpc.useUtils()

  async function changeStatus() {
    try {
      await status.mutateAsync({ ...input, status: active ? 'left' : 'active' })
      setOpen(false)
      await utils.groups.invalidate()
    } catch {
      toast({ description: t('changeFailed'), variant: 'destructive' })
      await utils.groups.getDetails.invalidate({ groupId: group.id })
    }
  }

  if (!active) {
    return (
      <>
        <span className="self-center text-sm text-muted-foreground">
          {t('left')}
        </span>
        <Button
          type="button"
          variant="outline"
          disabled={status.isPending}
          onClick={changeStatus}
        >
          {t('reactivate')}
        </Button>
      </>
    )
  }
  if (!canLeave) return null

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          {t('leave')}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {t('confirmTitle', { name: participant.name })}
          </DialogTitle>
          <DialogDescription>{t('confirmDescription')}</DialogDescription>
        </DialogHeader>
        {preview.isError ? (
          <p role="alert">{t('previewFailed')}</p>
        ) : preview.data ? (
          <div className="space-y-2 text-sm">
            <p>
              {t('balance', {
                amount: formatCurrency(
                  getCurrencyFromGroup(group),
                  preview.data.balance,
                  locale,
                ),
              })}
            </p>
            {preview.data.effects.length > 0 && (
              <ul className="list-disc pl-5">
                {preview.data.effects.map(({ id, title, effect }) => (
                  <li key={id}>{t(effect, { title })}</li>
                ))}
              </ul>
            )}
          </div>
        ) : (
          <p role="status" className="text-sm">
            {t('loading')}
          </p>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => setOpen(false)}
          >
            {t('cancel')}
          </Button>
          <Button
            type="button"
            disabled={
              !preview.data ||
              preview.isFetching ||
              preview.isError ||
              status.isPending
            }
            onClick={changeStatus}
          >
            {t('leave')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
