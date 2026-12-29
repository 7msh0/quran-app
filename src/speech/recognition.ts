import { Capacitor } from '@capacitor/core'
import { createSpeechMonitor } from 'monosklet/singlethread'
import { createVoskletMonoWorker } from 'monosklet/worker'

const MODEL_URL = '/models/vosk-model-ar-mgb2-0.4.tar'

declare global {
  interface Window {
    __recogDebug?: string[]
  }
}

function pushDebug(msg: string): void {
  const lines = window.__recogDebug ?? (window.__recogDebug = [])
  lines.push(`${Math.floor(performance.now())}: ${msg}`)
  if (lines.length > 40) lines.splice(0, lines.length - 40)
  console.log(msg)
}

type Engine = Awaited<ReturnType<typeof createVoskletMonoWorker>>
type Model = Awaited<ReturnType<Engine['loadModel']>>
type SpeechMonitor = ReturnType<typeof createSpeechMonitor>

interface WebSpeechRecognitionResult {
  readonly 0: { readonly transcript: string }
  readonly isFinal: boolean
}

interface WebSpeechRecognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: {
    resultIndex: number
    results: ArrayLike<WebSpeechRecognitionResult>
  }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}

declare global {
  interface Window {
    SpeechRecognition?: new () => WebSpeechRecognition
    webkitSpeechRecognition?: new () => WebSpeechRecognition
  }
}

export interface RecognitionResult {
  transcript: string
  isFinal: boolean
}

export interface RecognitionSession {
  start(): Promise<void>
  stop(): void
}

export class OfflineModelLoadError extends Error {
  constructor(cause: unknown) {
    super('Failed to load the bundled offline speech model', { cause })
    this.name = 'OfflineModelLoadError'
  }
}

export class RecognitionUnsupportedError extends Error {
  constructor() {
    super('Microphone capture is not supported in this environment')
    this.name = 'RecognitionUnsupportedError'
  }
}

let enginePromise: Promise<Engine> | null = null
let modelPromise: Promise<{ engine: Engine; model: Model }> | null = null

function loadModel(): Promise<{ engine: Engine; model: Model }> {
  if (modelPromise) {
    pushDebug('[recognition] model reused from cache')
    return modelPromise
  }

  const startedAt = performance.now()
  pushDebug(
    `[recognition] model load begin ${MODEL_URL} fetch=${new URL(MODEL_URL, window.location.href).href}`,
  )
  if (!enginePromise) {
    enginePromise = createVoskletMonoWorker().catch((error: unknown) => {
      enginePromise = null
      throw error
    })
  }

  modelPromise = enginePromise
    .then(async (engine) => {
      const model = await engine.loadModel({
        url: MODEL_URL,
        id: 'vosk-model-ar-mgb2-0.4',
        storagePath: 'Arabic',
      })
      pushDebug(
        `[recognition] loadModel done (${Math.round(performance.now() - startedAt)} ms)`,
      )
      return { engine, model }
    })
    .catch((error: unknown) => {
      modelPromise = null
      const message = error instanceof Error ? error.message : String(error)
      pushDebug(`[recognition] loadModel failed ${message}`)
      console.error('[recognition] native loadModel failed', error)
      throw new OfflineModelLoadError(error)
    })

  return modelPromise
}

export function createRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
  onProgress: (fraction: number) => void = () => undefined,
): RecognitionSession {
  const globalCap = (window as Window & {
    Capacitor?: {
      isNativePlatform?: () => boolean
      getPlatform?: () => string
    }
  }).Capacitor
  const capacitorIsNative = Capacitor.isNativePlatform()
  const capacitorPlatform = Capacitor.getPlatform()
  const globalIsNative = globalCap?.isNativePlatform?.()
  const globalPlatform = globalCap?.getPlatform?.()
  const isNative =
    capacitorIsNative ||
    capacitorPlatform === 'android' ||
    capacitorPlatform === 'ios' ||
    globalIsNative === true ||
    globalPlatform === 'android' ||
    globalPlatform === 'ios'
  const platformInfo = {
    platform: capacitorPlatform,
    isNativePlatform: capacitorIsNative,
    getPlatform: capacitorPlatform,
    origin: window.location.origin,
    isNative,
  }
  pushDebug(`[recognition] createRecognition ${JSON.stringify(platformInfo)}`)
  pushDebug(`[recognition] branch ${isNative ? 'NATIVE' : 'WEB'}`)
  if (!isNative) return createWebRecognition(onResult, onError)

  return createNativeRecognition(onResult, onError, onProgress)
}

function createWebRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
): RecognitionSession {
  let recognition: WebSpeechRecognition | null = null
  let stopped = false
  let restartTimer: number | null = null

  const startRecognition = (reportStartError: boolean) => {
    if (!recognition || stopped) return
    try {
      recognition.start()
    } catch (error) {
      if (reportStartError) throw error
      onError?.(error)
    }
  }

  const start = async () => {
    pushDebug('[recognition] web speech start')
    if (stopped) return
    const RecognitionConstructor =
      window.SpeechRecognition || window.webkitSpeechRecognition
    if (!RecognitionConstructor) {
      stopped = true
      onError?.('unsupported')
      return
    }

    if (!recognition) {
      recognition = new RecognitionConstructor()
      recognition.lang = 'ar-SA'
      recognition.continuous = true
      recognition.interimResults = true
      recognition.onresult = (event) => {
        let transcript = ''
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          transcript += event.results[index][0].transcript
        }
        if (!transcript) return
        const lastResult = event.results[event.results.length - 1]
        onResult({ transcript, isFinal: lastResult?.isFinal ?? false })
      }
      recognition.onerror = (event) => {
        pushDebug(`[recognition] web speech onerror ${event.error}`)
        if (event.error === 'no-speech' || event.error === 'aborted') return
        if (event.error === 'not-allowed') {
          onError?.('denied')
        } else if (event.error === 'network') {
          onError?.('no-network')
        } else {
          onError?.(event.error)
        }
      }
      recognition.onend = () => {
        if (stopped) return
        restartTimer = window.setTimeout(() => {
          restartTimer = null
          startRecognition(false)
        }, 250)
      }
    }

    startRecognition(true)
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    if (restartTimer !== null) {
      window.clearTimeout(restartTimer)
      restartTimer = null
    }
    if (recognition) {
      try {
        recognition.stop()
      } catch (error) {
        onError?.(error)
      }
    }
  }

  return { start, stop }
}

function createNativeRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
  onProgress: (fraction: number) => void = () => undefined,
): RecognitionSession {
  pushDebug(`[recognition] native MODEL_URL=${MODEL_URL}`)
  let stopped = false
  let stream: MediaStream | null = null
  let audioContext: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let transferer: AudioWorkletNode | null = null
  let monitor: SpeechMonitor | null = null
  let accumulatedTranscript = ''
  let transcriptionQueue: Promise<void> = Promise.resolve()

  const cleanup = () => {
    if (transferer) {
      transferer.port.onmessage = null
      transferer.disconnect()
      transferer = null
    }
    source?.disconnect()
    source = null
    stream?.getTracks().forEach((track) => track.stop())
    stream = null
    monitor?.stop()
    monitor = null
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch((error: unknown) => onError?.(error))
    }
    audioContext = null
  }

  const reportError = (error: unknown) => {
    if (stopped) return
    stopped = true
    cleanup()
    onError?.(error)
  }

  const start = async () => {
    if (stopped) return
    if (!navigator.mediaDevices?.getUserMedia) throw new RecognitionUnsupportedError()

    try {
      audioContext = new AudioContext()
      const audioReady = audioContext.resume()
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
        },
      })
      if (stopped) {
        cleanup()
        return
      }

      await audioReady
      pushDebug(
        '[recognition] monosklet local assets: worker.js, runtime/Vosklet.single.js, runtime/Vosklet.single.wasm',
      )
      const { engine, model } = await loadModel()
      if (stopped || !audioContext || !stream) {
        cleanup()
        return
      }

      source = audioContext.createMediaStreamSource(stream)
      transferer = await engine.createTransferer(audioContext, 128 * 15)
      if (stopped || !audioContext) {
        cleanup()
        return
      }

      const createMonitor = (): SpeechMonitor =>
        createSpeechMonitor({
          speechThreshold: 0.015,
          stopAfterSpoken: 250,
          onAutoStop: (blocks) => {
            if (stopped || !audioContext || blocks.length === 0) return
            const sampleRate = audioContext.sampleRate
            monitor = createMonitor()
            transcriptionQueue = transcriptionQueue
              .then(async () => {
                const { text } = await model.transcribe(blocks, {
                  sampleRate,
                  onProgress,
                })
                const transcript = text.trim()
                if (stopped || !transcript) return
                const words = `${accumulatedTranscript} ${transcript}`
                  .trim()
                  .split(/\s+/)
                accumulatedTranscript = words.slice(-100).join(' ')
                onResult({ transcript: accumulatedTranscript, isFinal: true })
              })
              .catch(reportError)
          },
        })

      monitor = createMonitor()
      transferer.port.onmessage = (event: MessageEvent<Float32Array>) => {
        monitor?.push(event.data)
      }
      source.connect(transferer)
    } catch (error) {
      cleanup()
      throw error
    }
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    cleanup()
  }

  return { start, stop }
}
