import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mediaKey } from './shared.ts'
import { isMaster, parseMaster, parseMedia } from './hls.ts'

test('master playlist expands variants and resolves relative urls', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.4d401e,mp4a.40.2"',
    'low/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720',
    '/abs/hd.m3u8',
  ].join('\n')
  assert.ok(isMaster(text))
  assert.deepEqual(parseMaster(text, 'https://cdn.test/v/master.m3u8'), [
    {
      url: 'https://cdn.test/v/low/index.m3u8',
      bandwidth: 800000,
      width: 640,
      height: 360,
      separateAudio: false,
    },
    {
      url: 'https://cdn.test/abs/hd.m3u8',
      bandwidth: 2400000,
      width: 1280,
      height: 720,
      separateAudio: false,
    },
  ])
})

test('media playlist parses AES-128 key, map and sequence-based segments', () => {
  const text = [
    '#EXTM3U',
    '#EXT-X-MEDIA-SEQUENCE:7',
    '#EXT-X-MAP:URI="init.mp4"',
    '#EXT-X-KEY:METHOD=AES-128,URI="k.bin",IV=0x000102030405060708090a0b0c0d0e0f',
    '#EXTINF:4,',
    'a.m4s',
    '#EXT-X-KEY:METHOD=NONE',
    '#EXTINF:4,',
    'b.m4s',
    '#EXT-X-ENDLIST',
  ].join('\n')
  const pl = parseMedia(text, 'https://cdn.test/v/media.m3u8')
  assert.equal(pl.initUrl, 'https://cdn.test/v/init.mp4')
  assert.equal(pl.segments.length, 2)
  assert.equal(pl.segments[0].sequence, 7)
  assert.equal(pl.segments[0].key?.uri, 'https://cdn.test/v/k.bin')
  assert.equal(pl.segments[0].key?.iv?.[15], 15)
  assert.equal(pl.segments[1].key, undefined)
  assert.equal(pl.segments[1].sequence, 8)
  assert.equal(pl.live, false)
})

test('separate audio group is flagged', () => {
  const master = [
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",URI="audio.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="aud"',
    'v.m3u8',
  ].join('\n')
  assert.equal(parseMaster(master, 'https://cdn.test/m.m3u8')[0].separateAudio, true)
})

test('byte ranges carry over from the previous range of the same file', () => {
  const text = [
    '#EXT-X-MAP:URI="v.mp4",BYTERANGE="50@0"',
    '#EXT-X-BYTERANGE:100@50',
    'v.mp4',
    '#EXT-X-BYTERANGE:200',
    'v.mp4',
    '#EXT-X-BYTERANGE:10',
    'other.mp4',
  ].join('\n')
  const pl = parseMedia(text, 'https://cdn.test/m.m3u8')
  assert.deepEqual(pl.initRange, [0, 49])
  assert.deepEqual(
    pl.segments.map((x) => x.range),
    [
      [50, 149],
      [150, 349],
      [0, 9],
    ],
  )
})

test('mediaKey strips query/hash and extracts YouTube ids', () => {
  assert.equal(mediaKey('https://cdn.test/v/a.m3u8?token=1#x'), 'url:https://cdn.test/v/a.m3u8')
  for (const u of [
    'https://www.youtube.com/watch?v=abc123&t=5',
    'https://youtu.be/abc123?si=x',
    'https://www.youtube.com/shorts/abc123',
  ]) {
    assert.equal(mediaKey(u), 'yt:abc123')
  }
})
