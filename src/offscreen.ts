import muxjs from 'mux.js'
import { FORBIDDEN_MESSAGE } from './shared'
import { isMaster, parseMaster, parseMedia, type Segment } from './hls'

interface HlsMessage {
  jobId: string
  url: string
  filename: string
  maxConcurrent: number
  referer?: string
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    url: string,
  ) {
    super(status === 403 ? `${FORBIDDEN_MESSAGE} (${url})` : `HTTP ${status} for ${url}`)
  }
}

const send = (msg: object) => chrome.runtime.sendMessage(msg).catch(() => {})

chrome.runtime.onMessage.addListener((msg) => {
  if (msg.target !== 'offscreen') return
  if (msg.type === 'hls') void run(msg)
  if (msg.type === 'revoke') URL.revokeObjectURL(msg.url)
})

async function run(msg: HlsMessage) {
  try {
    const { parts, ext } = await download(msg)
    const type = ext === 'mp4' ? 'video/mp4' : 'video/mp2t'
    const blobUrl = URL.createObjectURL(new Blob(parts as BlobPart[], { type }))
    send({
      type: 'job-ready',
      jobId: msg.jobId,
      blobUrl,
      filename: `${msg.filename}.${ext}`,
    })
  } catch (e) {
    send({
      type: 'job-error',
      jobId: msg.jobId,
      error: e instanceof Error ? e.message : String(e),
    })
  }
}

async function retry<T>(fn: () => Promise<T>, retries = 3): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      const permanent =
        e instanceof HttpError &&
        e.status >= 400 &&
        e.status < 500 &&
        ![408, 429].includes(e.status)
      if (permanent || attempt >= retries) throw e
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)))
    }
  }
}

const fetchOk = async (url: string, range?: [number, number]) => {
  const res = await fetch(url, {
    credentials: 'include',
    headers: range ? { Range: `bytes=${range[0]}-${range[1]}` } : undefined,
  })
  if (!res.ok) throw new HttpError(res.status, url)
  return res
}

const getBytes = (url: string, range?: [number, number]) =>
  retry(async () => {
    const res = await fetchOk(url, range)
    const bytes = new Uint8Array(await res.arrayBuffer())
    // a server that ignores Range answers 200 with the whole file
    return range && res.status === 200 ? bytes.slice(range[0], range[1] + 1) : bytes
  })

async function mapPool<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>) {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const i = next++
      try {
        out[i] = await fn(items[i], i)
      } catch (e) {
        next = items.length
        throw e
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return out
}

const keys = new Map<string, Promise<CryptoKey>>()
const getKey = (uri: string) => {
  if (!keys.has(uri)) {
    const key = getBytes(uri).then((raw) =>
      crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt']),
    )
    key.catch(() => keys.delete(uri))
    keys.set(uri, key)
  }
  return keys.get(uri)!
}

async function decrypt(seg: Segment, data: Uint8Array) {
  let iv = seg.key!.iv
  if (!iv) {
    iv = new Uint8Array(16)
    new DataView(iv.buffer).setUint32(12, seg.sequence)
  }
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-CBC', iv: iv as BufferSource },
    await getKey(seg.key!.uri),
    data as BufferSource,
  )
  return new Uint8Array(plain)
}

function transmux(segments: Uint8Array[]) {
  const transmuxer = new muxjs.mp4.Transmuxer({ keepOriginalTimestamps: false })
  const out: Uint8Array[] = []
  transmuxer.on('data', (s: { initSegment: Uint8Array; data: Uint8Array }) => {
    if (!out.length) out.push(s.initSegment)
    out.push(s.data)
  })
  for (const seg of segments) {
    transmuxer.push(seg)
    transmuxer.flush()
  }
  if (!out.length) throw new Error('transmux produced no output')
  return out
}

async function download({ jobId, url, maxConcurrent, referer }: HlsMessage) {
  // rules must exist before the first request to a host, and segment/key hosts can differ from the playlist's
  const allow = async (urls: (string | undefined)[]) => {
    if (!referer) return
    const hosts = [...new Set(urls.filter(Boolean).map((u) => new URL(u!).hostname))]
    await chrome.runtime.sendMessage({ type: 'set-referer', hosts, referer })
  }

  await allow([url])
  let playlistUrl = url
  let text = await (await fetchOk(url)).text()
  if (isMaster(text)) {
    const best = parseMaster(text, url).sort((a, b) => (b.bandwidth ?? 0) - (a.bandwidth ?? 0))[0]
    if (!best) throw new Error('Playlist has no variants')
    playlistUrl = best.url
    await allow([playlistUrl])
    text = await (await fetchOk(playlistUrl)).text()
  }

  const { segments, initUrl, initRange } = parseMedia(text, playlistUrl)
  if (!segments.length) throw new Error('Playlist has no segments')
  await allow([initUrl, ...segments.flatMap((s) => [s.url, s.key?.uri])])

  const init = initUrl ? await getBytes(initUrl, initRange) : undefined
  let done = 0
  let lastSent = 0
  const report = () => {
    const now = Date.now()
    if (done < segments.length && now - lastSent < 250) return
    lastSent = now
    send({
      type: 'progress',
      jobId,
      done,
      total: segments.length,
    })
  }
  // ponytail: whole file is buffered in RAM; if large downloads fail, stream to OPFS (FileSystemWritableFileStream) instead
  const data = await mapPool(segments, maxConcurrent, async (seg) => {
    let bytes = await getBytes(seg.url, seg.range)
    if (seg.key) bytes = await decrypt(seg, bytes)
    done++
    report()
    return bytes
  })

  const isFmp4 = (b: Uint8Array) =>
    ['ftyp', 'moof', 'styp'].includes(String.fromCharCode(...b.subarray(4, 8)))
  if (init || isFmp4(data[0])) return { parts: init ? [init, ...data] : data, ext: 'mp4' }
  try {
    return { parts: transmux(data), ext: 'mp4' }
  } catch (e) {
    console.warn('transmux failed, saving raw .ts', e)
    return { parts: data, ext: 'ts' }
  }
}
