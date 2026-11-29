import { getParticipantLeavePreview, setParticipantStatus } from '@/lib/api'
import { baseProcedure } from '@/trpc/init'
import { z } from 'zod'

const participant = z.object({
  groupId: z.string().min(1),
  participantId: z.string().min(1),
})

export const participantLeavePreviewProcedure = baseProcedure
  .input(participant)
  .query(({ input }) =>
    getParticipantLeavePreview(input.groupId, input.participantId),
  )

export const setParticipantStatusProcedure = baseProcedure
  .input(participant.extend({ status: z.enum(['active', 'left']) }))
  .mutation(({ input }) => setParticipantStatus(input))
