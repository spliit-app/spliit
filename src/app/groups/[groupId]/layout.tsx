import { cached } from '@/app/cached-functions'
import { canAccess } from '@/lib/oidc'
import { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { PropsWithChildren } from 'react'
import { GroupLayoutClient } from './layout.client'

type Props = {
  params: Promise<{
    groupId: string
  }>
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { groupId } = await params
  if (!(await canAccess(groupId))) return {}
  const group = await cached.getGroup(groupId)

  return {
    title: {
      default: group?.name ?? '',
      template: `%s · ${group?.name} · Spliit`,
    },
  }
}

export default async function GroupLayout({
  children,
  params,
}: PropsWithChildren<Props>) {
  const { groupId } = await params
  if (!(await canAccess(groupId))) notFound()
  return <GroupLayoutClient groupId={groupId}>{children}</GroupLayoutClient>
}
