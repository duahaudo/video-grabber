export const HELPER = 'com.videograbber.helper'

export type Kind = 'file' | 'hls' | 'dash'

export interface MediaEntry {
  url: string
  kind: Kind
  contentType?: string
  size?: number
  referer?: string
}

export interface Settings {
  notifications: boolean
  useLogin: boolean
  maxConcurrent: number
}

export const DEFAULT_SETTINGS: Settings = {
  notifications: true,
  useLogin: true,
  maxConcurrent: 6,
}

export async function getSettings(): Promise<Settings> {
  const { settings } = await chrome.storage.sync.get('settings')
  return { ...DEFAULT_SETTINGS, ...(settings as Partial<Settings> | undefined) }
}

export interface Job {
  id: string
  url: string
  title: string
  // for hls the extension is added once the output format is known
  filename: string
  kind: 'file' | 'hls' | 'yt'
  height?: number
  referer?: string
  keys?: string[]
  status: 'queued' | 'running'
  done: number
  total: number
  downloadId?: number
  blobUrl?: string
}

export interface HistoryItem {
  id: string
  url: string
  title: string
  filename: string
  date: number
  status: 'complete' | 'failed'
  downloadId?: number
  path?: string
  error?: string
}

export const FORBIDDEN_MESSAGE =
  'Server refused (403) – site blocks downloads from outside its page'

export interface DownloadedItem {
  date: number
  filename: string
  path?: string
  downloadId?: number
}

// Tokens in the query rotate per request, so only origin + path identify a media URL.
export function mediaKey(url: string) {
  const u = new URL(url)
  const host = u.hostname.replace(/^(www|m)\./, '')
  const id =
    host === 'youtu.be'
      ? u.pathname.slice(1)
      : host === 'youtube.com'
        ? (u.searchParams.get('v') ?? u.pathname.match(/^\/(?:shorts|live)\/([^/]+)/)?.[1])
        : undefined
  return id ? `yt:${id}` : `url:${u.origin}${u.pathname}`
}

export const revealDownload = ({ path, downloadId }: { path?: string; downloadId?: number }) =>
  path
    ? chrome.runtime.sendNativeMessage(HELPER, { type: 'reveal', path })
    : downloadId !== undefined && chrome.downloads.show(downloadId)

export const tabKey = (tabId: number) => `tab:${tabId}`

export const safeName = (name: string) =>
  name
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, 120) || 'video'
