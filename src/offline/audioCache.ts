import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
import { fetchSurahList } from '../api'
import type { Surah } from '../types'

const isNative = Capacitor.isNativePlatform()
const AUDIO_DIRECTORY = 'audio'
const inFlightDownloads = new Map<string, Promise<string>>()
const objectUrls = new Map<string, string>()

export interface AudioDownloadProgress {
  current: number
  total: number
  percentage: number
}

export interface AudioDownloadResult {
  done: number
  total: number
  failed: number
}

export interface AudioDownloadOptions {
  onProgress?: (done: number, total: number, failed: number) => void
  shouldPause?: () => boolean
  shouldCancel?: () => boolean
}

function getAudioPath(surah: number, ayah: number): string {
  return `${AUDIO_DIRECTORY}/${surah}-${ayah}.mp3`
}

function isMissingFileError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false
  if ('code' in error && error.code === 'OS-PLUG-FILE-0008') return true
  return (
    'message' in error &&
    (error.message === 'File does not exist.' || error.message === 'Entry does not exist.')
  )
}

async function getCachedAudioUrl(path: string): Promise<string> {
  if (Capacitor.isNativePlatform()) {
    const { uri } = await Filesystem.getUri({ path, directory: Directory.Data })
    return Capacitor.convertFileSrc(uri)
  }

  const cachedUrl = objectUrls.get(path)
  if (cachedUrl) return cachedUrl
  const { data } = await Filesystem.readFile({ path, directory: Directory.Data })
  if (!(data instanceof Blob)) {
    throw new Error(`Cached audio at ${path} is not available as a browser Blob`)
  }
  const objectUrl = URL.createObjectURL(data)
  objectUrls.set(path, objectUrl)
  return objectUrl
}

export async function isAudioCached(surah: number, ayah: number): Promise<boolean> {
  if (!isNative) return false

  try {
    await Filesystem.stat({ path: getAudioPath(surah, ayah), directory: Directory.Data })
    return true
  } catch (err) {
    console.error('[audioCache] failed', err)
    if (isMissingFileError(err)) return false
    throw new Error(`تعذر تحميل الصوت: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    })
  }
}

async function ensureAudioInternal(
  remoteUrl: string,
  surah: number,
  ayah: number,
  onFileProgress?: (fraction: number) => void,
): Promise<string> {
  const path = getAudioPath(surah, ayah)
  if (await isAudioCached(surah, ayah)) {
    return getCachedAudioUrl(path)
  }

  const pending = inFlightDownloads.get(path)
  if (pending) return pending

  const download = (async () => {
    const progressListener = await Filesystem.addListener('progress', (progress) => {
      if (progress.url !== remoteUrl || progress.contentLength <= 0) return
      onFileProgress?.(Math.min(1, progress.bytes / progress.contentLength))
    })
    try {
      console.log('[audioCache] downloading', remoteUrl)
      const directory = path.slice(0, path.lastIndexOf('/'))
      await Filesystem.mkdir({
        path: directory,
        directory: Directory.Data,
        recursive: true,
      }).catch(() => {})
      const downloadOptions = {
        url: remoteUrl,
        path,
        directory: Directory.Data,
        recursive: true,
        progress: true,
        replace: true,
      }
      await Filesystem.downloadFile(downloadOptions)
      console.log('[audioCache] downloaded', path)
      return getCachedAudioUrl(path)
    } finally {
      await progressListener.remove()
    }
  })()

  inFlightDownloads.set(path, download)
  try {
    return await download
  } catch (err) {
    console.error('[audioCache] failed', err)
    throw new Error(`تعذر تحميل الصوت: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    })
  } finally {
    if (inFlightDownloads.get(path) === download) inFlightDownloads.delete(path)
  }
}

export async function ensureAudio(remoteUrl: string, surah: number, ayah: number): Promise<string> {
  if (!isNative) return remoteUrl
  return ensureAudioInternal(remoteUrl, surah, ayah)
}

export async function clearAudioCache(): Promise<void> {
  try {
    await Filesystem.stat({ path: AUDIO_DIRECTORY, directory: Directory.Data })
  } catch (err) {
    console.error('[audioCache] failed', err)
    if (isMissingFileError(err)) return
    throw new Error(`تعذر تحميل الصوت: ${err instanceof Error ? err.message : String(err)}`, {
      cause: err,
    })
  }
  await Filesystem.rmdir({
    path: AUDIO_DIRECTORY,
    directory: Directory.Data,
    recursive: true,
  })
  for (const objectUrl of objectUrls.values()) URL.revokeObjectURL(objectUrl)
  objectUrls.clear()
}

export function downloadAllAudio(options?: AudioDownloadOptions): Promise<AudioDownloadResult>
export function downloadAllAudio(
  surahs: Surah[],
  onProgress?: (progress: AudioDownloadProgress) => void,
): Promise<AudioDownloadResult>
export async function downloadAllAudio(
  optionsOrSurahs: AudioDownloadOptions | Surah[] = {},
  legacyOnProgress?: (progress: AudioDownloadProgress) => void,
): Promise<AudioDownloadResult> {
  if (!isNative) {
    throw new Error('Audio download is only available in the mobile app.')
  }

  const legacyCall = Array.isArray(optionsOrSurahs)
  const options = legacyCall ? {} : optionsOrSurahs
  const surahs = legacyCall ? optionsOrSurahs : await fetchSurahList()
  const files = surahs.flatMap((surah) =>
    surah.ayahs.map((ayah) => ({
      surah: surah.number,
      ayah: ayah.numberInSurah,
      audio: ayah.audio,
    })),
  )
  const total = files.length
  let done = 0
  let failed = 0

  const reportProgress = () => {
    options.onProgress?.(done, total, failed)
    legacyOnProgress?.({
      current: done,
      total,
      percentage: total === 0 ? 100 : Math.min(100, Math.floor((done / total) * 100)),
    })
  }

  reportProgress()
  for (const file of files) {
    if (options.shouldCancel?.()) return { done, total, failed }
    while (options.shouldPause?.()) {
      if (options.shouldCancel?.()) return { done, total, failed }
      await new Promise((resolve) => window.setTimeout(resolve, 150))
    }
    if (options.shouldCancel?.()) return { done, total, failed }

    try {
      if (await isAudioCached(file.surah, file.ayah)) {
        done++
      } else {
        if (!file.audio) {
          throw new Error(`Missing audio URL for surah ${file.surah}, ayah ${file.ayah}`)
        }
        await ensureAudioInternal(file.audio, file.surah, file.ayah)
        done++
      }
    } catch (err) {
      console.error('[audioCache] failed', file, err)
      failed++
    }
    reportProgress()
  }

  return { done, total, failed }
}
