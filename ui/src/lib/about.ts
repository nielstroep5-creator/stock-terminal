import { useQuery } from '@tanstack/react-query'
import { api } from '@/lib/api'

// Shown in Settings > About and on the welcome screen, so the wording stays the same in both places.
export const DISCLAIMER =
  'All numbers come from free public sources (SEC EDGAR and Yahoo Finance) and are processed automatically, so they can be late or wrong. Check important numbers in the company’s own reports. Nothing in this app is investment advice.'

export type AboutInfo = {
  version: string
  commit: string | null
  data_dir?: string
  imported?: { source: string; at: string } | null
  kind?: string
  mode?: 'cloud' | 'local'
  window?: boolean
}

export function isCloudMode(about?: AboutInfo | null): boolean {
  return about?.mode === 'cloud' || about?.kind === 'cloud server'
}

export function useAbout() {
  return useQuery({
    queryKey: ['about'],
    queryFn: () => api.get<AboutInfo>('/api/about'),
    staleTime: Infinity,
  })
}
