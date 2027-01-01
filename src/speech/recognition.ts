import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from '@capacitor/core'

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
  source?: 'sherpa-wasm' | 'web-speech'
}

export interface RecognitionSession {
  start(): Promise<void>
  reset(): Promise<void>
  stop(): void
}

interface SherpaAsrPlugin {
  initialize(): Promise<void>
  start(): Promise<void>
  reset(): Promise<void>
  stop(): Promise<void>
  addListener(
    eventName: 'onResult',
    listenerFunc: (result: RecognitionResult) => void,
  ): Promise<PluginListenerHandle>
  addListener(
    eventName: 'onError',
    listenerFunc: (error: { message: string }) => void,
  ): Promise<PluginListenerHandle>
}

export class RecognitionUnsupportedError extends Error {
  constructor() {
    super('Microphone capture is not supported in this environment')
    this.name = 'RecognitionUnsupportedError'
  }
}

const SherpaAsr = registerPlugin<SherpaAsrPlugin>('SherpaAsr')
let initializePromise: Promise<void> | null = null

function initializeSherpaAsr(): Promise<void> {
  if (!initializePromise) {
    initializePromise = SherpaAsr.initialize().catch((error: unknown) => {
      initializePromise = null
      throw error
    })
  }
  return initializePromise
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
  const sherpa = createSherpaWasmRecognition(onResult, onError)
  let fallback: RecognitionSession | null = null
  let stopped = false

  const startFallback = async (reason: unknown) => {
    if (stopped) return
    console.warn(
      '[recognition] sherpa WASM unavailable; falling back to Web Speech API',
      reason,
    )
    fallback = createWebSpeechRecognition(onResult, onError)
    await fallback.start()
  }

  const start = async () => {
    if (stopped) return
    try {
      await sherpa.initialize()
    } catch (error) {
      await startFallback(error)
      return
    }

    if (stopped) return
    try {
      await sherpa.startCapture()
    } catch (error) {
      sherpa.stop()
      if (error instanceof WebAudioUnsupportedError) {
        await startFallback(error)
        return
      }
      throw error
    }
  }

  const reset = async () => {
    if (fallback) {
      await fallback.reset()
      return
    }
    await sherpa.reset()
  }

  const stop = () => {
    if (stopped) return
    stopped = true
    sherpa.stop()
    fallback?.stop()
  }

  return { start, reset, stop }
}

function createWebSpeechRecognition(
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
        onResult({
          transcript,
          isFinal: lastResult?.isFinal ?? false,
          source: 'web-speech',
        })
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

  return { start, reset: async () => undefined, stop }
}

class WebAudioUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebAudioUnsupportedError'
  }
}

interface AudioSnapshot {
  samples: Float32Array
  sampleCount: number
}

function createRollingAudioBuffer(capacity: number) {
  const samples = new Float32Array(capacity)
  let nextIndex = 0
  let size = 0
  let totalSamples = 0

  return {
    append(chunk: Float32Array) {
      for (const sample of chunk) {
        samples[nextIndex] = sample
        nextIndex = (nextIndex + 1) % capacity
        if (size < capacity) size += 1
        totalSamples += 1
      }
    },
    snapshot(): AudioSnapshot {
      const result = new Float32Array(size)
      const firstIndex = (nextIndex - size + capacity) % capacity
      for (let index = 0; index < size; index += 1) {
        result[index] = samples[(firstIndex + index) % capacity]
      }
      return { samples: result, sampleCount: totalSamples }
    },
    clear() {
      nextIndex = 0
      size = 0
      totalSamples = 0
    },
  }
}

function resampleTo16kHz(samples: Float32Array, sampleRate: number): Float32Array {
  if (sampleRate === WEB_SAMPLE_RATE) return new Float32Array(samples)
  const outputLength = Math.round((samples.length * WEB_SAMPLE_RATE) / sampleRate)
  const output = new Float32Array(outputLength)
  const ratio = sampleRate / WEB_SAMPLE_RATE
  for (let index = 0; index < outputLength; index += 1) {
    const position = index * ratio
    const lower = Math.floor(position)
    const upper = Math.min(lower + 1, samples.length - 1)
    const fraction = position - lower
    output[index] = samples[lower] * (1 - fraction) + samples[upper] * fraction
  }
  return output
}

function mergeTranscript(current: string, decoded: string): string {
  const currentWords = current.trim().split(/\s+/).filter(Boolean)
  const decodedWords = decoded.trim().split(/\s+/).filter(Boolean)
  if (currentWords.length === 0) return decodedWords.join(' ')
  if (decodedWords.length === 0) return current

  const maxOverlap = Math.min(currentWords.length, decodedWords.length)
  for (let overlap = maxOverlap; overlap > 0; overlap -= 1) {
    const start = currentWords.length - overlap
    const matches = currentWords
      .slice(start)
      .every((word, index) => word.toLowerCase() === decodedWords[index].toLowerCase())
    if (matches) {
      return [...currentWords, ...decodedWords.slice(overlap)].join(' ')
    }
  }
  return [...currentWords, ...decodedWords].join(' ')
}

function createSherpaWasmRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
) {
  const audioBuffer = createRollingAudioBuffer(WEB_SAMPLE_RATE * WEB_BUFFER_SECONDS)
  const pendingRequests = new Map<
    number,
    { resolve: (text: string) => void; reject: (error: Error) => void }
  >()
  let worker: Worker | null = null
  let initialization: Promise<void> | null = null
  let nextRequestId = 0
  let decodeTimer: number | null = null
  let isDecoding = false
  let isStopped = false
  let hasSpeech = false
  let decodedSampleCount = 0
  let resetGeneration = 0
  let currentTranscript = ''
  let mediaStream: MediaStream | null = null
  let audioContext: AudioContext | null = null
  let source: MediaStreamAudioSourceNode | null = null
  let processor: ScriptProcessorNode | null = null

  const rejectPendingRequests = (error: Error) => {
    pendingRequests.forEach(({ reject }) => reject(error))
    pendingRequests.clear()
  }

  const initialize = () => {
    if (initialization) return initialization
    if (typeof Worker === 'undefined') {
      return Promise.reject(new WebAudioUnsupportedError('Web Workers are unavailable'))
    }

    const wasmBasePath = new URL('/sherpa-wasm/', window.location.href).href
    const modelDirectory = '/quran-asr-small'
    const modelPath = `${modelDirectory}/model.int8.onnx`
    const tokensPath = `${modelDirectory}/tokens.txt`
    const activeWorker = new Worker(`${wasmBasePath}sherpa-worker.js`)
    worker = activeWorker

    initialization = new Promise<void>((resolve, reject) => {
      const timeout = window.setTimeout(
        () => reject(new Error('Timed out while loading sherpa WASM or the ASR model')),
        WEB_INITIALIZATION_TIMEOUT_MS,
      )
      const finishInitialization = (error?: Error) => {
        window.clearTimeout(timeout)
        if (error) reject(error)
        else resolve()
      }

      activeWorker.onmessage = ({ data }: MessageEvent<WasmWorkerMessage>) => {
        if (data.type === 'init-complete') {
          finishInitialization()
        } else if (data.type === 'init-error') {
          finishInitialization(new Error(data.error ?? 'sherpa WASM initialization failed'))
        } else if (data.type === 'result' && data.requestId !== undefined) {
          const pending = pendingRequests.get(data.requestId)
          if (!pending) return
          pendingRequests.delete(data.requestId)
          pending.resolve(data.result?.text ?? '')
        } else if (
          (data.type === 'process-error' || data.fatal) &&
          data.requestId !== undefined
        ) {
          const pending = pendingRequests.get(data.requestId)
          if (!pending) return
          pendingRequests.delete(data.requestId)
          pending.reject(new Error(data.error ?? 'sherpa WASM recognition failed'))
        }
      }
      activeWorker.onerror = (event) => {
        finishInitialization(new Error(event.message || 'sherpa WASM worker failed'))
        rejectPendingRequests(new Error(event.message || 'sherpa WASM worker failed'))
      }
      activeWorker.onmessageerror = () => {
        finishInitialization(new Error('Unable to read a sherpa WASM worker response'))
      }

      activeWorker.postMessage({
        type: 'init',
        feature: 'asr-offline',
        wasmBasePath,
        config: {
          modelDir: modelDirectory,
          debug: 0,
          files: [
            {
              url: new URL('/models/quran-asr-small/tokens.txt', window.location.href).href,
              fsPath: tokensPath,
            },
            {
              url: new URL('/models/quran-asr-small/model.int8.onnx', window.location.href).href,
              fsPath: modelPath,
            },
          ],
          recognizerConfig: {
            featConfig: { sampleRate: WEB_SAMPLE_RATE, featureDim: 80 },
            modelConfig: {
              numThreads: 1,
              debug: 0,
              provider: 'cpu',
              tokens: tokensPath,
              zipformerCtc: { model: modelPath },
            },
            lmConfig: { model: '', scale: 0 },
            decodingMethod: 'greedy_search',
            maxActivePaths: 4,
          },
        },
      })
    }).catch((error: unknown) => {
      if (worker === activeWorker) {
        activeWorker.terminate()
        worker = null
        initialization = null
      }
      throw error
    })

    return initialization
  }

  const startCapture = async () => {
    if (isStopped) return
    const getUserMedia = navigator.mediaDevices?.getUserMedia
    if (!getUserMedia) {
      throw new WebAudioUnsupportedError('Microphone capture is unavailable')
    }
    if (!window.AudioContext) {
      throw new WebAudioUnsupportedError('Web Audio is unavailable')
    }

    try {
      audioContext = new window.AudioContext({ sampleRate: WEB_SAMPLE_RATE })
    } catch {
      audioContext = new window.AudioContext()
    }
    if (!audioContext.createScriptProcessor) {
      throw new WebAudioUnsupportedError('Web Audio processing is unavailable')
    }

    mediaStream = await getUserMedia.call(navigator.mediaDevices, {
      audio: { channelCount: { ideal: 1 }, sampleRate: { ideal: WEB_SAMPLE_RATE } },
    })
    await audioContext.resume()
    source = audioContext.createMediaStreamSource(mediaStream)
    processor = audioContext.createScriptProcessor(WEB_CAPTURE_BUFFER_SIZE, 1, 1)
    processor.onaudioprocess = (event) => {
      if (isStopped) return
      const input = event.inputBuffer.getChannelData(0)
      const converted = resampleTo16kHz(input, audioContext!.sampleRate)
      audioBuffer.append(converted)
      let energy = 0
      for (const sample of converted) energy += sample * sample
      if (Math.sqrt(energy / Math.max(converted.length, 1)) >= WEB_SILENCE_RMS_THRESHOLD) {
        hasSpeech = true
      }
      event.outputBuffer.getChannelData(0).fill(0)
    }
    source.connect(processor)
    processor.connect(audioContext.destination)
    decodeTimer = window.setInterval(() => {
      void decodeLatestAudio()
    }, WEB_DECODE_INTERVAL_MS)
  }

  const decodeLatestAudio = async () => {
    const activeWorker = worker
    if (isStopped || !hasSpeech || !activeWorker || isDecoding) return
    const snapshot = audioBuffer.snapshot()
    if (snapshot.sampleCount <= decodedSampleCount) return

    const generation = resetGeneration
    const requestId = nextRequestId++
    isDecoding = true
    try {
      const text = await new Promise<string>((resolve, reject) => {
        pendingRequests.set(requestId, { resolve, reject })
        activeWorker.postMessage(
          {
            type: 'process',
            requestId,
            payload: { sampleRate: WEB_SAMPLE_RATE, samples: snapshot.samples },
          },
          [snapshot.samples.buffer],
        )
      })
      if (isStopped || generation !== resetGeneration) return

      decodedSampleCount = snapshot.sampleCount
      if (text.trim()) {
        currentTranscript = mergeTranscript(currentTranscript, text)
        onResult({
          transcript: currentTranscript,
          isFinal: false,
          source: 'sherpa-wasm',
        })
      }
    } catch (error) {
      if (!isStopped) {
        console.error('[recognition] sherpa WASM decode error', error)
        onError?.(error)
      }
    } finally {
      isDecoding = false
    }
  }

  const reset = async () => {
    resetGeneration += 1
    audioBuffer.clear()
    hasSpeech = false
    decodedSampleCount = 0
    currentTranscript = ''
  }

  const stop = () => {
    if (isStopped) return
    isStopped = true
    resetGeneration += 1
    if (decodeTimer !== null) {
      window.clearInterval(decodeTimer)
      decodeTimer = null
    }
    if (processor) {
      processor.onaudioprocess = null
      processor.disconnect()
      processor = null
    }
    source?.disconnect()
    source = null
    mediaStream?.getTracks().forEach((track) => track.stop())
    mediaStream = null
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch((error: unknown) => {
        console.error('[recognition] audio context close error', error)
      })
    }
    audioContext = null
    worker?.terminate()
    worker = null
    rejectPendingRequests(new Error('sherpa WASM recognition stopped'))
  }

  return { initialize, startCapture, reset, stop }
}

interface WasmWorkerMessage {
  type: 'init-complete' | 'init-error' | 'result' | 'process-error'
  requestId?: number
  result?: { text?: string }
  error?: string
  fatal?: boolean
}

const WEB_SAMPLE_RATE = 16_000
const WEB_BUFFER_SECONDS = 10
const WEB_CAPTURE_BUFFER_SIZE = 4_096
const WEB_DECODE_INTERVAL_MS = 300
const WEB_INITIALIZATION_TIMEOUT_MS = 180_000
const WEB_SILENCE_RMS_THRESHOLD = 0.01

function createNativeRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
): RecognitionSession {
  let stopped = false
  let listeners: PluginListenerHandle[] = []
  let stopping: Promise<void> | null = null

  const removeListeners = async () => {
    const activeListeners = listeners
    listeners = []
    await Promise.all(activeListeners.map((listener) => listener.remove()))
  }

  const reportError = (error: unknown) => {
    if (stopped) return
    stopped = true
    void SherpaAsr.stop().catch((stopError: unknown) => {
      console.error('[recognition] stop error', stopError)
    })
    void removeListeners().catch((removeError: unknown) => {
      console.error('[recognition] listener cleanup error', removeError)
    })
    console.error('[recognition] error', error)
    onError?.(error)
  }

  const start = async () => {
    if (stopped) return
    try {
      await initializeSherpaAsr()
      if (stopped) return
      listeners = await Promise.all([
        SherpaAsr.addListener('onResult', (result) => {
          if (!stopped) onResult(result)
        }),
        SherpaAsr.addListener('onError', ({ message }) => {
          reportError(new Error(message))
        }),
      ])
      if (stopped) {
        await removeListeners()
        return
      }
      await SherpaAsr.reset()
      await SherpaAsr.start()
    } catch (error) {
      reportError(error)
      throw error
    }
  }

  const stop = () => {
    if (stopping) return
    stopping = (async () => {
      try {
        await SherpaAsr.stop()
      } catch (error) {
        console.error('[recognition] stop error', error)
        onError?.(error)
      } finally {
        stopped = true
        try {
          await removeListeners()
        } catch (error) {
          console.error('[recognition] listener cleanup error', error)
          onError?.(error)
        }
      }
    })()
  }

  const reset = async () => {
    if (stopped) return
    try {
      await SherpaAsr.reset()
    } catch (error) {
      reportError(error)
      throw error
    }
  }

  return { start, reset, stop }
}
