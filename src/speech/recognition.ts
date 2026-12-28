import { Capacitor } from '@capacitor/core'
import { createSpeechMonitor } from 'monosklet/singlethread'
import { createVoskletMonoWorker } from 'monosklet/worker'

const MODEL_URL = Capacitor.isNativePlatform()
  ? '/models/vosk-model-ar-mgb2-0.4.tar'
  : 'https://huggingface.co/spaces/hmsh0/quran-vosk-model/resolve/main/vosk-model-ar-mgb2-0.4.tar';

type Engine = Awaited<ReturnType<typeof createVoskletMonoWorker>>
type Model = Awaited<ReturnType<Engine['loadModel']>>
type SpeechMonitor = ReturnType<typeof createSpeechMonitor>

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
let modelPromise: Promise<Model> | null = null

async function loadModel(): Promise<{ engine: Engine; model: Model }> {
  if (!enginePromise) {
    enginePromise = createVoskletMonoWorker().catch((error: unknown) => {
      enginePromise = null
      throw error
    })
  }

  const engine = await enginePromise
  if (!modelPromise) {
    modelPromise = engine
      .loadModel({
        url: MODEL_URL,
        id: 'vosk-model-ar-mgb2-0.4',
        storagePath: 'Arabic',
      })
      .catch((error: unknown) => {
        modelPromise = null
        throw new OfflineModelLoadError(error)
      })
  }

  return { engine, model: await modelPromise }
}

export function createRecognition(
  onResult: (result: RecognitionResult) => void,
  onError?: (error: unknown) => void,
  onProgress: (fraction: number) => void = () => undefined,
): RecognitionSession {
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
