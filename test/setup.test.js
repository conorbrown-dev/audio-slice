import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'fs/promises'
import http from 'http'
import os from 'os'
import path from 'path'
import { downloadFile, engineParts, installParts, missingParts } from '../main-src/setup/engine.js'
import { extractZip } from '../main-src/setup/extract.js'

const FIXTURES = path.join(import.meta.dirname, 'fixtures')

async function tempDirs() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'audio-slice-setup-'))
  return {
    root,
    thirdPartyDir: path.join(root, 'ThirdPartyApps'),
    modelsDir: path.join(root, 'Models'),
  }
}

async function touch(file, mtime = new Date()) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, '')
  await fs.utimes(file, mtime, mtime)
}

// A tiny file server that honours Range requests, like GitHub's release downloads do.
function serve(files) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const body = files[req.url]
      if (!body) {
        res.writeHead(404).end()
        return
      }
      const range = /bytes=(\d+)-/.exec(req.headers.range || '')
      if (range) {
        const start = Number(range[1])
        res.writeHead(206, { 'content-length': body.length - start })
        res.end(body.subarray(start))
      } else {
        res.writeHead(200, { 'content-length': body.length })
        res.end(body)
      }
    })
    server.listen(0, '127.0.0.1', () =>
      resolve({ server, base: `http://127.0.0.1:${server.address().port}` })
    )
  })
}

test('setup: Windows needs Demucs, ffmpeg, yt-dlp, deno and the models', () => {
  const parts = engineParts('win32')
  const labels = new Set(parts.map((p) => p.label))
  assert.deepEqual([...labels].sort(), [
    'Demucs (the stem splitter)',
    'Demucs models',
    'deno',
    'ffmpeg',
    'yt-dlp (YouTube downloader)',
  ])
  assert.equal(parts.filter((p) => p.models).length, 9)
  assert.ok(parts.some((p) => p.url.endsWith('demucs-cxfreeze-win-cuda.7z')))
})

test('setup: nothing to do once installed, except an old yt-dlp', async () => {
  const dirs = await tempDirs()
  assert.equal(
    (await missingParts(dirs, { platform: 'win32' })).length,
    engineParts('win32').length
  )
  for (const part of engineParts('win32')) {
    await touch(path.join(part.models ? dirs.modelsDir : dirs.thirdPartyDir, part.installed[0]))
  }
  assert.equal((await missingParts(dirs, { platform: 'win32', refreshYtDlp: true })).length, 0)
  const old = new Date(Date.now() - 30 * 24 * 3600 * 1000)
  await touch(path.join(dirs.thirdPartyDir, 'yt-dlp', 'yt-dlp.exe'), old)
  assert.equal((await missingParts(dirs, { platform: 'win32' })).length, 0)
  const stale = await missingParts(dirs, { platform: 'win32', refreshYtDlp: true })
  assert.deepEqual(
    stale.map((p) => p.label),
    ['yt-dlp (YouTube downloader)']
  )
})

test('setup: a cut-off download resumes where it stopped', async () => {
  const body = Buffer.alloc(100000)
  for (let i = 0; i < body.length; i++) body[i] = i % 251
  const { server, base } = await serve({ '/big.bin': body })
  try {
    const { root } = await tempDirs()
    const target = path.join(root, 'big.bin')
    await fs.writeFile(`${target}.part`, body.subarray(0, 40000))
    let firstSeen = null
    await downloadFile(`${base}/big.bin`, target, {
      onBytes: (done, total) => {
        firstSeen ??= done
        assert.equal(total, body.length)
      },
    })
    assert.equal(firstSeen, 40000)
    assert.ok((await fs.readFile(target)).equals(body))
    await assert.rejects(fs.access(`${target}.part`))
  } finally {
    server.close()
  }
})

test('setup: unpacks ffmpeg and moves its versioned folder up', async () => {
  const zip = await fs.readFile(path.join(FIXTURES, 'fake-ffmpeg.zip'))
  const { server, base } = await serve({ '/ffmpeg.zip': zip })
  try {
    const dirs = await tempDirs()
    const part = {
      ...engineParts('win32').find((p) => p.label === 'ffmpeg'),
      url: `${base}/ffmpeg.zip`,
    }
    const phases = []
    await installParts([part], dirs, { extractZip, onProgress: (p) => phases.push(p.phase) })
    assert.equal(
      await fs.readFile(path.join(dirs.thirdPartyDir, 'ffmpeg', 'bin', 'ffmpeg.exe'), 'utf8'),
      'fake\n'
    )
    const left = await fs.readdir(path.join(dirs.thirdPartyDir, 'ffmpeg'))
    assert.deepEqual(left.sort(), ['README.txt', 'bin'])
    assert.ok(phases.includes('download') && phases.includes('unpack'))
    assert.equal(
      (await missingParts(dirs, { platform: 'win32' })).some((p) => p.label === 'ffmpeg'),
      false
    )
  } finally {
    server.close()
  }
})
