import { useEffect, useState } from 'react'
import { revealDownload, safeName, type DownloadedItem, type Job } from '../shared'
import { Icon } from './icons'
import type { Card } from './videos'

const chip = 'rounded border border-sky-500/50 px-1.5 py-0.5 font-mono text-xs text-sky-300'

function relativeDate(ts: number) {
  const days = Math.floor((Date.now() - ts) / 86_400_000)
  return days < 1 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`
}

const formatDuration = (s: number) => {
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = Math.floor(s % 60)
  const mmss = `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
  return h ? `${h}:${mmss}` : mmss
}

export default function VideoCard({
  card,
  job,
  error,
  downloaded,
  onHide,
}: {
  card: Card
  job?: Job
  error?: string
  downloaded?: DownloadedItem
  onHide: () => void
}) {
  const [name, setName] = useState(card.title)
  const [editing, setEditing] = useState(false)
  const [selected, setSelected] = useState(() =>
    Math.max(
      0,
      card.qualities.findIndex((q) => (q.height ?? 0) <= 1080),
    ),
  )
  const [menuOpen, setMenuOpen] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!menuOpen) return
    const close = () => setMenuOpen(false)
    document.addEventListener('click', close)
    return () => document.removeEventListener('click', close)
  }, [menuOpen])

  const quality = card.qualities[Math.min(selected, card.qualities.length - 1)]
  const filename = card.kind === 'file' ? `${name}.${card.ext}` : name
  const pct = job?.total ? Math.round((job.done / job.total) * 100) : 0
  const canDownload = card.kind === 'file' || card.kind === 'hls' || card.kind === 'yt'

  const download = () =>
    chrome.runtime.sendMessage({
      type: 'download',
      url: quality.url,
      title: name,
      kind: card.kind,
      height: quality.height,
      referer: card.referer,
      masterUrl: card.key,
      filename: card.kind === 'file' ? `${safeName(name)}.${card.ext}` : safeName(name),
    })

  const copyUrl = async () => {
    await navigator.clipboard.writeText(quality.url)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  const again = !!downloaded && !job && !error
  const buttonLabel = !job
    ? error
      ? 'Failed – retry'
      : 'Download'
    : job.status === 'queued'
      ? 'Queued'
      : job.total
        ? `${pct}%`
        : '…'
  const solid = again
    ? 'border border-white/25 text-neutral-200 hover:bg-white/10'
    : 'bg-[#3b82c4] text-white hover:bg-[#4a90d2]'
  const primary = canDownload ? download : copyUrl
  const notes = [
    card.kind !== 'stream' && card.note,
    quality?.note,
    card.kind === 'dash' && 'DASH streams not supported yet',
  ]

  return (
    <li className="rounded-xl border border-white/10 bg-[#2a2a2a] p-2.5">
      <div className="flex gap-2.5">
        <div className="relative aspect-video w-[136px] shrink-0 overflow-hidden rounded-lg bg-[#171717]">
          {card.thumb ? (
            <img src={card.thumb} alt="" className="size-full object-cover" />
          ) : (
            <div className="flex size-full items-center justify-center text-neutral-600">
              <Icon name="film" className="size-8" />
            </div>
          )}
          {card.duration !== undefined && (
            <span className="absolute bottom-1 left-1 rounded bg-black/70 px-1.5 py-0.5 font-mono text-[11px] text-white">
              {formatDuration(card.duration)}
            </span>
          )}
        </div>

        <div className="flex min-w-0 flex-1 flex-col justify-between gap-2">
          <div className="flex items-start gap-1.5">
            <span className={`${chip} shrink-0`}>{card.format}</span>
            {editing ? (
              <input
                autoFocus
                value={name}
                aria-label="File name"
                onChange={(e) => setName(e.target.value)}
                onBlur={() => {
                  setName((n) => n.trim() || card.title)
                  setEditing(false)
                }}
                onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                className="min-w-0 flex-1 rounded border border-white/20 bg-[#1f1f1f] px-1 text-sm"
              />
            ) : (
              <span
                className="line-clamp-2 min-w-0 flex-1 break-all text-sm leading-snug"
                title={filename}
              >
                {filename}
              </span>
            )}
            <button
              onClick={onHide}
              aria-label="Hide"
              title="Hide"
              className="shrink-0 rounded p-0.5 text-neutral-400 hover:bg-white/10 hover:text-white"
            >
              <Icon name="close" className="size-4" />
            </button>
          </div>

          {notes.filter(Boolean).map((n) => (
            <p key={String(n)} className="text-xs text-neutral-400">
              {n}
            </p>
          ))}

          {again && (
            <button
              onClick={() => revealDownload(downloaded)}
              title={downloaded.filename}
              className="self-start text-left text-xs text-green-400 hover:underline"
            >
              ✓ Downloaded {relativeDate(downloaded.date)}
            </button>
          )}

          <div className="flex min-w-0 items-center gap-1">
            <button
              onClick={() => setEditing(true)}
              aria-label="Rename"
              title="Rename"
              className="rounded p-1 text-neutral-400 hover:bg-white/10 hover:text-white"
            >
              <Icon name="pencil" className="size-4" />
            </button>

            {card.kind !== 'stream' && (
              <div className="flex min-w-0 items-center gap-1">
                <span className={chip}>{card.ext.toUpperCase()}</span>
                {card.qualities.length > 1 ? (
                  <label className={`${chip} relative flex items-center gap-0.5`}>
                    {quality.label}
                    <Icon name="chevron" className="size-3" />
                    <select
                      aria-label="Quality"
                      value={selected}
                      disabled={!!job}
                      onChange={(e) => setSelected(Number(e.target.value))}
                      className="absolute inset-0 cursor-pointer opacity-0"
                    >
                      {card.qualities.map((q, i) => (
                        <option key={q.url} value={i}>
                          {q.label}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  quality.label && <span className={chip}>{quality.label}</span>
                )}
              </div>
            )}

            {card.kind !== 'stream' && (
              <div className="relative ml-auto flex shrink-0">
                <button
                  onClick={primary}
                  disabled={!!job}
                  aria-label={canDownload ? 'Download' : 'Copy URL'}
                  title={again ? 'Download again' : canDownload ? 'Download' : 'Copy URL'}
                  className={`flex items-center gap-1.5 rounded-l-full ${solid} py-1 pr-2 pl-2 text-sm whitespace-nowrap font-medium disabled:opacity-70`}
                >
                  <Icon name={canDownload ? 'downloadCircle' : 'copy'} className="size-4" />
                  {canDownload ? buttonLabel : copied ? 'Copied' : 'Copy URL'}
                </button>
                {canDownload && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      setMenuOpen((o) => !o)
                    }}
                    aria-label="More options"
                    title="More options"
                    aria-expanded={menuOpen}
                    className={`rounded-r-full border-l border-white/25 px-1.5 ${solid}`}
                  >
                    <Icon name="chevron" className="size-3.5" />
                  </button>
                )}
                {menuOpen && (
                  <div className="absolute top-full right-0 z-10 mt-1 rounded-lg border border-white/15 bg-[#333] p-1 shadow-lg">
                    <button
                      onClick={copyUrl}
                      className="flex w-max items-center gap-2 rounded px-3 py-1.5 text-sm hover:bg-white/10"
                    >
                      <Icon name="copy" className="size-4" />
                      {copied ? 'Copied' : 'Copy URL'}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {card.kind === 'stream' && (
        <p className="mt-2 text-xs text-amber-400">
          {card.note ?? "Streaming player – look for HLS entry (this one can't be downloaded)"}
        </p>
      )}
      {error && !job && <p className="mt-2 text-xs break-words text-red-400">{error}</p>}
      {job && (
        <div className="mt-2">
          <div
            role="progressbar"
            aria-valuenow={pct}
            aria-valuemin={0}
            aria-valuemax={100}
            className="h-1.5 overflow-hidden rounded-full bg-white/10"
          >
            <div
              className={`h-full bg-[#3b82c4] transition-all ${job.total || job.status === 'queued' ? '' : 'animate-pulse'}`}
              style={{ width: job.total ? `${pct}%` : job.status === 'queued' ? '0%' : '100%' }}
            />
          </div>
          <div className="mt-1 text-xs text-neutral-400">
            {job.status === 'queued'
              ? 'Queued'
              : job.total
                ? card.kind === 'yt'
                  ? `${pct}%`
                  : `${job.done} / ${job.total} segments`
                : 'Downloading…'}
          </div>
        </div>
      )}
    </li>
  )
}
