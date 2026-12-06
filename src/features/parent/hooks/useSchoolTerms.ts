import { useQuery } from '@tanstack/react-query';
import { dataClient } from '@/lib/data/client';
import { qk } from '@/lib/data/queryKeys';

export function useSchoolTerms() {
  return useQuery({
    queryKey: qk.schoolTerms,
    queryFn: () => dataClient.getSchoolTerms(),
    staleTime: 10 * 60_000,
  });
}
