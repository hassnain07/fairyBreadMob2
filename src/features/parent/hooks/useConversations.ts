import { useQuery } from '@tanstack/react-query';
import { dataClient } from '@/lib/data/client';
import { qk } from '@/lib/data/queryKeys';
import { useAuth } from '@/app/_providers';

export function useConversations() {
  const { user } = useAuth();
  return useQuery({
    queryKey: qk.conversations(user?.id ?? ''),
    queryFn: () => dataClient.getConversations(),
    enabled: !!user?.id,
    staleTime: 5 * 60_000,
  });
}
