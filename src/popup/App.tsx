import { useEffect, useState } from 'react'
import {
  DEFAULT_SETTINGS,
  HELPER,
  mediaKey,
  revealDownload,
  type DownloadedItem,
  type HistoryItem,
  type Job,
  type Settings,
} from '../shared'
import { Icon } from './icons'
import VideoCard from './VideoCard'
import { useVideos, type Card } from './videos'

type View = 'videos' | 'history' | 'settings' | 'help'

const isPanel = location.pathname.endsWith('sidepanel.html')

const btn =
  'inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-sm hover:bg-white/10 disabled:opacity-50 disabled:hover:bg-white/5'

function useStored<T>(area: chrome.storage.StorageArea, key: string, init: T) {
  const [value, setValue] = useState<T>(init)
  useEffect(() => {
    const load = () => area.get(key).then((r) => setValue((r[key] as T) ?? init))
    load()
    const onChanged = (changes: Record<string, unknown>) => key in changes && load()
    chrome.storage.onChanged.addListener(onChanged)
    return () => chrome.storage.onChanged.removeListener(onChanged)
  }, [area, key])
  return value
}

// The newest history entry for any of the card's URLs decides: a later success clears the error.
function failure(history: HistoryItem[], card: Card) {
  const last = history.find((h) => card.qualities.some((q) => q.url === h.url))
  return last?.status === 'failed' ? (last.error ?? 'Download failed') : undefined
}

function lastDownload(index: Record<string, DownloadedItem>, card: Card) {
  return [card.key, ...card.qualities.map((q) => q.url)]
    .map((u) => index[mediaKey(u)])
    .filter((d): d is DownloadedItem => !!d)
    .sort((a, b) => b.date - a.date)[0]
}

function VideosView() {
  const { cards, loading } = useVideos()
  const [hidden, setHidden] = useState<Set<string>>(new Set())
  const jobs = useStored<Job[]>(chrome.storage.session, 'jobs', [])
  const history = useStored<HistoryItem[]>(chrome.storage.local, 'history', [])
  const downloaded = useStored<Record<string, DownloadedItem>>(
    chrome.storage.local,
    'downloaded',
    {},
  )
  const visible = cards.filter((c) => !hidden.has(c.key))
  if (loading) return <p className="text-neutral-400">Loading…</p>
  if (!visible.length) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-neutral-400">
        <Icon name="video" className="size-10" />
        <p>No videos detected on this page.</p>
        <p className="text-xs">Play the video, then reopen this window.</p>
      </div>
    )
  }
  return (
    <ul className="flex flex-col gap-2">
      {visible.map((c) => (
        <VideoCard
          key={c.key}
          card={c}
          job={jobs.find((j) => c.qualities.some((q) => q.url === j.url))}
          error={failure(history, c)}
          downloaded={lastDownload(downloaded, c)}
          onHide={() => setHidden((h) => new Set(h).add(c.key))}
        />
      ))}
    </ul>
  )
}

function SubView({
  title,
  onBack,
  children,
}: {
  title: string
  onBack: () => void
  children: React.ReactNode
}) {
  return (
    <>
      <header className="mb-3 flex items-center gap-2">
        <button className={btn} onClick={onBack} aria-label="Back" title="Back">
          <Icon name="back" className="size-4" />
          Back
        </button>
        <h1 className="text-base font-semibold">{title}</h1>
      </header>
      {children}
    </>
  )
}

function HistoryView({ onBack }: { onBack: () => void }) {
  const history = useStored<HistoryItem[]>(chrome.storage.local, 'history', [])
  return (
    <SubView title="History" onBack={onBack}>
      {!history.length && <p className="text-neutral-400">No downloads yet.</p>}
      <ul className="flex flex-col gap-2">
        {history.map((h) => (
          <li key={h.id} className="rounded-xl border border-white/10 bg-[#2a2a2a] p-3">
            <div className="truncate font-medium" title={h.filename}>
              {h.filename}
            </div>
            <div className="mt-1 flex items-center justify-between gap-2 text-xs text-neutral-400">
              <span>
                {new Date(h.date).toLocaleString()} ·{' '}
                <span className={h.status === 'complete' ? 'text-green-400' : 'text-red-400'}>
                  {h.status === 'complete' ? 'Completed' : `Failed${h.error ? `: ${h.error}` : ''}`}
                </span>
              </span>
              {(h.path || h.downloadId !== undefined) && (
                <button
                  className={btn}
                  onClick={() => revealDownload(h)}
                  aria-label="Show in folder"
                  title="Show in folder"
                >
                  <Icon name="folder" className="size-4" />
                </button>
              )}
            </div>
          </li>
        ))}
      </ul>
    </SubView>
  )
}

function HelperStatus() {
  const [status, setStatus] = useState('Checking…')
  const [updating, setUpdating] = useState(false)

  const ping = () =>
    chrome.runtime
      .sendNativeMessage(HELPER, { type: 'ping' })
      .then((r) =>
        setStatus(r?.ok ? `Installed (yt-dlp ${r.ytdlp})` : 'Helper installed, yt-dlp missing'),
      )
      .catch(() => setStatus('Not installed'))
  useEffect(() => {
    ping()
  }, [])

  const update = async () => {
    setUpdating(true)
    try {
      const r = await chrome.runtime.sendNativeMessage(HELPER, { type: 'update' })
      setStatus(r.ok ? `Updated (yt-dlp ${r.ytdlp})` : `Update failed: ${r.output}`)
    } catch {
      setStatus('Not installed')
    }
    setUpdating(false)
  }

  return (
    <div className="flex flex-col gap-2 border-t border-white/10 pt-3">
      <div className="text-sm">
        Helper (YouTube, X): <span className="text-neutral-400">{status}</span>
      </div>
      <button className={`${btn} self-start`} onClick={update} disabled={updating}>
        {updating ? 'Updating…' : 'Update yt-dlp'}
      </button>
    </div>
  )
}

function AboutCard() {
  const { name, version } = chrome.runtime.getManifest()
  return (
    <section className="rounded-xl border border-white/10 bg-[#2a2a2a] p-3">
      <h2 className="font-semibold">{name}</h2>
      <p className="mt-1 text-xs text-neutral-400">Version {version}</p>
      <p className="text-xs text-neutral-400">Author: Stiger</p>
    </section>
  )
}

function SettingsView({ onBack }: { onBack: () => void }) {
  const stored = useStored<Partial<Settings>>(chrome.storage.sync, 'settings', {})
  const settings = { ...DEFAULT_SETTINGS, ...stored }
  const [maxDraft, setMaxDraft] = useState<string>()
  const save = (patch: Partial<Settings>) =>
    chrome.storage.sync.set({ settings: { ...settings, ...patch } })

  const copyInfo = () =>
    navigator.clipboard.writeText(
      JSON.stringify({ version: chrome.runtime.getManifest().version, settings }, null, 2),
    )

  return (
    <SubView title="Settings" onBack={onBack}>
      <div className="flex flex-col gap-4">
        <AboutCard />
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={settings.notifications}
            onChange={(e) => save({ notifications: e.target.checked })}
          />
          Show notifications
        </label>
        <label className="flex flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={settings.useLogin}
              onChange={(e) => save({ useLogin: e.target.checked })}
            />
            Use my Chrome login
          </span>
          <span className="text-xs text-neutral-400">
            Lets the helper download sensitive X posts and age-restricted YouTube videos. YouTube
            tries without login first.
          </span>
        </label>
        <label className="flex items-center justify-between gap-2">
          Max concurrent downloads
          <input
            type="number"
            min={1}
            max={16}
            value={maxDraft ?? settings.maxConcurrent}
            onChange={(e) => setMaxDraft(e.target.value)}
            onBlur={() => {
              const n = Math.round(Number(maxDraft ?? settings.maxConcurrent))
              save({
                maxConcurrent: Math.min(16, Math.max(1, n || DEFAULT_SETTINGS.maxConcurrent)),
              })
              setMaxDraft(undefined)
            }}
            className="w-20 rounded-lg border border-white/15 bg-[#2a2a2a] px-2 py-1"
          />
        </label>
        <button className={`${btn} self-start`} onClick={copyInfo}>
          <Icon name="copy" className="size-4" />
          Copy information to clipboard
        </button>
        <button
          className={`${btn} self-start`}
          onClick={() => chrome.storage.local.set({ downloaded: {} })}
        >
          Forget downloaded marks
        </button>
        <HelperStatus />
      </div>
    </SubView>
  )
}

function HelpView({ onBack }: { onBack: () => void }) {
  return (
    <SubView title="No video?" onBack={onBack}>
      <ul className="list-disc space-y-2 pl-5 text-neutral-300">
        <li>
          Play the video first, then reopen this window. Many sites only load the file once playback
          starts.
        </li>
        <li>Reload the page and press play again if nothing shows up.</li>
        <li>Some videos are streamed as HLS. Pick the quality you want from the list.</li>
        <li>
          YouTube and X need the Video Grabber helper (run <code>helper/install.sh</code>, requires
          yt-dlp). Age-restricted, members-only and private videos are not supported. On X, open the
          post itself first.
        </li>
        <li>Sites that use DRM (Netflix, Spotify and similar) are not supported.</li>
      </ul>
    </SubView>
  )
}

function FooterButton({
  icon,
  label,
  onClick,
}: {
  icon: Parameters<typeof Icon>[0]['name']
  label: string
  onClick: () => void
}) {
  return (
    <button
      onClick={onClick}
      aria-label={label}
      title={label}
      className="rounded-lg p-2 text-neutral-400 hover:bg-white/10 hover:text-white"
    >
      <Icon name={icon} />
    </button>
  )
}

export default function App() {
  const [view, setView] = useState<View>('videos')
  const back = () => setView('videos')

  // sidePanel.open must run synchronously inside the click, so the window id is fetched up front
  const [windowId, setWindowId] = useState<number>()
  useEffect(() => {
    chrome.windows.getCurrent().then((w) => setWindowId(w.id))
  }, [])

  const openSidePanel = () => {
    if (windowId === undefined) return
    chrome.sidePanel.open({ windowId })
    window.close()
  }

  return (
    <div className={`flex flex-col ${isPanel ? 'h-screen' : 'h-[500px] w-[420px]'}`}>
      <main className="min-h-0 flex-1 overflow-y-auto p-3">
        {view === 'videos' && <VideosView />}
        {view === 'history' && <HistoryView onBack={back} />}
        {view === 'settings' && <SettingsView onBack={back} />}
        {view === 'help' && <HelpView onBack={back} />}
      </main>
      <footer className="flex shrink-0 items-center justify-between border-t border-white/10 px-2 py-1.5">
        <FooterButton icon="settings" label="Settings" onClick={() => setView('settings')} />
        <div className="flex items-center gap-1">
          <button
            onClick={() => setView('help')}
            className="rounded-lg px-2 py-1 text-xs text-neutral-400 hover:bg-white/10 hover:text-white"
          >
            No video?
          </button>
          <FooterButton icon="history" label="History" onClick={() => setView('history')} />
          <FooterButton
            icon="folder"
            label="Open downloads folder"
            onClick={() => chrome.downloads.showDefaultFolder()}
          />
          <FooterButton
            icon="trash"
            label="Clear history"
            onClick={() => chrome.storage.local.set({ history: [] })}
          />
          {!isPanel && (
            <FooterButton icon="panel" label="Open side panel" onClick={openSidePanel} />
          )}
        </div>
      </footer>
    </div>
  )
}
