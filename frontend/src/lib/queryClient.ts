import { QueryClient } from "@tanstack/react-query"

/**
 * Volatile in-memory server-state cache for HMS modules.
 * Lives strictly in RAM and clears automatically when the browser tab closes.
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      gcTime: 5 * 60_000,
      retry: 1,
      refetchOnWindowFocus: true,
    },
  },
})
