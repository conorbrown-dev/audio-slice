// Downloads and unpacks the "engine" Audio Slice needs next to the app: Demucs and its models,
// ffmpeg, yt-dlp and deno. Used in two places:
// - download-third-party-apps.js, when running from source, into win-extra-files and
//   anyos-extra-files in the repo;
// - the packaged app on first launch, into a folder under the user's local app data, because
//   Demucs alone is about 2 GB packed, too big to ship inside one exe.
//
// Every step can be run again: anything already in place is skipped, and a download that was
// cut off picks up where it stopped.
import fs from 'fs'
import fsPromises from 'fs/promises'
import path from 'path'
import { Readable, Transform } from 'stream'
import { pipeline } from 'stream/promises'

const DEMUCS_RELEASE =
  'https://github.com/stemrollerapp/demucs/releases/download/release-a9a93426fb354000210451eecf667d8b8e1cf335'
const MODEL_BASE = 'https://dl.fbaipublicfiles.com/demucs/hybrid_transformer'
const YAML_BASE = 'https://raw.githubusercontent.com/facebookresearch/demucs/main/demucs/remote'

// yt-dlp has to keep up with YouTube, so the app fetches a fresh copy when it's this old.
export const YT_DLP_MAX_AGE_DAYS = 14

const MODEL_FILES = [
  'f7e0c4bc-ba3fe64a.th',
  'd12395a8-e57c48e6.th',
  '92cfc3b6-ef3bcb9c.th',
  '04573f0d-f3cf25b2.th',
  '955717e8-8726e21a.th',
  '5c90dfd2-34c22ccb.th',
]
const MODEL_YAMLS = ['htdemucs_ft.yaml', 'htdemucs.yaml', 'htdemucs_6s.yaml']

// One entry per thing to install. `file` is where the download goes, relative to the
// third-party folder (or the models folder when `models` is true). `installed` lists files or
// folders whose presence means the step is already done.
export function engineParts(platform = process.platform) {
  const exe = platform === 'win32' ? '.exe' : ''
  const parts = []
  for (const name of MODEL_FILES) {
    parts.push({
      label: 'Demucs models',
      url: `${MODEL_BASE}/${name}`,
      file: name,
      models: true,
      installed: [name],
    })
  }
  for (const name of MODEL_YAMLS) {
    parts.push({
      label: 'Demucs models',
      url: `${YAML_BASE}/${name}`,
      file: name,
      models: true,
      installed: [name],
    })
  }
  if (platform === 'win32') {
    parts.push(
      {
        label: 'Demucs (the stem splitter)',
        url: `${DEMUCS_RELEASE}/demucs-cxfreeze-win-cuda.7z`,
        file: path.join('demucs-cxfreeze', 'demucs-cxfreeze-win-cuda.7z'),
        installed: [path.join('demucs-cxfreeze', `demucs-cxfreeze${exe}`)],
        moveUp: [path.join('demucs-cxfreeze', 'demucs-cxfreeze-win-cuda')],
      },
      {
        label: 'ffmpeg',
        url: 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
        file: path.join('ffmpeg', 'ffmpeg-release-essentials.zip'),
        installed: [path.join('ffmpeg', 'bin', `ffmpeg${exe}`)],
        // The folder inside the zip is named after the ffmpeg version, so match it.
        moveUpPattern: { dir: 'ffmpeg', pattern: /^ffmpeg-.*-essentials_build$/ },
      },
      {
        label: 'yt-dlp (YouTube downloader)',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_win.zip',
        file: path.join('yt-dlp', 'yt-dlp_win.zip'),
        installed: [path.join('yt-dlp', `yt-dlp${exe}`)],
        refreshable: true,
      },
      {
        label: 'deno',
        url: 'https://github.com/denoland/deno/releases/download/v2.6.10/deno-x86_64-pc-windows-msvc.zip',
        file: path.join('deno', 'deno-win.zip'),
        installed: [path.join('deno', `deno${exe}`)],
      }
    )
  } else if (platform === 'darwin') {
    parts.push(
      {
        label: 'Demucs (the stem splitter)',
        url: `${DEMUCS_RELEASE}/demucs-cxfreeze-mac.zip`,
        file: path.join('demucs-cxfreeze', 'demucs-cxfreeze-mac.zip'),
        installed: [path.join('demucs-cxfreeze', 'demucs-cxfreeze')],
        moveUp: [path.join('demucs-cxfreeze', 'demucs-cxfreeze-mac')],
      },
      {
        label: 'ffmpeg',
        url: 'https://evermeet.cx/ffmpeg/getrelease/zip',
        file: path.join('ffmpeg', 'ffmpeg-release.zip'),
        installed: [path.join('ffmpeg', 'bin', 'ffmpeg')],
        rename: [[path.join('ffmpeg', 'ffmpeg'), path.join('ffmpeg', 'bin', 'ffmpeg')]],
      },
      {
        label: 'ffmpeg',
        url: 'https://evermeet.cx/ffmpeg/getrelease/ffprobe/zip',
        file: path.join('ffmpeg', 'ffprobe-release.zip'),
        installed: [path.join('ffmpeg', 'bin', 'ffprobe')],
        rename: [[path.join('ffmpeg', 'ffprobe'), path.join('ffmpeg', 'bin', 'ffprobe')]],
      },
      {
        label: 'yt-dlp (YouTube downloader)',
        url: 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos.zip',
        file: path.join('yt-dlp', 'yt-dlp_macos.zip'),
        installed: [path.join('yt-dlp', 'yt-dlp')],
        rename: [[path.join('yt-dlp', 'yt-dlp_macos'), path.join('yt-dlp', 'yt-dlp')]],
        refreshable: true,
      },
      {
        label: 'deno',
        url: 'https://github.com/denoland/deno/releases/download/v2.6.10/deno-x86_64-apple-darwin.zip',
        file: path.join('deno', 'deno-mac.zip'),
        installed: [path.join('deno', 'deno')],
      }
    )
  }
  return parts
}

async function exists(p) {
  try {
    await fsPromises.access(p)
    return true
  } catch {
    return false
  }
}

function partDir(part, dirs) {
  return part.models ? dirs.modelsDir : dirs.thirdPartyDir
}

// True when this part is in place.
async function isInstalled(
  part,
  dirs,
  { refreshYtDlp = false, maxAgeDays = YT_DLP_MAX_AGE_DAYS, now = Date.now() } = {}
) {
  const base = partDir(part, dirs)
  for (const marker of part.installed) {
    const full = path.join(base, marker)
    if (await exists(full)) {
      if (refreshYtDlp && part.refreshable) {
        const { mtimeMs } = await fsPromises.stat(full)
        if (now - mtimeMs >= maxAgeDays * 24 * 3600 * 1000) {
          return false
        }
      }
      return true
    }
  }
  return false
}

// The parts still to install, in order.
// With refreshYtDlp, a yt-dlp older than maxAgeDays counts as missing (0 means always).
export async function missingParts(
  dirs,
  { platform = process.platform, refreshYtDlp = false, maxAgeDays = YT_DLP_MAX_AGE_DAYS, now } = {}
) {
  const out = []
  for (const part of engineParts(platform)) {
    if (!(await isInstalled(part, dirs, { refreshYtDlp, maxAgeDays, now }))) {
      out.push(part)
    }
  }
  return out
}

// Downloads url to filePath, resuming from filePath.part if an earlier try was cut off.
// onBytes(done, total) is called as data arrives; total is null when the server doesn't say.
export async function downloadFile(url, filePath, { onBytes = () => {}, fetchImpl = fetch } = {}) {
  await fsPromises.mkdir(path.dirname(filePath), { recursive: true })
  const partial = `${filePath}.part`
  let start = 0
  try {
    start = (await fsPromises.stat(partial)).size
  } catch {
    start = 0
  }
  const headers = start > 0 ? { Range: `bytes=${start}-` } : {}
  const response = await fetchImpl(url, { headers, redirect: 'follow' })
  if (response.status === 416) {
    // The partial file is already complete.
    await fsPromises.rename(partial, filePath)
    return
  }
  if (!response.ok) {
    throw new Error(`Download of ${url} failed: ${response.status} ${response.statusText}`)
  }
  const resumed = start > 0 && response.status === 206
  if (!resumed) {
    start = 0
  }
  const length = Number(response.headers.get('content-length'))
  const total = Number.isFinite(length) && length > 0 ? start + length : null
  let done = start
  onBytes(done, total)
  const counter = new Transform({
    transform(chunk, encoding, callback) {
      done += chunk.length
      onBytes(done, total)
      callback(null, chunk)
    },
  })
  await pipeline(
    Readable.fromWeb(response.body),
    counter,
    fs.createWriteStream(partial, { flags: resumed ? 'a' : 'w' })
  )
  if (total !== null && done !== total) {
    throw new Error(`Download of ${url} stopped early (${done} of ${total} bytes)`)
  }
  await fsPromises.rename(partial, filePath)
}

async function moveChildrenUp(dir) {
  if (!(await exists(dir))) {
    return
  }
  const parent = path.dirname(dir)
  for (const name of await fsPromises.readdir(dir)) {
    const dest = path.join(parent, name)
    await fsPromises.rm(dest, { force: true, recursive: true })
    await fsPromises.rename(path.join(dir, name), dest)
  }
  await fsPromises.rm(dir, { force: true, recursive: true })
}

// Unpacks a downloaded archive in place and tidies the folders it made.
async function finishPart(part, dirs, { extractZip, extract7z }) {
  const base = partDir(part, dirs)
  const archive = path.join(base, part.file)
  const ext = path.extname(archive)
  if (ext === '.zip' || ext === '.7z') {
    const outDir = path.dirname(archive)
    if (ext === '.zip') {
      await extractZip(archive, outDir)
    } else {
      await extract7z(archive, outDir)
    }
    await fsPromises.rm(archive, { force: true })
  }
  for (const dir of part.moveUp || []) {
    await moveChildrenUp(path.join(base, dir))
  }
  if (part.moveUpPattern) {
    const parent = path.join(base, part.moveUpPattern.dir)
    const entries = await fsPromises.readdir(parent, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory() && part.moveUpPattern.pattern.test(entry.name)) {
        await moveChildrenUp(path.join(parent, entry.name))
      }
    }
  }
  for (const [from, to] of part.rename || []) {
    if (await exists(path.join(base, from))) {
      await fsPromises.mkdir(path.dirname(path.join(base, to)), { recursive: true })
      await fsPromises.rm(path.join(base, to), { force: true, recursive: true })
      await fsPromises.rename(path.join(base, from), path.join(base, to))
    }
  }
  // Give refreshed tools a fresh date, so the age check measures from this install.
  for (const marker of part.installed) {
    const full = path.join(base, marker)
    if (await exists(full)) {
      const now = new Date()
      await fsPromises.utimes(full, now, now)
    }
  }
}

// Installs the given parts. onProgress({ index, count, label, done, total, phase }) reports
// each step; phase is 'download' or 'unpack'.
export async function installParts(
  parts,
  dirs,
  { onProgress = () => {}, extractZip, extract7z, fetchImpl } = {}
) {
  const count = parts.length
  for (let index = 0; index < count; index++) {
    const part = parts[index]
    const base = partDir(part, dirs)
    const target = path.join(base, part.file)
    const report = (extra) => onProgress({ index, count, label: part.label, ...extra })
    if (part.refreshable) {
      // An outdated copy: clear the folder so the new one unpacks cleanly.
      await fsPromises.rm(path.dirname(target), { force: true, recursive: true })
    }
    if (!(await exists(target))) {
      await downloadFile(part.url, target, {
        fetchImpl,
        onBytes: (done, total) => report({ phase: 'download', done, total }),
      })
    }
    report({ phase: 'unpack', done: 0, total: null })
    await finishPart(part, dirs, { extractZip, extract7z })
  }
}
