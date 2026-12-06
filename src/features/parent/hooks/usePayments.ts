import { useQuery } from '@tanstack/react-query';
import { dataClient } from '@/lib/data/client';
import { qk } from '@/lib/data/queryKeys';

export function usePayments(familyId: string | null | undefined) {
  return useQuery({
    queryKey: qk.payments(familyId ?? ''),
    queryFn: async () => {
      if (!familyId) throw new Error('familyId required');
      return dataClient.getPayments(familyId);
    },
    enabled: !!familyId,
    staleTime: 5 * 60_000,
  });
}
