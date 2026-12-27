import { Capacitor } from '@capacitor/core'
import { Directory, Filesystem } from '@capacitor/filesystem'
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

function getErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  if (typeof error === 'object' && error !== null && 'message' in error) {
    return String(error.message)
  }
  try {
    return JSON.stringify(error) ?? String(error)
  } catch {
    return String(error)
  }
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
  } catch (error) {
    if (isMissingFileError(error)) return false
    throw error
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
      await Filesystem.downloadFile({
        url: remoteUrl,
        path,
        directory: Directory.Data,
        recursive: true,
        progress: true,
      })
      return getCachedAudioUrl(path)
    } finally {
      await progressListener.remove()
    }
  })()

  inFlightDownloads.set(path, download)
  try {
    return await download
  } catch (error) {
    throw new Error(`Failed to cache audio for surah ${surah}, ayah ${ayah}: ${getErrorMessage(error)}`, {
      cause: error,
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
  } catch (error) {
    if (isMissingFileError(error)) return
    throw error
  }
  await Filesystem.rmdir({
    path: AUDIO_DIRECTORY,
    directory: Directory.Data,
    recursive: true,
  })
  for (const objectUrl of objectUrls.values()) URL.revokeObjectURL(objectUrl)
  objectUrls.clear()
}

export async function downloadAllAudio(
  surahs: Surah[],
  onProgress: (progress: AudioDownloadProgress) => void,
): Promise<void> {
  if (!isNative) {
    throw new Error('Audio download is only available in the mobile app.')
  }

  const total = surahs.reduce((sum, surah) => sum + surah.ayahs.length, 0)
  let current = 0

  if (total === 0) {
    onProgress({ current, total, percentage: 100 })
    return
  }

  const reportProgress = (fraction: number) => {
    onProgress({
      current,
      total,
      percentage: Math.min(100, Math.floor(((current + fraction) / total) * 100)),
    })
  }

  for (const surah of surahs) {
    for (const ayah of surah.ayahs) {
      if (!ayah.audio) {
        throw new Error(`Missing audio URL for surah ${surah.number}, ayah ${ayah.numberInSurah}`)
      }
      await ensureAudioInternal(ayah.audio, surah.number, ayah.numberInSurah, reportProgress)
      current++
      reportProgress(0)
    }
  }
}
