import { useCallback, useEffect, useRef, useState } from 'react'
import { isLive, isMaster, parseMaster } from '../hls'
import { HELPER, getSettings, tabKey, type MediaEntry } from '../shared'

export interface Quality {
  url: string
  label: string
  note?: string
  height?: number
}

export interface Card {
  key: string
  kind: 'file' | 'hls' | 'dash' | 'stream' | 'yt'
  title: string
  ext: string
  format: string
  size?: number
  qualities: Quality[]
  note?: string
  thumb?: string
  duration?: number
  referer?: string
}

interface Scanned {
  src: string
  height: number
  title: string
  thumb?: string
  duration?: number
}

// Runs inside the page, so it must stay self-contained.
function scanPage() {
  const found: Scanned[] = []
  document.querySelectorAll('video').forEach((v) => {
    let thumb = v.poster || undefined
    if (!thumb && v.videoWidth) {
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 320
        canvas.height = Math.round((320 * v.videoHeight) / v.videoWidth)
        canvas.getContext('2d')!.drawImage(v, 0, 0, canvas.width, canvas.height)
        thumb = canvas.toDataURL('image/jpeg', 0.7)
      } catch {
        // cross-origin video taints the canvas; fall back to the placeholder
      }
    }
    const duration = Number.isFinite(v.duration) && v.duration > 0 ? v.duration : undefined
    const srcs = [v.currentSrc, ...Array.from(v.querySelectorAll('source')).map((s) => s.src)]
    for (const src of srcs) {
      if (src) {
        found.push({
          src,
          height: v.videoHeight,
          title: document.title,
          thumb,
          duration,
        })
      }
    }
  })
  return found
}

const TYPE_EXT: Record<string, string> = {
  'video/mp4': 'mp4',
  'audio/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-matroska': 'mkv',
  'video/x-flv': 'flv',
  'video/x-msvideo': 'avi',
  'application/vnd.apple.mpegurl': 'mp4',
  'application/x-mpegurl': 'mp4',
}

const extOf = (url: string, contentType = '') =>
  new URL(url).pathname.match(/\.(mp4|webm|mov|m4v|mkv)$/i)?.[1].toLowerCase() ??
  TYPE_EXT[contentType] ??
  'mp4'

const isX = (url: string) => /^(www\.|mobile\.)?(x|twitter)\.com$/.test(new URL(url).hostname)

const helperUrl = (url = '') => {
  const u = new URL(url || 'about:blank')
  const watch =
    /(^|\.)youtube\.com$/.test(u.hostname) &&
    (u.pathname === '/watch' || u.pathname.startsWith('/shorts/'))
  const post = isX(u.href) && /^\/[^/]+\/status\/\d+/.test(u.pathname)
  return watch || post || u.hostname === 'youtu.be' ? url : undefined
}

interface YtInfo {
  id?: string
  title?: string
  duration?: number
  thumbnail?: string
  heights?: number[]
  error?: string
}

const ytCache = new Map<string, YtInfo>()

const helperError = (x: boolean, useLogin: boolean, error?: string) => {
  if (!error) return 'No downloadable video found'
  if (/no video/i.test(error)) return 'No downloadable video in this post'
  if (/authenticat|sign in|log ?in|login|sensitive|\bage\b/i.test(error)) {
    const hint = useLogin ? '' : " (turn on 'Use my Chrome login' in Settings)"
    return `${x ? 'X' : 'YouTube'} requires login for this video${hint}`
  }
  return error.replace(/^ERROR: (\[[^\]]+\] [^:]+: )?/, '')
}

async function helperCard(url: string, tabTitle: string): Promise<Card> {
  const x = isX(url)
  const unavailable = (note: string): Card => ({
    key: url,
    kind: 'stream',
    title: tabTitle,
    ext: '',
    format: x ? 'X' : 'YT',
    qualities: [],
    note,
  })
  const { useLogin } = await getSettings()
  let info = ytCache.get(url)
  if (!info) {
    try {
      info = (await chrome.runtime.sendNativeMessage(HELPER, {
        type: 'info',
        url,
        useLogin,
      })) as YtInfo
    } catch {
      return unavailable('Video Grabber helper is not installed (see Help).')
    }
    if (info?.heights?.length) ytCache.set(url, info)
  }
  if (!info?.heights?.length) return unavailable(helperError(x, useLogin, info?.error))
  return {
    key: url,
    kind: 'yt',
    title: info.title ?? tabTitle,
    ext: 'mp4',
    format: x ? 'X' : 'YT',
    qualities: info.heights.map((h) => ({ url, label: `${h}p`, height: h })),
    thumb: info.thumbnail ?? (x ? undefined : `https://i.ytimg.com/vi/${info.id}/hqdefault.jpg`),
    duration: info.duration,
  }
}

// Runs inside the page, so it must stay self-contained.
function playingPostUrl() {
  const visibleArea = (v: HTMLVideoElement) => {
    const r = v.getBoundingClientRect()
    const w = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0)
    const h = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0)
    return w > 0 && h > 0 ? w * h : 0
  }
  const videos = Array.from(document.querySelectorAll('video')).filter((v) => visibleArea(v) > 0)
  const best =
    videos.find((v) => !v.paused) ?? videos.sort((a, b) => visibleArea(b) - visibleArea(a))[0]
  return best?.closest('article')?.querySelector('a[href*="/status/"] time')?.closest('a')?.href
}

async function xPlayingPost(tabId: number) {
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, func: playingPostUrl })
    return res?.result ?? undefined
  } catch {
    // restricted or discarded tab: fall back to the normal flow
  }
}

async function toCard(entry: MediaEntry, title: string, scan?: Scanned): Promise<Card> {
  const base = {
    key: entry.url,
    title,
    thumb: scan?.thumb,
    duration: scan?.duration,
    referer: entry.referer,
  }
  if (entry.kind === 'dash') {
    return {
      ...base,
      kind: 'dash',
      ext: 'mpd',
      format: 'DASH',
      qualities: [{ url: entry.url, label: '' }],
    }
  }
  if (entry.kind === 'file') {
    const ext = extOf(entry.url, entry.contentType)
    return {
      ...base,
      kind: 'file',
      ext,
      format: 'FMT',
      size: entry.size,
      qualities: [{ url: entry.url, label: scan?.height ? `${scan.height}p` : '' }],
    }
  }
  const hls = { ...base, kind: 'hls' as const, ext: 'mp4', format: 'HLS' }
  const single = { ...hls, qualities: [{ url: entry.url, label: 'Auto' }] }
  try {
    const text = await (await fetch(entry.url)).text()
    if (!isMaster(text)) {
      return {
        ...single,
        note: isLive(text) ? "Live stream – downloads what's available so far" : undefined,
      }
    }
    const variants = parseMaster(text, entry.url).sort(
      (a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0),
    )
    if (!variants.length) return single
    return {
      ...hls,
      qualities: variants.map((v) => ({
        url: v.url,
        label: v.height ? `${v.height}p` : `${Math.round((v.bandwidth ?? 0) / 1000)} kbps`,
        note: v.separateAudio ? 'May download without sound' : undefined,
      })),
    }
  } catch {
    return single
  }
}

export function useVideos() {
  const [cards, setCards] = useState<Card[]>([])
  const [loading, setLoading] = useState(true)
  const token = useRef(0)
  const tabId = useRef<number | undefined>(undefined)

  const refresh = useCallback(async () => {
    const mine = ++token.current
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    if (!tab?.id) return setLoading(false)
    tabId.current = tab.id

    const sniffed = ((await chrome.storage.session.get(tabKey(tab.id)))[tabKey(tab.id)] ??
      []) as MediaEntry[]
    const onX = !!tab.url && isX(tab.url)
    const post = helperUrl(tab.url) ?? (onX ? await xPlayingPost(tab.id) : undefined)
    if (mine !== token.current) return
    let lead: Card | undefined
    if (post) {
      const card = await helperCard(post, tab.title ?? 'video')
      if (mine !== token.current) return
      if (card.kind === 'yt' || !isX(post)) {
        setCards([card])
        return setLoading(false)
      }
      lead = card
    }
    let scanned: Scanned[] = []
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: scanPage,
      })
      scanned = results.flatMap((r) => r.result ?? [])
    } catch {
      // restricted page (chrome://, web store): sniffed entries only
    }

    const title = tab.title || scanned[0]?.title || 'video'
    const entries = [...sniffed]
    for (const s of scanned) {
      if (s.src.startsWith('blob:') || entries.some((e) => e.url === s.src)) continue
      entries.push({ url: s.src, kind: /\.m3u8(\?|$)/i.test(s.src) ? 'hls' : 'file' })
    }

    const fallback = scanned.find((s) => s.thumb || s.duration)
    const built = await Promise.all(
      entries.map((e) => toCard(e, title, scanned.find((s) => s.src === e.url) ?? fallback)),
    )
    // a player often fetches a variant playlist after the master; it belongs to the master's card
    const variantUrls = new Set(
      built.filter((c) => c.qualities.length > 1).flatMap((c) => c.qualities.map((q) => q.url)),
    )
    let next = built
      .filter((c) => c.qualities.length > 1 || !variantUrls.has(c.key))
      .sort((a, b) => Number(b.kind === 'file') - Number(a.kind === 'file'))

    if (!next.length && scanned.some((s) => s.src.startsWith('blob:'))) {
      next = [
        {
          key: 'stream',
          kind: 'stream',
          title,
          ext: '',
          format: 'Streaming player',
          qualities: [],
          thumb: fallback?.thumb,
          duration: fallback?.duration,
        },
      ]
    }
    if (mine !== token.current) return
    setCards(lead ? [lead, ...next] : next)
    setLoading(false)
  }, [])

  useEffect(() => {
    refresh()
    const onStorage = (changes: Record<string, unknown>) =>
      tabId.current !== undefined && tabKey(tabId.current) in changes && refresh()
    const onUpdated = (id: number, info: chrome.tabs.OnUpdatedInfo) => {
      if (id === tabId.current && (info.status === 'complete' || info.url)) refresh()
    }
    chrome.tabs.onActivated.addListener(refresh)
    chrome.tabs.onUpdated.addListener(onUpdated)
    chrome.storage.onChanged.addListener(onStorage)
    return () => {
      chrome.tabs.onActivated.removeListener(refresh)
      chrome.tabs.onUpdated.removeListener(onUpdated)
      chrome.storage.onChanged.removeListener(onStorage)
    }
  }, [refresh])

  return { cards, loading }
}
