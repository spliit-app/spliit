import { getGroup } from '@/lib/api'
import { prisma } from '@/lib/prisma'
import { baseProcedure } from '@/trpc/init'
import { z } from 'zod'

export const getGroupProcedure = baseProcedure
  .input(z.object({ groupId: z.string().min(1) }))
  .query(async ({ ctx, input: { groupId } }) => {
    const group = await getGroup(groupId)
    const access = ctx.id
      ? await prisma.groupAccess.findUnique({
          where: { groupId, members: { some: { id: ctx.id } } },
          select: { invite: true },
        })
      : null
    return { group, invite: access?.invite }
  })
