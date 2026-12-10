import os from 'os'
import fs from 'fs/promises'
import fsSync from 'fs'
import path from 'path'
import childProcess from 'child_process'
import treeKill from 'tree-kill'
import sanitizeFilename from 'sanitize-filename'
import { app, BrowserWindow, powerSaveBlocker } from 'electron'
import { analyzeSongFolder } from './audio/analyze.js'
import { allSilent, isSilent, measurePeakDb } from './audio/levels.js'

let statusUpdateCallback = null,
  donateUpdateCallback = null
let ytCacheDir = null
let curItems = [],
  curChildProcess = null
let curProgressFtStemIdx = null

// Where Demucs, ffmpeg, yt-dlp and the models live:
// - from source: the folders download-third-party-apps fills in the repo;
// - a packaged app that ships them next to the exe (npm run build:win): that folder;
// - otherwise (the single-file release exe): a folder under local app data, filled in by the
//   first-launch setup, because Demucs is too big to put inside the exe.
function bundledDir(name) {
  return path.resolve(path.join(process.resourcesPath, '..', name))
}

function engineDir() {
  const base =
    process.platform === 'win32' && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Audio Slice')
      : app.getPath('userData')
  return path.join(base, 'Engine')
}

function hasBundledEngine() {
  const exe = process.platform === 'win32' ? '.exe' : ''
  return fsSync.existsSync(path.join(bundledDir('ThirdPartyApps'), 'demucs-cxfreeze', `demucs-cxfreeze${exe}`))
}

function getPathToThirdPartyApps() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return null
  }
  if (process.env.NODE_ENV === 'dev') {
    const platformDir = process.platform === 'win32' ? 'win-extra-files' : 'mac-extra-files'
    return path.resolve(path.join(import.meta.dirname, '..', platformDir, 'ThirdPartyApps'))
  }
  return hasBundledEngine() ? bundledDir('ThirdPartyApps') : path.join(engineDir(), 'ThirdPartyApps')
}

function getPathToModels() {
  if (process.platform !== 'win32' && process.platform !== 'darwin') {
    return null
  }
  if (process.env.NODE_ENV === 'dev') {
    return path.resolve(path.join(import.meta.dirname, '..', 'anyos-extra-files', 'Models'))
  }
  return hasBundledEngine() ? bundledDir('Models') : path.join(engineDir(), 'Models')
}

const PATH_TO_THIRD_PARTY_APPS = getPathToThirdPartyApps()
const PATH_TO_MODELS = getPathToModels()

// The folders the first-launch setup installs into, or null when this build doesn't need it.
export function getEngineDirs() {
  if (!PATH_TO_THIRD_PARTY_APPS || !PATH_TO_MODELS) {
    return null
  }
  return { thirdPartyDir: PATH_TO_THIRD_PARTY_APPS, modelsDir: PATH_TO_MODELS }
}
const PATH_TO_DEMUCS = PATH_TO_THIRD_PARTY_APPS
  ? path.join(PATH_TO_THIRD_PARTY_APPS, 'demucs-cxfreeze')
  : null
const PATH_TO_FFMPEG = PATH_TO_THIRD_PARTY_APPS
  ? path.join(PATH_TO_THIRD_PARTY_APPS, 'ffmpeg', 'bin')
  : null
const PATH_TO_YT_DLP = PATH_TO_THIRD_PARTY_APPS
  ? path.join(PATH_TO_THIRD_PARTY_APPS, 'yt-dlp')
  : null
const PATH_TO_DENO = PATH_TO_THIRD_PARTY_APPS
  ? path.join(PATH_TO_THIRD_PARTY_APPS, 'deno')
  : null
const DEMUCS_EXE_NAME = PATH_TO_THIRD_PARTY_APPS ? 'demucs-cxfreeze' : 'demucs'
const FFMPEG_EXE_NAME = 'ffmpeg'
const YT_DLP_EXE_NAME = 'yt-dlp'
const CHILD_PROCESS_ENV = {
  ...process.env,
  LANG: null, // Will be set when ready to split, since we can only check system locale after `app` is ready
}
if (PATH_TO_THIRD_PARTY_APPS) {
  // Override the system's PATH with the path to our own bundled third-party apps
  CHILD_PROCESS_ENV.PATH =
    PATH_TO_DEMUCS +
    (process.platform === 'win32' ? ';' : ':') +
    PATH_TO_FFMPEG +
    (process.platform === 'win32' ? ';' : ':') +
    PATH_TO_YT_DLP +
    (process.platform === 'win32' ? ';' : ':') +
    PATH_TO_DENO
}
const TMP_PREFIX = 'AudioSlice-'

function getJobCount() {
  const MAX_NUM_JOBS = 4
  const numMemories = Math.floor(os.freemem() / 2000000000) // Need approximately 2GB per track
  const numCpus = os.cpus().length
  return Math.max(1, Math.min(Math.min(numCpus, numMemories), MAX_NUM_JOBS))
}

function killCurChildProcess() {
  if (curChildProcess) {
    try {
      console.trace(`treeKill process ${curChildProcess.pid}`)
      treeKill(curChildProcess.pid)
    } catch (err) {
      console.trace(`treeKill failed: ${err}`)
    }
    curChildProcess = null
  }
}

function updateProgressRaw(videoId, progress) {
  let mainWindow = BrowserWindow.getAllWindows()[0]
  if (!mainWindow) {
    return
  }
  mainWindow.webContents.send('videoStatusUpdate', {
    videoId,
    status: {
      step: 'processing',
      progress,
    },
  })
}

function updateDemucsProgress(videoId, data) {
  // Check if the output contains the progress update
  const progressMatch = data.toString().match(/\r\s+\d+%\|/)
  if (progressMatch) {
    let progress = parseInt(progressMatch)
    if (isNaN(progress)) {
      return
    }
    if (curProgressFtStemIdx !== null && progress === 0) {
      ++curProgressFtStemIdx
    }
    progress /= 100
    updateProgressRaw(
      videoId,
      (curProgressFtStemIdx === null ? progress : (curProgressFtStemIdx - 1) / 4 + progress / 4) *
        0.95
    )
  }
}

// The environment for child processes, with the bundled ffmpeg and Demucs on the PATH.
export function getChildProcessEnv() {
  CHILD_PROCESS_ENV.LANG = `${(app.getSystemLocale() || 'en-US').replace('-', '_')}.UTF-8`
  return CHILD_PROCESS_ENV
}

export const FFMPEG_COMMAND = FFMPEG_EXE_NAME

function spawnAndWait(videoId, cwd, command, args, isDemucs) {
  return new Promise((resolve, reject) => {
    killCurChildProcess()

    CHILD_PROCESS_ENV.LANG = `${(app.getSystemLocale() || 'en-US').replace('-', '_')}.UTF-8` // Set here instead of when CHILD_PROCESS_ENV defined, because app must be ready before we can read the system locale
    curChildProcess = childProcess.spawn(command, args, {
      cwd,
      env: CHILD_PROCESS_ENV,
    })

    curChildProcess.stdout.on('data', (data) => {
      console.log(`child stdout:\n${data}`)
    })

    curChildProcess.stderr.on('data', (data) => {
      console.log(`child stderr:\n${data}`)
      if (isDemucs) {
        // For some reason the progress displays in stderr instead of stdout
        updateDemucsProgress(videoId, data)
      }
    })

    curChildProcess.on('error', (error) => {
      reject(error)
      killCurChildProcess()
    })

    curChildProcess.on('exit', (code, signal) => {
      if (signal !== null) {
        reject(new Error(`Child process exited due to signal: ${signal}`))
      } else {
        resolve(code)
      }
      curChildProcess = null
    })
  })
}

async function createYtCacheDir() {
  if (ytCacheDir) {
    return
  }

  ytCacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'AudioSlice-cache-'))
}

export async function deleteYtCacheDir() {
  if (!ytCacheDir) {
    return
  }

  try {
    await fs.rm(ytCacheDir, {
      recursive: true,
      maxRetries: 5,
      retryDelay: 1000,
    })
    console.log(`Deleted cache folder "${ytCacheDir}"`)
  } catch (error) {
    console.trace(error)
  }
}

async function downloadYoutube(videoId, downloadPath) {
  await createYtCacheDir()
  const videoUrl = `https://www.youtube.com/watch?v=${videoId}`
  const ytDlpExeArgs = [
    '-f',
    'bestaudio',
    '--cache-dir',
    ytCacheDir,
    '-o',
    path.basename(downloadPath),
    '--newline',
    '--progress',
    videoUrl,
  ]
  const code = await spawnAndWait(
    videoId,
    path.dirname(downloadPath),
    YT_DLP_EXE_NAME,
    ytDlpExeArgs,
    false
  )
  // Stop here when YouTube refuses the download, rather than handing Demucs a file that isn't there
  if (code !== 0 || !(await pathExists(downloadPath))) {
    throw new Error(
      `yt-dlp could not download this video (exit code ${code}). Run "npm run download-third-party-apps" to update yt-dlp, or drop the audio file on the window instead.`
    )
  }
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath)
    return true
  } catch (err) {
    return false
  }
}

async function findDemucsOutputDir(basePath) {
  const entries = await fs.readdir(basePath, {
    withFileTypes: true,
  })
  for (const entry of entries) {
    if (entry.isDirectory()) {
      return path.join(basePath, entry.name)
    }
  }
  throw new Error('Unable to find Demucs output directory')
}

async function listDemucsOutputFiles(basePath) {
  const files = []
  const entries = await fs.readdir(basePath, {
    withFileTypes: true,
  })
  for (const entry of entries) {
    if (entry.isFile()) {
      files.push(path.join(basePath, entry.name))
    }
  }
  return files
}

async function ensureFileExists(path) {
  try {
    await fs.access(path)
    return true
  } catch (error) {
    return false
  }
}

async function convertDemucsFiles({ videoId, tmpDir, filesList, filetype, compressionArgs }) {
  console.log(`Converting files to format "${filetype}"`)

  const convertedDir = path.join(tmpDir, 'converted')
  await fs.mkdir(convertedDir, { recursive: true })
  const result = []
  for (const oldFilename of filesList) {
    const parsedOldFilename = path.parse(oldFilename)
    const newFilename = path.join(convertedDir, `${parsedOldFilename.name}.${filetype}`)

    await spawnAndWait(
      videoId,
      tmpDir,
      FFMPEG_EXE_NAME,
      ['-y', '-i', oldFilename, ...compressionArgs, newFilename],
      false
    )

    const success = await ensureFileExists(newFilename)
    if (!success) {
      throw new Error(`Unable to access converted file "${newFilename}" - ffmpeg probably failed`)
    }

    result.push(newFilename)
  }

  return result
}

function getFfmpegCompressionArguments(filetype) {
  if (filetype === 'mp3') {
    return ['-q:a', '0']
  } else if (filetype === 'flac') {
    return ['-compression_level', '5']
  } else if (filetype === 'wav') {
    // Plain 16-bit PCM, which every player opens. Demucs' own WAVs use a header that Windows Media
    // Player and some other apps can't play, even though REAPER can.
    return ['-c:a', 'pcm_s16le']
  }
  throw new Error(`Unrecognized filetype: ${filetype}`)
}

// Set when the GPU gave silent stems once, so later songs go straight to the CPU.
let cudaGaveSilence = false

async function runDemucs(video, tmpDir, mediaPath, demucsModelName, jobCount, forceCpu) {
  console.log(
    `Splitting video "${video.videoId}"; ${jobCount} jobs using model "${demucsModelName}"...`
  )
  const demucsExeArgs = [mediaPath, '-n', demucsModelName, '-j', jobCount]
  if (forceCpu) {
    console.log('Running with "-d cpu" to force CPU instead of CUDA')
    demucsExeArgs.push('-d', 'cpu')
  } else if (process.platform === 'darwin') {
    // Maybe need to apply https://github.com/facebookresearch/demucs/pull/575/files instead, in case MPS is not available on Intel Macs ??
    console.log('Running with "-d mps" to force MPS instead of CPU/CUDA')
    demucsExeArgs.push('-d', 'mps')
  }

  if (PATH_TO_MODELS) {
    demucsExeArgs.push('--repo', PATH_TO_MODELS)
  }
  if (demucsModelName.indexOf('_ft') >= 0) {
    curProgressFtStemIdx = 0
  } else {
    curProgressFtStemIdx = null
  }
  const demucsCode = await spawnAndWait(video.videoId, tmpDir, DEMUCS_EXE_NAME, demucsExeArgs, true)
  curProgressFtStemIdx = null
  if (demucsCode !== 0) {
    throw new Error(`Demucs failed with exit code ${demucsCode}`)
  }
}

async function _processVideo(video, tmpDir) {
  const demucsModelName = getModelName()
  const demucsStemsFiletype = getOutputFormat()
  const compressionArgs = getFfmpegCompressionArguments(demucsStemsFiletype)
  const needsPrefix = getPrefixStemFilenameWithSongName()
  const needsOriginal = getPreserveOriginalAudio()

  const beginTime = Date.now()
  console.log(`BEGIN downloading/processing video "${video.videoId}" - "${video.title}"`)
  setVideoStatusAndPath(video.videoId, { step: 'downloading' }, null)

  let mediaPath = null

  if (video.mediaSource === 'youtube') {
    const ytFilename = 'yt-audio'
    const ytPath = path.join(tmpDir, ytFilename)
    console.log(`Downloading YouTube video "${video.videoId}"; storing in "${ytPath}"`)
    await downloadYoutube(video.videoId, ytPath)
    mediaPath = ytPath
  } else if (video.mediaSource === 'local') {
    mediaPath = video.localInputPath
  } else {
    throw new Error(`Invalid mediaSource: ${video.mediaSource}`)
  }

  const outputFolderName =
    video.mediaSource === 'youtube'
      ? sanitizeFilename(`${video.title}-${video.videoId}`)
      : sanitizeFilename(video.title)
  const outputFilenamesPrefix = needsPrefix ? `${outputFolderName} - ` : ''

  setVideoStatusAndPath(
    video.videoId,
    {
      step: 'processing',
      progress: 0,
    },
    null
  )
  const levelOptions = { ffmpeg: FFMPEG_EXE_NAME, env: getChildProcessEnv() }

  // Decode the source to a plain 44.1 kHz stereo WAV with our own ffmpeg, so Demucs always reads
  // the same simple format whatever the download or file was.
  const sourcePath = mediaPath
  const decodedPath = path.join(tmpDir, 'input.wav')
  await spawnAndWait(
    video.videoId,
    tmpDir,
    FFMPEG_EXE_NAME,
    ['-y', '-i', sourcePath, '-vn', '-ac', '2', '-ar', '44100', '-c:a', 'pcm_s16le', decodedPath],
    false
  )
  if (!(await ensureFileExists(decodedPath))) {
    throw new Error('ffmpeg could not read the source audio')
  }
  const sourcePeak = await measurePeakDb(decodedPath, levelOptions)
  console.log(`Source audio peak: ${sourcePeak} dB`)
  mediaPath = decodedPath

  if (await isSilent(mediaPath, levelOptions)) {
    throw new Error(
      'The source audio is silent, so there is nothing to split. If it came from YouTube, try again or drop the audio file on the window instead.'
    )
  }

  const jobCount = getJobCount()
  const separatedPath = path.join(tmpDir, 'separated')
  let forceCpu = getPyTorchBackend() === 'cpu' || cudaGaveSilence
  await runDemucs(video, tmpDir, mediaPath, demucsModelName, jobCount, forceCpu)
  if (!forceCpu && process.platform === 'win32') {
    const firstTry = await listDemucsOutputFiles(
      await findDemucsOutputDir(path.join(separatedPath, demucsModelName))
    )
    if (await allSilent(firstTry, levelOptions)) {
      // Some GPU and driver combinations make Demucs write silent stems. Split again on the CPU,
      // and stay on the CPU for the rest of this session.
      console.log('Demucs wrote silent stems on the GPU; splitting again on the CPU')
      cudaGaveSilence = true
      forceCpu = true
      await fs.rm(separatedPath, { recursive: true, force: true })
      updateProgressRaw(video.videoId, 0)
      await runDemucs(video, tmpDir, mediaPath, demucsModelName, jobCount, forceCpu)
    }
  }
  updateProgressRaw(video.videoId, 0.95)

  const demucsBasePath = await findDemucsOutputDir(path.join(tmpDir, 'separated', demucsModelName))
  const demucsWavFilesList = await listDemucsOutputFiles(demucsBasePath)
  if (demucsWavFilesList.length === 0) {
    throw new Error('No .wav output stems written - Demucs probably failed')
  }
  for (const stemFile of demucsWavFilesList) {
    console.log(`Stem peak: ${path.basename(stemFile)} ${await measurePeakDb(stemFile, levelOptions)} dB`)
  }
  if (await allSilent(demucsWavFilesList, levelOptions)) {
    throw new Error(
      'Demucs wrote silent stems even though the source has sound. Try another model in Preferences.'
    )
  }
  const demucsConvertedFilesList = await convertDemucsFiles({
    videoId: video.videoId,
    tmpDir,
    filesList: demucsWavFilesList,
    filetype: demucsStemsFiletype,
    compressionArgs,
  })
  updateProgressRaw(video.videoId, 0.97)

  const instrumentalPath = path.join(tmpDir, `instrumental.${demucsStemsFiletype}`)
  console.log(`Mixing down instrumental stems to "${instrumentalPath}"`)
  const ffmpegInstrumentalSourceFiles = []
  for (const filename of demucsWavFilesList) {
    const baseName = path.parse(filename).name
    if (baseName === 'vocals') {
      continue
    }
    ffmpegInstrumentalSourceFiles.push('-i')
    ffmpegInstrumentalSourceFiles.push(filename)
  }
  await spawnAndWait(
    video.videoId,
    tmpDir,
    FFMPEG_EXE_NAME,
    [
      ...ffmpegInstrumentalSourceFiles,
      ...compressionArgs,
      '-filter_complex',
      `amix=inputs=${ffmpegInstrumentalSourceFiles.length / 2}:normalize=0`,
      instrumentalPath,
    ],
    false
  )
  const instrumentalSuccess = await ensureFileExists(instrumentalPath)
  if (!instrumentalSuccess) {
    throw new Error(
      `Unable to access instrumental file "${instrumentalPath}" - ffmpeg probably failed`
    )
  }
  updateProgressRaw(video.videoId, 0.98)

  let originalOutPath = null
  if (needsOriginal) {
    originalOutPath = path.join(tmpDir, `original.${demucsStemsFiletype}`)
    await spawnAndWait(
      video.videoId,
      tmpDir,
      FFMPEG_EXE_NAME,
      ['-i', sourcePath, ...compressionArgs, originalOutPath],
      false
    )
    const originalSuccess = await ensureFileExists(originalOutPath)
    if (!originalSuccess) {
      throw new Error(
        `Unable to access instrumental file "${originalOutPath}" - ffmpeg probably failed`
      )
    }
  }
  updateProgressRaw(video.videoId, 0.99)

  const outputBasePathContainingFolder =
    video.mediaSource === 'local' && getLocalFileOutputToContainingDir()
      ? path.dirname(sourcePath)
      : getOutputPath()
  const outputBasePath = path.join(outputBasePathContainingFolder, outputFolderName)
  await fs.mkdir(outputBasePath, { recursive: true })
  console.log(`Copying all stems to "${outputBasePath}"`)
  for (const filename of demucsConvertedFilesList) {
    const baseName = path.parse(filename).name
    const outputPath = path.join(
      outputBasePath,
      `${outputFilenamesPrefix}${baseName}.${demucsStemsFiletype}`
    )
    await fs.copyFile(filename, outputPath)
  }
  await fs.copyFile(
    instrumentalPath,
    path.join(outputBasePath, `${outputFilenamesPrefix}instrumental.${demucsStemsFiletype}`)
  )
  if (needsOriginal) {
    await fs.copyFile(
      originalOutPath,
      path.join(outputBasePath, `${outputFilenamesPrefix}original.${demucsStemsFiletype}`)
    )
  }

  // Key, tempo and chords. A failure here never fails the split itself.
  try {
    console.log(`Detecting key, tempo and chords in "${outputBasePath}"`)
    await analyzeSongFolder(outputBasePath, {
      ffmpeg: FFMPEG_EXE_NAME,
      env: getChildProcessEnv(),
      fallbackFile: decodedPath,
      title: video.title,
    })
  } catch (err) {
    console.error('Key, tempo and chord detection failed')
    console.trace(err)
  }

  const elapsedSeconds = (Date.now() - beginTime) * 0.001
  console.log(
    `DONE processing video "${video.videoId}" - "${video.title}" (finished in ${Math.round(
      elapsedSeconds
    )} seconds`
  )
  setVideoStatusAndPath(video.videoId, { step: 'done' }, outputBasePath)
}

async function processVideo(video) {
  let powerSaveBlockId = null

  try {
    powerSaveBlockId = powerSaveBlocker.start('prevent-app-suspension')
    console.log('Successfully blocked power-save using policy: "prevent-app-suspension"')
  } catch (err) {
    powerSaveBlockId = null
    console.trace(err)
  }

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX))
  try {
    await _processVideo(video, tmpDir)
  } catch (err) {
    console.trace(err)

    const status = getVideoStatus(video.videoId)
    if (status === null) {
      console.log('Task was canceled by user.')
    } else {
      setVideoStatusAndPath(
        video.videoId,
        { step: 'error', message: err && err.message ? err.message : String(err) },
        null
      )
    }
  } finally {
    curProgressFtStemIdx = null

    try {
      await fs.rm(tmpDir, {
        recursive: true,
        maxRetries: 5,
        retryDelay: 1000,
      })
    } catch (err) {
      console.trace(err)
    }

    // Will filter out the current (completed) video
    setItems(curItems)

    if (powerSaveBlockId !== null) {
      try {
        powerSaveBlocker.stop(powerSaveBlockId)
        console.log('Successfully unblocked power-save')
      } catch (err) {
        console.error('Failed to unblock power-save')
        console.trace(err)
      }
      powerSaveBlockId = null
    }
  }
}

export const setItems = async (items) => {
  items = items.filter((video) => {
    let status = getVideoStatus(video.videoId)
    if (status === null) {
      status = { step: 'queued' }
      setVideoStatusAndPath(video.videoId, status, null)
    }
    return status.step !== 'done' && status.step !== 'error'
  })

  const oldVideoId = curItems.length > 0 ? curItems[0].videoId : null
  const newVideoId = items.length > 0 ? items[0].videoId : null
  const interrupt = oldVideoId !== newVideoId

  curItems = items
  if (interrupt) {
    killCurChildProcess()
    if (curItems.length > 0) {
      // Avoid recursion when processVideo calls this function
      setTimeout(() => processVideo(curItems[0]), 0)
    }
  }
}

let electronStore = null
let videosDb = {}

async function loadVideosDb() {
  const loaded = electronStore.get('videosDb') || {}
  const filtered = {}

  for (const videoId in loaded) {
    let exists = false

    try {
      await fs.access(loaded[videoId].path)
      exists = true
    } catch (error) {
      exists = false
    }

    if (exists) {
      filtered[videoId] = loaded[videoId]
    }
  }

  videosDb = filtered
  electronStore.set('videosDb', videosDb)
}

function saveFinishedToVideosDb() {
  let numFinished = 0
  const filtered = {}
  for (const videoId in videosDb) {
    if (videosDb[videoId].status.step === 'done') {
      filtered[videoId] = videosDb[videoId]
      ++numFinished
    }
  }
  electronStore.set('videosDb', filtered)

  if (numFinished >= 3 && electronStore.get('canShowDonatePopup') !== false) {
    donateUpdateCallback({
      showDonatePopup: true,
    })
  }
}

function setVideoStatusAndPath(videoId, status, path) {
  videosDb[videoId] = {
    status,
    path,
  }
  saveFinishedToVideosDb()

  statusUpdateCallback({
    videoId,
    ...videosDb[videoId],
  })
}

export const setElectronStore = (store) => {
  electronStore = store
  loadVideosDb()
}

export const getOutputPath = () => {
  if (electronStore) {
    const outputPath = electronStore.get('outputPath')
    if (outputPath) {
      return outputPath
    }
  }
  return path.join(os.homedir(), 'Music', 'Audio Slice')
}

export const getModelName = () => {
  if (electronStore) {
    const modelName = electronStore.get('modelName')
    if (modelName) {
      return modelName
    }
  }
  // Six stems (vocals, drums, bass, guitar, piano, other) by default.
  return 'htdemucs_6s'
}

export const getLocalFileOutputToContainingDir = () => {
  return electronStore.get('localFileOutputToContainingDir') || false
}

export const getPrefixStemFilenameWithSongName = () => {
  return electronStore.get('prefixStemFilenameWithSongName') || false
}

export const getPreserveOriginalAudio = () => {
  return electronStore.get('preserveOriginalAudio') || false
}

export const setOutputPath = (outputPath) => {
  electronStore.set('outputPath', outputPath)
}

export const setModelName = (name) => {
  electronStore.set('modelName', name)
}

export const setLocalFileOutputToContainingDir = (value) => {
  electronStore.set('localFileOutputToContainingDir', value)
}

export const setPrefixStemFilenameWithSongName = (value) => {
  electronStore.set('prefixStemFilenameWithSongName', value)
}

export const setPreserveOriginalAudio = (value) => {
  electronStore.set('preserveOriginalAudio', value)
}

export const getOutputFormat = () => {
  if (electronStore) {
    const outputFormat = electronStore.get('outputFormat')
    if (outputFormat) {
      return outputFormat
    }
  }
  return 'wav'
}

export const setOutputFormat = (outputFormat) => {
  electronStore.set('outputFormat', outputFormat)
}

export const getPyTorchBackend = () => {
  if (electronStore) {
    const backend = electronStore.get('pyTorchBackend')
    if (backend) {
      return backend
    }
  }
  return 'auto'
}

export const setPyTorchBackend = (backend) => {
  electronStore.set('pyTorchBackend', backend)
}

export const getVideoStatus = (videoId) => {
  if (videoId in videosDb) {
    return videosDb[videoId].status
  } else {
    return null
  }
}

export const getVideoPath = (videoId) => {
  if (videoId in videosDb) {
    return videosDb[videoId].path
  } else {
    return null
  }
}

export const deleteVideoStatusAndPath = (videoId) => {
  if (videoId in videosDb) {
    const nulledEntry = videosDb[videoId]
    for (const i in nulledEntry) {
      nulledEntry[i] = null
    }

    delete videosDb[videoId]
    saveFinishedToVideosDb()

    statusUpdateCallback({
      videoId,
      ...nulledEntry,
    })
  }
}

export const isBusy = () => {
  return (
    curItems.filter((video) => {
      const status = getVideoStatus(video.videoId)
      return status.step === 'processing' || status.step === 'downloading'
    }).length > 0
  )
}

export const registerStatusUpdateCallback = (callback) => {
  statusUpdateCallback = callback
}

export const registerDonateUpdateCallback = (callback) => {
  donateUpdateCallback = callback
}

export const deleteTmpFolders = async () => {
  const tmpBasePath = os.tmpdir()
  const items = await fs.readdir(tmpBasePath)
  for (const itemName of items) {
    if (itemName.indexOf(TMP_PREFIX) === 0) {
      try {
        const itemPath = path.join(tmpBasePath, itemName)
        await fs.rm(itemPath, {
          recursive: true,
          maxRetries: 5,
          retryDelay: 1000,
        })
        console.log(`Deleted temporary folder "${itemPath}"`)
      } catch (error) {
        console.trace(error)
      }
    }
  }
}
