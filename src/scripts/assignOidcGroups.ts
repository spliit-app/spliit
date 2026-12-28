import { readFileSync } from 'node:fs'
import { auth } from '@/lib/oidc-config'
import { prisma } from '@/lib/prisma'
import { nanoid } from 'nanoid'
import { z } from 'zod'

const manifestSchema = z.strictObject({
  issuer: z.string().min(1),
  groups: z
    .array(
      z.strictObject({
        groupId: z.string().min(1),
        subjects: z.array(z.string().regex(/^[\x20-\x7e]{1,255}$/)).min(1),
      }),
    )
    .min(1),
})

class AssignmentError extends Error {}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.length === 1 && args[0] === '--apply'
  if (args.length && !apply)
    throw new AssignmentError(
      'Usage: npm run --silent oidc:assign -- [--apply] < memberships.json',
    )
  if (!auth || !process.env.POSTGRES_PRISMA_URL)
    throw new AssignmentError(
      'Set the OIDC configuration and POSTGRES_PRISMA_URL in the environment.',
    )

  let input: unknown
  try {
    input = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    throw new AssignmentError('Expected a JSON manifest on standard input.')
  }
  const parsed = manifestSchema.safeParse(input)
  if (!parsed.success) throw new AssignmentError('Invalid membership manifest.')
  const { issuer, groups } = parsed.data
  if (issuer !== process.env.OIDC_ISSUER)
    throw new AssignmentError(
      'The manifest issuer must match OIDC_ISSUER exactly.',
    )

  const ids = groups.map(({ groupId }) => groupId)
  if (new Set(ids).size !== ids.length)
    throw new AssignmentError('List each group once in the manifest.')
  const subjects = [...new Set(groups.flatMap((group) => group.subjects))]
  const plan = await prisma.$transaction(
    async (tx) => {
      const existing = await tx.group.findMany({
        where: { id: { in: ids }, deleteAt: null },
        select: {
          id: true,
          access: {
            select: {
              members: {
                where: { issuer, subject: { in: subjects } },
                select: { subject: true },
              },
            },
          },
        },
      })
      const byId = new Map(existing.map((group) => [group.id, group]))
      const changes = groups.flatMap(({ groupId, subjects }) => {
        const group = byId.get(groupId)
        if (!group)
          throw new AssignmentError(
            'Unknown or deleted group ' + JSON.stringify(groupId),
          )
        const members = new Set(
          group.access?.members.map(({ subject }) => subject),
        )
        const addMembers = [...new Set(subjects)].filter(
          (subject) => !members.has(subject),
        )
        return addMembers.length
          ? [{ groupId, createInvitation: !group.access, addMembers }]
          : []
      })
      const accounts = await tx.oidcAccount.findMany({
        where: { issuer, subject: { in: subjects } },
        select: { subject: true },
      })
      const known = new Set(accounts.map(({ subject }) => subject))
      const createAccounts = subjects.filter((subject) => !known.has(subject))

      if (apply) {
        if (createAccounts.length) {
          await tx.oidcAccount.createMany({
            data: createAccounts.map((subject) => ({ issuer, subject })),
          })
        }
        for (const { groupId, createInvitation, addMembers } of changes) {
          const members = {
            connect: addMembers.map((subject) => ({
              issuer_subject: { issuer, subject },
            })),
          }
          if (createInvitation) {
            await tx.groupAccess.create({
              data: { groupId, invite: nanoid(), members },
            })
          } else {
            await tx.groupAccess.update({
              where: { groupId },
              data: { members },
            })
          }
        }
      }

      return {
        mode: apply ? 'apply' : 'preview',
        issuer,
        createAccounts,
        groups: changes,
      }
    },
    { isolationLevel: 'Serializable', timeout: 60_000 },
  )
  console.log(JSON.stringify(plan, null, 2))
}

main()
  .catch((error: unknown) => {
    console.error(
      error instanceof AssignmentError
        ? error.message
        : 'Could not complete the assignment. Check the database connection and migrations, then preview again.',
    )
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
