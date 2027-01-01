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
}

export interface RecognitionSession {
  start(): Promise<void>
  stop(): void
}

interface SherpaAsrPlugin {
  initialize(): Promise<void>
  start(): Promise<void>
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

  return { start, stop }
}
