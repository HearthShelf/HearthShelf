import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { getReadAlongBooks, readAlongBooksKey } from '@/api/readAlong'

/** The books whose page can follow the audio, by item id. */
export function useReadAlongBooks(): ReadonlySet<string> {
  const { data } = useQuery({
    queryKey: readAlongBooksKey,
    queryFn: getReadAlongBooks,
    staleTime: 5 * 60 * 1000,
  })
  return useMemo(() => new Set(data), [data])
}
