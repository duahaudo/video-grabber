interface Variant {
  url: string
  bandwidth?: number
  width?: number
  height?: number
  separateAudio: boolean
}

interface KeyInfo {
  uri: string
  iv?: Uint8Array
}

export interface Segment {
  url: string
  sequence: number
  key?: KeyInfo
  range?: [start: number, end: number]
}

interface MediaPlaylist {
  segments: Segment[]
  initUrl?: string
  initRange?: [start: number, end: number]
  live: boolean
}

export const isMaster = (text: string) => text.includes('#EXT-X-STREAM-INF')
export const isLive = (text: string) => !text.includes('#EXT-X-ENDLIST')

function parseAttrs(line: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  for (const [, k, v] of line
    .slice(line.indexOf(':') + 1)
    .matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) {
    attrs[k] = v.replace(/^"|"$/g, '')
  }
  return attrs
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/i, '').padStart(32, '0')
  return Uint8Array.from(clean.match(/../g)!, (b) => parseInt(b, 16))
}

// "len[@offset]"; without an offset the range continues from the end of the previous one for the same URI
function parseRange(value: string, previousEnd = 0): [number, number] {
  const [len, offset] = value.split('@').map(Number)
  const start = offset ?? previousEnd
  return [start, start + len - 1]
}

const lines = (text: string) => text.split(/\r?\n/).map((l) => l.trim())

export function parseMaster(text: string, base: string): Variant[] {
  const all = lines(text)
  const variants: Variant[] = []
  // ffmpeg-less: a rendition in a separate audio playlist can't be muxed in
  const audioGroups = new Set(
    all
      .filter((l) => l.startsWith('#EXT-X-MEDIA:'))
      .map(parseAttrs)
      .filter((a) => a.TYPE === 'AUDIO' && a.URI)
      .map((a) => a['GROUP-ID']),
  )
  all.forEach((line, i) => {
    if (!line.startsWith('#EXT-X-STREAM-INF:')) return
    const uri = all.slice(i + 1).find((l) => l && !l.startsWith('#'))
    if (!uri) return
    const attrs = parseAttrs(line)
    const [width, height] = (attrs.RESOLUTION ?? '').split('x').map(Number)
    variants.push({
      url: new URL(uri, base).href,
      bandwidth: attrs.BANDWIDTH ? Number(attrs.BANDWIDTH) : undefined,
      width: width || undefined,
      height: height || undefined,
      separateAudio: !!attrs.AUDIO && audioGroups.has(attrs.AUDIO),
    })
  })
  return variants
}

export function parseMedia(text: string, base: string): MediaPlaylist {
  const abs = (u: string) => new URL(u, base).href
  const segments: Segment[] = []
  let sequence = 0
  let key: KeyInfo | undefined
  let initUrl: string | undefined
  let initRange: [number, number] | undefined
  let pendingRange: string | undefined
  const ends = new Map<string, number>()

  for (const line of lines(text)) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) {
      sequence = Number(line.split(':')[1])
    } else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = parseAttrs(line)
      if (attrs.METHOD === 'NONE') key = undefined
      else if (attrs.METHOD === 'AES-128' && attrs.URI) {
        key = { uri: abs(attrs.URI), iv: attrs.IV ? hexToBytes(attrs.IV) : undefined }
      } else throw new Error(`Unsupported encryption: ${attrs.METHOD}`)
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.split(':')[1]
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const uri = parseAttrs(line).URI
      if (uri && !initUrl) {
        initUrl = abs(uri)
        const br = parseAttrs(line).BYTERANGE
        if (br) initRange = parseRange(br, ends.get(initUrl))
        if (initRange) ends.set(initUrl, initRange[1] + 1)
      }
    } else if (line && !line.startsWith('#')) {
      const url = abs(line)
      let range: [number, number] | undefined
      if (pendingRange) {
        range = parseRange(pendingRange, ends.get(url))
        ends.set(url, range[1] + 1)
        pendingRange = undefined
      }
      segments.push({ url, sequence: sequence++, key, range })
    }
  }
  return {
    segments,
    initUrl,
    initRange,
    live: isLive(text),
  }
}
