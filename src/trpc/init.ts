import { Prisma } from '@/generated/prisma/client'
import { MAX_GROUPS_PER_QUERY } from '@/lib/group-query-limits'
import { accountId, auth } from '@/lib/oidc'
import { prisma } from '@/lib/prisma'
import { initTRPC, TRPCError } from '@trpc/server'
import superjson from 'superjson'
import { z } from 'zod'

superjson.registerCustom<Prisma.Decimal, string>(
  {
    isApplicable: (v): v is Prisma.Decimal => Prisma.Decimal.isDecimal(v),
    serialize: (v) => v.toJSON(),
    deserialize: (v) => new Prisma.Decimal(v),
  },
  'decimal.js',
)

export async function createTRPCContext() {
  const id = await accountId()
  return { id }
}

// Avoid exporting the entire t-object
// since it's not very descriptive.
// For instance, the use of a t variable
// is common in i18n libraries.
const t = initTRPC
  .context<Awaited<ReturnType<typeof createTRPCContext>>>()
  .create({
    /**
     * @see https://trpc.io/docs/server/data-transformers
     */
    transformer: superjson,
  })

// Base router and procedure helpers
export const createTRPCRouter = t.router
export const baseProcedure = t.procedure.use(
  async ({ ctx, path, getRawInput, next }) => {
    if (!auth) return next()
    if (!ctx.id) throw new TRPCError({ code: 'UNAUTHORIZED' })
    if (
      path === 'categories.list' ||
      path === 'groups.create' ||
      path === 'groups.list'
    )
      return next()

    const raw = await getRawInput()
    const ids =
      path === 'groups.balances.forUser'
        ? z
            .object({
              groups: z
                .array(z.object({ groupId: z.string().max(64) }))
                .max(MAX_GROUPS_PER_QUERY),
            })
            .parse(raw)
            .groups.map((g) => g.groupId)
        : [z.object({ groupId: z.string() }).parse(raw).groupId]
    const groupIds = [...new Set(ids)]
    const count = await prisma.groupAccess.count({
      where: { groupId: { in: groupIds }, members: { some: { id: ctx.id } } },
    })
    if (count !== groupIds.length) throw new TRPCError({ code: 'FORBIDDEN' })
    return next()
  },
)
