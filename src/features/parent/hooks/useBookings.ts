import { useQuery } from '@tanstack/react-query';
import { dataClient } from '@/lib/data/client';
import { qk } from '@/lib/data/queryKeys';

export function useBookings(familyId: string | null | undefined) {
  return useQuery({
    queryKey: qk.bookings(familyId ?? ''),
    queryFn: async () => {
      if (!familyId) throw new Error('familyId required');
      return dataClient.getBookings(familyId);
    },
    enabled: !!familyId,
    staleTime: 5 * 60_000,
  });
}
