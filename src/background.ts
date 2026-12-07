import {
  FORBIDDEN_MESSAGE,
  getSettings,
  HELPER,
  mediaKey,
  safeName,
  type DownloadedItem,
  tabKey,
  type HistoryItem,
  type Job,
  type Kind,
  type MediaEntry,
} from './shared'

const SEGMENT_EXT = /\.(ts|m4s|cmfv|cmfa|aac)$/
const FILE_EXT = /\.(mp4|webm|mov|m4v|mkv)$/

// All storage writes go through one chain so concurrent events can't clobber each other.
let chain: Promise<unknown> = Promise.resolve()
const enqueue = (fn: () => Promise<unknown> | void) => (chain = chain.then(fn).catch(console.error))

const mutate = <T>(area: chrome.storage.StorageArea, key: string, init: T, fn: (v: T) => T) =>
  enqueue(async () => {
    const cur = ((await area.get(key))[key] as T | undefined) ?? init
    await area.set({ [key]: fn(cur) })
  })

const setBadge = (tabId: number, text: string) =>
  chrome.action.setBadgeText({ tabId, text }).catch(() => {})

chrome.runtime.onInstalled.addListener(() =>
  chrome.action.setBadgeBackgroundColor({ color: '#3b82f6' }),
)

// ---- sniffing ----

function classify(url: string, contentType: string): Kind | undefined {
  const path = new URL(url).pathname.toLowerCase()
  if (SEGMENT_EXT.test(path) || contentType === 'video/mp2t') return
  if (contentType.includes('mpegurl') || path.endsWith('.m3u8')) return 'hls'
  if (contentType === 'application/dash+xml' || path.endsWith('.mpd')) return 'dash'
  if (contentType.startsWith('video/') || contentType === 'audio/mp4' || FILE_EXT.test(path)) {
    return 'file'
  }
}

// Hotlink-protected CDNs only answer requests carrying the page's Referer. Our own fetches have none,
// so mirror the page's headers onto extension-initiated requests (tab id -1) to that host.
const ruleApplied = new Map<string, Promise<void>>()

function allowReferer(host: string, referer: string) {
  const sig = `${host} ${referer}`
  const existing = ruleApplied.get(sig)
  if (existing) return existing
  let hash = 5381
  for (const ch of host) hash = (hash * 33 + ch.charCodeAt(0)) & 0x3fffffff
  const id = hash || 1
  const update = chrome.declarativeNetRequest.updateSessionRules({
    removeRuleIds: [id],
    addRules: [
      {
        id,
        priority: 1,
        condition: { requestDomains: [host], tabIds: [chrome.tabs.TAB_ID_NONE] },
        action: {
          type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
          requestHeaders: [
            {
              header: 'Referer',
              operation: chrome.declarativeNetRequest.HeaderOperation.SET,
              value: referer,
            },
            {
              header: 'Origin',
              operation: chrome.declarativeNetRequest.HeaderOperation.SET,
              value: new URL(referer).origin,
            },
          ],
        },
      },
    ],
  })
  const applied = update.catch((e) => {
    ruleApplied.delete(sig)
    throw e
  })
  ruleApplied.set(sig, applied)
  return applied
}

const SNIFF_FILTER = {
  urls: ['<all_urls>'],
  types: [
    'main_frame',
    'sub_frame',
    'media',
    'xmlhttprequest',
    'other',
  ] as chrome.webRequest.ResourceType[],
}

// onSendHeaders precedes onHeadersReceived for the same request; remember the referer until then.
const referers = new Map<string, string>()

chrome.webRequest.onSendHeaders.addListener(
  (d) => {
    if (d.tabId < 0) return
    const sent = d.requestHeaders?.find((h) => h.name.toLowerCase() === 'referer')?.value
    const referer = sent ?? (d.initiator && d.initiator !== 'null' ? `${d.initiator}/` : undefined)
    if (!referer) return
    referers.set(d.requestId, referer)
    if (referers.size > 500) referers.delete(referers.keys().next().value!)
  },
  SNIFF_FILTER,
  ['requestHeaders', 'extraHeaders'],
)

chrome.webRequest.onHeadersReceived.addListener(
  (d) => {
    if (
      d.tabId < 0 ||
      d.url.includes('googlevideo.com') ||
      (d.statusCode !== 200 && d.statusCode !== 206)
    )
      return
    const header = (name: string) =>
      d.responseHeaders?.find((h) => h.name.toLowerCase() === name)?.value
    const contentType = (header('content-type') ?? '').split(';')[0].trim().toLowerCase()

    // Players pull files in ranges; only the first range is the video itself, the rest are fragments.
    const range = header('content-range')?.match(/bytes (\d+)-\d+\/(\d+|\*)/)
    if (range && range[1] !== '0') return

    const referer = referers.get(d.requestId)
    referers.delete(d.requestId)
    const kind = classify(d.url, contentType)
    if (!kind) return
    if (referer) allowReferer(new URL(d.url).hostname, referer).catch(console.error)
    const size = Number(range?.[2] ?? header('content-length'))
    // Tiny files are HLS fMP4 init segments (e.g. video.twimg.com), not playable videos.
    if (kind === 'file' && size > 0 && size < 100 * 1024) return
    addEntry(d.tabId, {
      url: d.url,
      kind,
      contentType,
      size: kind === 'file' && size > 0 ? size : undefined,
      referer,
    })
  },
  SNIFF_FILTER,
  ['responseHeaders', 'extraHeaders'],
)

function addEntry(tabId: number, entry: MediaEntry) {
  mutate<MediaEntry[]>(chrome.storage.session, tabKey(tabId), [], (list) => {
    if (list.some((e) => e.url === entry.url)) return list
    setBadge(tabId, String(list.length + 1))
    return [...list, entry]
  })
}

function clearTab(tabId: number) {
  mutate<MediaEntry[]>(chrome.storage.session, tabKey(tabId), [], () => [])
  setBadge(tabId, '')
}

// Cleared on the main_frame request itself: a separate navigation event can arrive after early subresource responses and wipe them.
chrome.webRequest.onBeforeRequest.addListener(
  (d) => {
    if (d.tabId >= 0) clearTab(d.tabId)
  },
  { urls: ['<all_urls>'], types: ['main_frame'] },
)

chrome.tabs.onRemoved.addListener((tabId) =>
  enqueue(() => chrome.storage.session.remove(tabKey(tabId))),
)

// ---- download queue ----

function updateJobs(fn: (jobs: Job[]) => void) {
  return enqueue(async () => {
    const jobs = ((await chrome.storage.session.get('jobs')).jobs as Job[] | undefined) ?? []
    fn(jobs)
    const { maxConcurrent } = await getSettings()
    const running = jobs.filter((j) => j.status === 'running').length
    const starts = jobs
      .filter((j) => j.status === 'queued')
      .slice(0, Math.max(0, maxConcurrent - running))
    starts.forEach((j) => (j.status = 'running'))
    await chrome.storage.session.set({ jobs })
    starts.forEach((j) => void launch(j))
  })
}

async function launch(job: Job) {
  try {
    if (job.kind === 'file') {
      const downloadId = await downloadAs(job.url, job.filename)
      await attachDownload(job.id, downloadId)
    } else if (job.kind === 'yt') {
      await launchYoutube(job)
    } else {
      await ensureOffscreen()
      const { maxConcurrent } = await getSettings()
      await chrome.runtime.sendMessage({
        target: 'offscreen',
        type: 'hls',
        jobId: job.id,
        url: job.url,
        filename: job.filename,
        maxConcurrent,
        referer: job.referer,
      })
    }
  } catch (e) {
    fail(job.id, String(e))
  }
}

// Chrome drops `filename` for blob URLs, and "ask where to save" or another extension's
// onDeterminingFilename listener can override it, so we suggest the name again there.
const pendingNames = new Map<string, string>()

async function downloadAs(url: string, filename: string) {
  const dot = filename.lastIndexOf('.')
  const ext = dot > 0 ? filename.slice(dot) : ''
  const name = safeName(dot > 0 ? filename.slice(0, dot) : filename) + ext
  pendingNames.set(url, name)
  try {
    return await chrome.downloads.download({ url, filename: name })
  } catch (e) {
    pendingNames.delete(url)
    throw e
  }
}

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const key = [item.url, item.finalUrl].find((u) => pendingNames.has(u))
  if (item.byExtensionId === chrome.runtime.id && key) {
    suggest({ filename: pendingNames.get(key)!, conflictAction: 'uniquify' })
    pendingNames.delete(key)
  } else {
    suggest()
  }
})

// An open native port keeps the service worker alive for the length of the download.
async function launchYoutube(job: Job) {
  const { useLogin } = await getSettings()
  const port = chrome.runtime.connectNative(HELPER)
  let finished = false
  port.onMessage.addListener((msg) => {
    if (msg.type === 'progress') {
      updateJobs((jobs) => {
        const j = jobs.find((x) => x.id === job.id)
        if (j) Object.assign(j, { done: Math.round(msg.percent), total: 100 })
      })
    } else if (msg.type === 'done' || msg.type === 'error') {
      finished = true
      port.disconnect()
      updateJobs((jobs) => {
        const j = jobs.find((x) => x.id === job.id)
        if (j) settle(jobs, j, msg.type === 'error' ? msg.error : undefined, msg.path)
      })
    }
  })
  port.onDisconnect.addListener(() => {
    if (!finished) fail(job.id, chrome.runtime.lastError?.message ?? 'YouTube helper stopped')
  })
  port.postMessage({
    type: 'download',
    jobId: job.id,
    url: job.url,
    height: job.height,
    filename: job.filename,
    useLogin,
  })
}

// A fast download can finish before its id is stored, so the onChanged event finds no job; check state here too.
async function attachDownload(jobId: string, downloadId: number, extra: Partial<Job> = {}) {
  await updateJobs((jobs) => {
    const job = jobs.find((j) => j.id === jobId)
    if (job) Object.assign(job, extra, { downloadId })
  })
  const [item] = await chrome.downloads.search({ id: downloadId })
  if (item && item.state !== 'in_progress') settleDownload(item)
}

function settleDownload(item: chrome.downloads.DownloadItem) {
  updateJobs((jobs) => {
    const job = jobs.find((j) => j.downloadId === item.id)
    if (job) {
      settle(
        jobs,
        job,
        item.state === 'complete'
          ? undefined
          : item.error === 'SERVER_FORBIDDEN'
            ? FORBIDDEN_MESSAGE
            : (item.error ?? 'interrupted'),
        item.filename,
      )
    }
  })
}

// Service workers can't create blob URLs and the popup closes mid-download, so HLS runs in an offscreen document.
let creating: Promise<void> | undefined
let closing: Promise<unknown> = Promise.resolve()

// Memoised: jobs started together would otherwise race and the second createDocument rejects.
function ensureOffscreen() {
  creating ??= (async () => {
    await closing
    const open = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
    })
    if (open.length) return
    await chrome.offscreen.createDocument({
      url: 'offscreen.html',
      reasons: [chrome.offscreen.Reason.BLOBS],
      justification: 'Assemble HLS segments into a downloadable blob',
    })
  })().catch((e) => {
    creating = undefined
    throw e
  })
  return creating
}

function closeOffscreen() {
  creating = undefined
  closing = chrome.offscreen.closeDocument().catch(() => {})
}

// Must run inside updateJobs: it mutates the job list in place.
function settle(jobs: Job[], job: Job, error?: string, filename?: string) {
  jobs.splice(jobs.indexOf(job), 1)
  if (job.blobUrl) {
    chrome.runtime
      .sendMessage({ target: 'offscreen', type: 'revoke', url: job.blobUrl })
      .catch(() => {})
  }
  if (!jobs.some((j) => j.kind === 'hls')) closeOffscreen()

  const item: HistoryItem = {
    id: crypto.randomUUID(),
    url: job.url,
    title: job.title,
    filename: (filename ?? job.filename).split(/[\\/]/).pop()!,
    date: Date.now(),
    status: error ? 'failed' : 'complete',
    downloadId: error ? undefined : job.downloadId,
    path: job.kind === 'yt' && !error ? filename : undefined,
    error,
  }
  mutate<HistoryItem[]>(chrome.storage.local, 'history', [], (h) => [item, ...h].slice(0, 200))
  if (!error) {
    const entry: DownloadedItem = {
      date: item.date,
      filename: item.filename,
      path: item.path,
      downloadId: item.downloadId,
    }
    mutate<Record<string, DownloadedItem>>(chrome.storage.local, 'downloaded', {}, (d) => ({
      ...d,
      ...Object.fromEntries((job.keys ?? []).map((k) => [k, entry])),
    }))
  }
  notify(item)
}

async function notify(item: HistoryItem) {
  if (!(await getSettings()).notifications) return
  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/128.png',
    title: item.status === 'complete' ? 'Download complete' : 'Download failed',
    message: item.status === 'complete' ? item.filename : `${item.title}: ${item.error}`,
  })
}

const fail = (jobId: string, error: string) =>
  updateJobs((jobs) => {
    const job = jobs.find((j) => j.id === jobId)
    if (job) settle(jobs, job, error)
  })

chrome.downloads.onChanged.addListener(async (delta) => {
  const state = delta.state?.current
  if (state !== 'complete' && state !== 'interrupted') return
  const [item] = await chrome.downloads.search({ id: delta.id })
  if (item) settleDownload(item)
})

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  switch (msg.type) {
    case 'set-referer':
      Promise.all((msg.hosts as string[]).map((host) => allowReferer(host, msg.referer))).finally(
        () => sendResponse(),
      )
      return true
    case 'download':
      if (msg.referer) allowReferer(new URL(msg.url).hostname, msg.referer).catch(console.error)
      updateJobs((jobs) => {
        if (jobs.some((j) => j.url === msg.url)) return
        jobs.push({
          id: crypto.randomUUID(),
          url: msg.url,
          title: msg.title,
          filename: msg.filename,
          kind: msg.kind,
          height: msg.height,
          referer: msg.referer,
          keys: [...new Set([mediaKey(msg.url), mediaKey(msg.masterUrl ?? msg.url)])],
          status: 'queued',
          done: 0,
          total: 0,
        })
      })
      break
    case 'progress':
      updateJobs((jobs) => {
        const job = jobs.find((j) => j.id === msg.jobId)
        if (job) Object.assign(job, { done: msg.done, total: msg.total })
      })
      break
    case 'job-ready':
      downloadAs(msg.blobUrl, msg.filename)
        .then((downloadId) =>
          attachDownload(msg.jobId, downloadId, { blobUrl: msg.blobUrl, filename: msg.filename }),
        )
        .catch((e) => fail(msg.jobId, String(e)))
      break
    case 'job-error':
      fail(msg.jobId, msg.error)
      break
  }
})
