import type { Metadata } from 'next';
import { oceanServerFetch } from '../../../../../lib/server-gateway';
import { notFound } from 'next/navigation';
import { SharedConversationSnapshot, type Snapshot } from '../../../../../components/SharedConversationSnapshot';

export const metadata: Metadata = {
  title: 'Shared conversation · Ocean',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function PublicSharedChatPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) notFound();

  const response = await oceanServerFetch(`/api/public-conversation-shares/${id}`, {}, false);
  if (response.status === 404) notFound();
  if (!response.ok) throw new Error('Could not load the conversation snapshot.');
  const { data: snapshot } = await response.json() as { data: Snapshot };
  return <SharedConversationSnapshot snapshot={snapshot} shareId={id} />;
}
