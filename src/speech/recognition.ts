import { Capacitor } from '@capacitor/core'
import { createVoskletMono } from 'monosklet/singlethread'

const MODEL_URL = '/models/vosk-model-small-ar-tn-0.1-linto.tar'

type Engine = Awaited<ReturnType<typeof createVoskletMono>>
type Model = Awaited<ReturnType<Engine['loadModel']>>
type StreamingRecognizer = Awaited<ReturnType<Model['createRecognizer']>>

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
  if (modelPromise) return modelPromise

  if (!enginePromise) {
    enginePromise = createVoskletMono().catch((error: unknown) => {
      enginePromise = null
      throw error
    })
  }

  modelPromise = enginePromise
    .then(async (engine) => {
      const model = await engine.loadModel({
        url: MODEL_URL,
        id: 'vosk-model-small-ar-tn-0.1-linto-android',
        storagePath: 'Arabic',
      })
      return { engine, model }
    })
    .catch((error: unknown) => {
      modelPromise = null
      throw new OfflineModelLoadError(error)
    })

  return modelPromise
}

export function createRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
  _onProgress: (fraction: number) => void = () => undefined,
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
  if (!isNative) return createWebRecognition(onResult, onError)

  return createNativeRecognition(onResult, onError)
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
): RecognitionSession {
  let stopped = false
  let stream: MediaStream | null = null
  let audioContext: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let transferer: AudioWorkletNode | null = null
  let recognizer: StreamingRecognizer | null = null
  let transcriptionQueue: Promise<void> = Promise.resolve()
  let emittedFinalResultCount = 0

  const getEventText = (event: Event, includePartial: boolean): string => {
    const detail = (event as CustomEvent<unknown>).detail
    const payload =
      detail !== null && typeof detail === 'object'
        ? (detail as { text?: unknown; partial?: unknown })
        : null
    return String(
      payload?.text ??
        (includePartial ? payload?.partial : undefined) ??
        detail ??
        '',
    )
  }

  const handlePartialResult = (event: Event) => {
    if (stopped) return
    const transcript = getEventText(event, true)
    if (!transcript) return
    console.log('[recognition] partial', transcript)
    onResult({ transcript, isFinal: false })
  }

  const handleFinalResult = (event: Event) => {
    if (stopped) return
    const transcript = getEventText(event, false)
    if (!transcript) return
    emittedFinalResultCount += 1
    console.log('[recognition] segment final', transcript)
    onResult({ transcript, isFinal: true })
  }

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
    if (recognizer) {
      const activeRecognizer = recognizer
      recognizer = null
      activeRecognizer.raw?.removeEventListener?.('partialResult', handlePartialResult)
      activeRecognizer.raw?.removeEventListener?.('result', handleFinalResult)
      void activeRecognizer.cancel().catch((error: unknown) => {
        console.error('[recognition] error', error)
        onError?.(error)
      })
    }
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch((error: unknown) => {
        console.error('[recognition] error', error)
        onError?.(error)
      })
    }
    audioContext = null
  }

  const reportError = (error: unknown) => {
    if (stopped) return
    stopped = true
    cleanup()
    console.error('[recognition] error', error)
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
      const { engine, model } = await loadModel()
      if (stopped || !audioContext || !stream) {
        cleanup()
        return
      }

      recognizer = await model.createRecognizer({ sampleRate: audioContext.sampleRate })
      if (stopped || !audioContext || !stream) {
        cleanup()
        return
      }
      recognizer.raw?.addEventListener?.('partialResult', handlePartialResult)
      recognizer.raw?.addEventListener?.('result', handleFinalResult)
      console.log('[recognition] streaming recognizer created')

      source = audioContext.createMediaStreamSource(stream)
      transferer = await engine.createTransferer(audioContext, 128 * 4)
      if (stopped || !audioContext) {
        cleanup()
        return
      }

      transferer.port.onmessage = (event: MessageEvent<Float32Array>) => {
        transcriptionQueue = transcriptionQueue
          .then(async () => {
            if (stopped || !recognizer) return
            const activeRecognizer = recognizer
            const previousFinalResultCount = emittedFinalResultCount
            const segment = await activeRecognizer.accept(event.data)
            const transcript = segment.trim()
            if (
              !stopped &&
              transcript &&
              emittedFinalResultCount === previousFinalResultCount
            ) {
              console.log('[recognition] segment final', transcript)
              onResult({ transcript, isFinal: true })
            }
          })
          .catch(reportError)
      }
      source.connect(transferer)
    } catch (error) {
      stopped = true
      cleanup()
      console.error('[recognition] error', error)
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
