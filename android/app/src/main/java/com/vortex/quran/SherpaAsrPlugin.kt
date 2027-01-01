package com.vortex.quran

import android.Manifest
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.SystemClock
import com.getcapacitor.JSObject
import com.getcapacitor.PermissionState
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.CapacitorPlugin
import com.getcapacitor.annotation.Permission
import com.getcapacitor.annotation.PermissionCallback
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.OfflineModelConfig
import com.k2fsa.sherpa.onnx.OfflineRecognizer
import com.k2fsa.sherpa.onnx.OfflineRecognizerConfig
import com.k2fsa.sherpa.onnx.OfflineZipformerCtcModelConfig
import kotlin.math.sqrt

@CapacitorPlugin(
    name = "SherpaAsr",
    permissions = [Permission(alias = "audio", strings = [Manifest.permission.RECORD_AUDIO])]
)
class SherpaAsrPlugin : Plugin() {
    private val stateLock = Any()
    private val audioBuffer = RollingAudioBuffer(SAMPLE_RATE * MAX_BUFFER_SECONDS)

    @Volatile
    private var recognizer: OfflineRecognizer? = null

    @Volatile
    private var isRecording = false

    private var audioRecord: AudioRecord? = null
    private var captureThread: Thread? = null
    private var decodingThread: Thread? = null
    private var hasSpeech = false
    private var lastVoiceAt = 0L
    private var lastTranscript = ""
    private var decodedSampleCount = 0L

    @PluginMethod
    fun initialize(call: PluginCall) {
        Thread({
            try {
                getOrCreateRecognizer()
                call.resolve()
            } catch (error: Exception) {
                call.reject(error.message ?: "Failed to initialize sherpa-onnx", error)
            }
        }, "SherpaAsrInitialize").start()
    }

    @PluginMethod
    fun start(call: PluginCall) {
        if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "permissionCallback")
            return
        }
        startRecording(call)
    }

    @PermissionCallback
    private fun permissionCallback(call: PluginCall) {
        if (getPermissionState("audio") != PermissionState.GRANTED) {
            call.reject("Microphone permission denied")
            return
        }
        startRecording(call)
    }

    @PluginMethod
    fun stop(call: PluginCall) {
        try {
            stopRecording()
            call.resolve()
        } catch (error: Exception) {
            call.reject(error.message ?: "Failed to stop sherpa-onnx", error)
        }
    }

    private fun startRecording(call: PluginCall) {
        if (isRecording) {
            call.resolve()
            return
        }

        Thread({
            var record: AudioRecord? = null
            try {
                getOrCreateRecognizer()
                val minimumBufferSize = AudioRecord.getMinBufferSize(
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT
                )
                if (minimumBufferSize <= 0) {
                    throw IllegalStateException("Unable to configure the microphone")
                }
                val activeRecord = AudioRecord(
                    MediaRecorder.AudioSource.MIC,
                    SAMPLE_RATE,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minimumBufferSize * 2, SAMPLE_RATE * 2)
                )
                record = activeRecord
                if (activeRecord.state != AudioRecord.STATE_INITIALIZED) {
                    throw IllegalStateException("Unable to initialize the microphone")
                }

                synchronized(stateLock) {
                    audioBuffer.clear()
                    hasSpeech = false
                    lastVoiceAt = 0L
                    lastTranscript = ""
                    decodedSampleCount = 0L
                }
                activeRecord.startRecording()
                audioRecord = activeRecord
                isRecording = true
                captureThread =
                    Thread({ captureAudio(activeRecord) }, "SherpaAsrCapture").also { it.start() }
                decodingThread = Thread({ decodeAudio() }, "SherpaAsrDecode").also { it.start() }
                call.resolve()
            } catch (error: Exception) {
                record?.release()
                isRecording = false
                call.reject(error.message ?: "Failed to start microphone capture", error)
            }
        }, "SherpaAsrStart").start()
    }

    private fun captureAudio(record: AudioRecord) {
        val pcm = ShortArray(1024)
        try {
            while (isRecording) {
                val count = record.read(pcm, 0, pcm.size)
                if (count < 0) {
                    throw IllegalStateException("Microphone read failed: $count")
                }
                if (count == 0) continue

                val samples = FloatArray(count)
                var energy = 0.0
                for (index in 0 until count) {
                    val sample = pcm[index] / 32768.0f
                    samples[index] = sample
                    energy += sample * sample
                }
                audioBuffer.append(samples)

                val rms = sqrt(energy / count)
                if (rms >= SILENCE_RMS_THRESHOLD) {
                    synchronized(stateLock) {
                        hasSpeech = true
                        lastVoiceAt = SystemClock.elapsedRealtime()
                    }
                }
            }
        } catch (error: Exception) {
            if (isRecording) {
                isRecording = false
                notifyError(error)
            }
        }
    }

    private fun decodeAudio() {
        while (isRecording) {
            try {
                Thread.sleep(DECODE_INTERVAL_MS)
            } catch (_: InterruptedException) {
                return
            }
            if (!isRecording) return

            var endpointText: String? = null
            synchronized(stateLock) {
                if (hasSpeech &&
                    SystemClock.elapsedRealtime() - lastVoiceAt >= ENDPOINT_SILENCE_MS
                ) {
                    endpointText = lastTranscript
                    hasSpeech = false
                    lastTranscript = ""
                    decodedSampleCount = 0L
                    audioBuffer.clear()
                }
            }
            endpointText?.takeIf { it.isNotBlank() }?.let { notifyResult(it, true) }

            val snapshot = audioBuffer.snapshot()
            val shouldDecode = synchronized(stateLock) {
                hasSpeech && snapshot.sampleCount > decodedSampleCount
            }
            if (!shouldDecode) continue

            try {
                val activeRecognizer = recognizer
                    ?: throw IllegalStateException("sherpa-onnx is not initialized")
                val stream = activeRecognizer.createStream()
                val text = try {
                    stream.acceptWaveform(snapshot.samples, SAMPLE_RATE)
                    activeRecognizer.decode(stream)
                    activeRecognizer.getResult(stream).text.trim()
                } finally {
                    stream.release()
                }

                var changed = false
                synchronized(stateLock) {
                    decodedSampleCount = snapshot.sampleCount
                    if (text != lastTranscript) {
                        lastTranscript = text
                        changed = text.isNotBlank()
                    }
                }
                if (changed && isRecording) notifyResult(text, false)
            } catch (error: Exception) {
                isRecording = false
                notifyError(error)
            }
        }
    }

    private fun stopRecording() {
        isRecording = false
        val record = audioRecord
        try {
            record?.stop()
        } catch (_: IllegalStateException) {
            // The recorder may already have stopped after a capture error.
        }
        captureThread?.takeIf { it !== Thread.currentThread() }?.join()
        decodingThread?.takeIf { it !== Thread.currentThread() }?.join()
        record?.release()
        audioRecord = null
        captureThread = null
        decodingThread = null

        val finalText = synchronized(stateLock) { lastTranscript }
        if (finalText.isNotBlank()) notifyResult(finalText, true)

        synchronized(this) {
            recognizer?.release()
            recognizer = null
        }
    }

    private fun getOrCreateRecognizer(): OfflineRecognizer {
        recognizer?.let { return it }
        synchronized(this) {
            recognizer?.let { return it }
            val config = OfflineRecognizerConfig(
                featConfig = FeatureConfig(sampleRate = SAMPLE_RATE, featureDim = 80),
                modelConfig = OfflineModelConfig(
                    zipformerCtc = OfflineZipformerCtcModelConfig(
                        model = MODEL_ASSET_PATH
                    ),
                    tokens = TOKENS_ASSET_PATH,
                    numThreads = 2,
                    modelType = "zipformer_ctc"
                )
            )
            return OfflineRecognizer(assetManager = context.assets, config = config)
                .also { recognizer = it }
        }
    }

    private fun notifyResult(transcript: String, isFinal: Boolean) {
        val result = JSObject()
        result.put("transcript", transcript)
        result.put("isFinal", isFinal)
        notifyListeners("onResult", result)
    }

    private fun notifyError(error: Exception) {
        val result = JSObject()
        result.put("message", error.message ?: "sherpa-onnx recognition failed")
        notifyListeners("onError", result)
    }

    override fun handleOnDestroy() {
        stopRecording()
        super.handleOnDestroy()
    }

    private data class AudioSnapshot(val samples: FloatArray, val sampleCount: Long)

    private class RollingAudioBuffer(private val capacity: Int) {
        private val samples = FloatArray(capacity)
        private var nextIndex = 0
        private var size = 0
        private var totalSamples = 0L

        @Synchronized
        fun append(chunk: FloatArray) {
            for (sample in chunk) {
                samples[nextIndex] = sample
                nextIndex = (nextIndex + 1) % capacity
                if (size < capacity) size++
                totalSamples++
            }
        }

        @Synchronized
        fun snapshot(): AudioSnapshot {
            val result = FloatArray(size)
            val firstIndex = (nextIndex - size + capacity) % capacity
            for (index in 0 until size) {
                result[index] = samples[(firstIndex + index) % capacity]
            }
            return AudioSnapshot(result, totalSamples)
        }

        @Synchronized
        fun clear() {
            nextIndex = 0
            size = 0
            totalSamples = 0L
        }
    }

    private companion object {
        const val SAMPLE_RATE = 16_000
        const val MAX_BUFFER_SECONDS = 10
        const val DECODE_INTERVAL_MS = 250L
        const val ENDPOINT_SILENCE_MS = 1_000L
        const val SILENCE_RMS_THRESHOLD = 0.01
        const val MODEL_ASSET_PATH = "public/models/quran-asr-small/model.int8.onnx"
        const val TOKENS_ASSET_PATH = "public/models/quran-asr-small/tokens.txt"
    }
}
