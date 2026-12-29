import { memo, useEffect, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { fetchSurah } from '../api'
import ThemeToggle from '../components/ThemeToggle'
import { ensureAudio } from '../offline/audioCache'
import {
  createRecognition,
  OfflineModelLoadError,
  RecognitionUnsupportedError,
  type RecognitionSession,
} from '../speech/recognition'
import type { SurahDetail } from '../types'

function toArabicNum(n: number): string {
  return String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d])
}

function normalizeWord(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[ٱإأآا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
}

function similarity(a: string, b: string): number {
  if (!a || !b) return 0
  if (a === b) return 1
  if (a.includes(b) || b.includes(a)) return 0.9
  const shorter = a.length < b.length ? a : b
  const longer = a.length < b.length ? b : a
  let hits = 0
  for (const ch of shorter) if (longer.includes(ch)) hits++
  return hits / longer.length
}

const MODE_TITLES: Record<string, string> = {
  listen: 'الاستماع',
  read: 'القراءة',
  track: 'التتبع الصوتي',
  tasmee: 'التسميع',
}

type TrackStatus = 'idle' | 'loading' | 'listening' | 'unsupported' | 'denied' | 'model-error' | 'error'

const TRACK_ERRORS: Record<string, string> = {
  unsupported: 'هذا الجهاز لا يدعم تسجيل الصوت عبر التطبيق.',
  denied: 'تم رفض الوصول إلى الميكروفون. اسمح بالوصول من إعدادات المتصفح.',
  'model-error': 'تعذر تحميل نموذج التعرف الصوتي دون اتصال. تحقق من ملفات التطبيق وحاول مرة أخرى.',
  error: 'حدث خطأ في التعرف على الصوت. حاول مرة أخرى.',
}

const RecogDebugOverlay = memo(function RecogDebugOverlay() {
  const [lines, setLines] = useState<string[]>(() => window.__recogDebug?.slice(-15) ?? [])
  const [visible, setVisible] = useState(true)

  useEffect(() => {
    if (!visible) return
    const refresh = () => setLines(window.__recogDebug?.slice(-15) ?? [])
    refresh()
    const interval = window.setInterval(refresh, 500)
    return () => window.clearInterval(interval)
  }, [visible])

  if (!visible) return null

  return (
    <div
      className="fixed bottom-2 left-2 right-2 z-50 max-h-40 overflow-auto rounded bg-black/80 p-2 text-white text-[10px] font-mono"
      dir="ltr"
    >
      <button
        type="button"
        onClick={() => setVisible(false)}
        className="float-right ml-2"
        aria-label="إخفاء"
      >
        ×
      </button>
      <div className="whitespace-pre-wrap break-words">{lines.join('\n')}</div>
    </div>
  )
})

export default function SurahReader() {
  const { mode = 'listen', number } = useParams()
  const [searchParams] = useSearchParams()
  const continuousMode = mode === 'listen' && searchParams.get('continuous') === 'true'

  const [overrideSurahNum, setOverrideSurahNum] = useState<number | null>(null)
  const displaySurahNum = overrideSurahNum ?? (Number(number) || 1)

  const [surah, setSurah] = useState<SurahDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [currentAyah, setCurrentAyah] = useState<number | null>(null)
  const [revealedAyahs, setRevealedAyahs] = useState<Set<number>>(new Set())
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)

  // Tracking state
  const [matchCount, setMatchCount] = useState(0)
  const [trackStatus, setTrackStatus] = useState<TrackStatus>('idle')
  const [lastTranscript, setLastTranscript] = useState('')
  const [audioError, setAudioError] = useState<string | null>(null)
  const recognitionRef = useRef<RecognitionSession | null>(null)
  const isTrackingRef = useRef(false)
  const switchingRef = useRef(false)
  const currentAyahRef = useRef<number | null>(null)
  const pauseTimerRef = useRef<number | null>(null)
  const matchCountRef = useRef(0)

  const audioRef = useRef<HTMLAudioElement | null>(null)
  const prefetchRef = useRef<HTMLAudioElement | null>(null)

  useEffect(() => {
    setOverrideSurahNum(null)
  }, [number])

  // Load surah
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    setCurrentAyah(null)
    setRevealedAyahs(new Set())
    setIsPlaying(false)
    setProgress(0)
    setMatchCount(0)
    setLastTranscript('')
    audioRef.current?.pause()

    fetchSurah(displaySurahNum)
      .then((data) => {
        if (cancelled) return
        setSurah(data)
        if (continuousMode) {
          setCurrentAyah(data.ayahs[0].numberInSurah)
          setIsPlaying(true)
        }
      })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false))

    return () => { cancelled = true }
  }, [displaySurahNum, continuousMode])

  // Sync ref
  useEffect(() => {
    currentAyahRef.current = currentAyah
  }, [currentAyah])

  // Auto-scroll to current ayah
  useEffect(() => {
    if (currentAyah === null) return
    document
      .getElementById(`ayah-${currentAyah}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [currentAyah])

  // Audio playback (listen mode)
  useEffect(() => {
    if (mode !== 'listen' || !surah || currentAyah === null || !isPlaying) return
    const ayah = surah.ayahs.find((a) => a.numberInSurah === currentAyah)
    if (!ayah?.audio || !audioRef.current) return
    const remoteAudioUrl = ayah.audio

    let cancelled = false
    audioRef.current.pause()
    setAudioError(null)
    const loadAndPlay = async () => {
      try {
        const audioUrl = await ensureAudio(remoteAudioUrl, surah.number, ayah.numberInSurah)
        if (cancelled || !audioRef.current) return
        if (audioRef.current.src !== audioUrl) audioRef.current.src = audioUrl
        await audioRef.current.play()
      } catch {
        if (!cancelled) {
          setAudioError('تعذر تحميل الصوت. تحقق من الاتصال أو حمّل الصوت من قائمة السور.')
        }
      }
    }
    void loadAndPlay()
    return () => { cancelled = true }
  }, [currentAyah, surah, isPlaying, mode])

  // Prefetch next ayah
  useEffect(() => {
    if (mode !== 'listen' || !surah || currentAyah === null) return
    const next = surah.ayahs.find((a) => a.numberInSurah === currentAyah + 1)
    if (!next?.audio) return
    if (prefetchRef.current) prefetchRef.current.src = ''
    const pre = new Audio()
    pre.preload = 'auto'
    pre.src = next.audio
    pre.load()
    prefetchRef.current = pre
  }, [currentAyah, surah, mode])

  // Cleanup
  useEffect(() => {
    return () => {
      audioRef.current?.pause()
      if (prefetchRef.current) prefetchRef.current.src = ''
      isTrackingRef.current = false
      recognitionRef.current?.stop?.()
      if (pauseTimerRef.current) {
        window.clearTimeout(pauseTimerRef.current)
        pauseTimerRef.current = null
      }
    }
  }, [])

  // ------ Audio controls (listen mode) ------
  const playFrom = (n: number) => {
    if (mode !== 'listen') return
    if (currentAyah === n && isPlaying) {
      audioRef.current?.pause()
      setIsPlaying(false)
      return
    }
    setCurrentAyah(n)
    setIsPlaying(true)
  }

  const handlePlayPause = () => {
    if (mode !== 'listen' || !surah) return
    if (isPlaying) {
      audioRef.current?.pause()
      setIsPlaying(false)
    } else {
      if (currentAyah === null) setCurrentAyah(surah.ayahs[0].numberInSurah)
      setIsPlaying(true)
    }
  }

  const stop = () => {
    audioRef.current?.pause()
    if (audioRef.current) audioRef.current.currentTime = 0
    setIsPlaying(false)
    setCurrentAyah(null)
    setProgress(0)
  }

  const goNextAudio = () => {
    if (!surah || currentAyah === null) return
    if (currentAyah < surah.numberOfAyahs) {
      setCurrentAyah(currentAyah + 1)
      setIsPlaying(true)
    } else if (continuousMode && displaySurahNum < 114) {
      const nextNum = displaySurahNum + 1
      window.history.replaceState(null, '', `/surah/listen/${nextNum}?continuous=true`)
      setOverrideSurahNum(nextNum)
    }
  }

  const goPrevAudio = () => {
    if (!surah || currentAyah === null) return
    if (currentAyah > 1) {
      setCurrentAyah(currentAyah - 1)
      setIsPlaying(true)
    }
  }

  const onEnded = () => {
    if (!surah || currentAyah === null) return
    const n = currentAyah + 1
    if (n <= surah.numberOfAyahs) setCurrentAyah(n)
    else if (continuousMode && displaySurahNum < 114) {
      const nextNum = displaySurahNum + 1
      window.history.replaceState(null, '', `/surah/listen/${nextNum}?continuous=true`)
      setOverrideSurahNum(nextNum)
    } else {
      setIsPlaying(false)
      setCurrentAyah(null)
    }
  }

  const handleTimeUpdate = () => {
    const el = audioRef.current
    if (!el || !el.duration || !isFinite(el.duration)) return
    setProgress((el.currentTime / el.duration) * 100)
  }

  // ------ Tracking (per-ayah session) ------
  const startTrackingForAyah = (ayahNum: number) => {
    recognitionRef.current?.stop()
    if (!navigator.mediaDevices?.getUserMedia) {
      setTrackStatus('unsupported')
      return
    }

    setTrackStatus('loading')
    let recognition: RecognitionSession
    const handleRecognitionError = (error: unknown) => {
      if (recognitionRef.current !== recognition) return
      recognitionRef.current = null
      isTrackingRef.current = false
      if (error instanceof OfflineModelLoadError) {
        setTrackStatus('model-error')
      } else if (error instanceof RecognitionUnsupportedError) {
        setTrackStatus('unsupported')
      } else if (
        error instanceof DOMException &&
        (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      ) {
        setTrackStatus('denied')
      } else {
        setTrackStatus('error')
      }
    }
    recognition = createRecognition(
      ({ transcript, isFinal }) => {
        if (!isFinal || !isTrackingRef.current) return
        if (currentAyahRef.current !== ayahNum) return
        if (transcript.trim()) handleTranscriptForAyah(transcript, ayahNum)
      },
      handleRecognitionError,
    )
    recognitionRef.current = recognition
    void recognition.start().then(() => {
      if (recognitionRef.current === recognition && isTrackingRef.current) {
        setTrackStatus('listening')
      }
    }).catch(handleRecognitionError)
  }

  const handleTranscriptForAyah = (transcript: string, ayahNum: number) => {
    if (!surah) return
    const ayah = surah.ayahs.find((a) => a.numberInSurah === ayahNum)
    if (!ayah) return

    const ayahWords = ayah.text.split(/\s+/).map(normalizeWord).filter(Boolean)
    const spokenWords = transcript.split(/\s+/).map(normalizeWord).filter(Boolean)

    setLastTranscript(spokenWords.join(' ').slice(-50))

    const LOOKAHEAD = 15
    const THRESHOLD = 0.55

    let matched = 0
    let searchFrom = 0
    for (let i = 0; i < ayahWords.length; i++) {
      let found = false
      const maxLookahead = Math.min(spokenWords.length, searchFrom + LOOKAHEAD)
      for (let j = searchFrom; j < maxLookahead; j++) {
        if (similarity(spokenWords[j], ayahWords[i]) >= THRESHOLD) {
          matched = i + 1
          searchFrom = j + 1
          found = true
          break
        }
      }
      if (!found) break
    }

    setMatchCount(matched)
    matchCountRef.current = matched

    if (matched >= ayahWords.length && ayahWords.length > 0) {
      const targetAyah = ayahNum
      if (pauseTimerRef.current) {
        window.clearTimeout(pauseTimerRef.current)
        pauseTimerRef.current = null
      }
      if (mode === 'tasmee') {
        setRevealedAyahs((previous) => new Set(previous).add(ayahNum))
        setTimeout(() => {
          if (!isTrackingRef.current) return
          if (currentAyahRef.current !== targetAyah) return

          const next = targetAyah + 1
          if (next <= surah.numberOfAyahs) {
            switchTrackAyah(next)
          } else {
            stopTracking()
          }
        }, 1500)
        return
      }
      setTimeout(() => {
        if (!isTrackingRef.current) return
        if (currentAyahRef.current !== targetAyah) return

        const next = targetAyah + 1
        if (next <= surah.numberOfAyahs) {
          switchingRef.current = true
          recognitionRef.current?.stop?.()
          recognitionRef.current = null
          currentAyahRef.current = next
          setCurrentAyah(next)
          setMatchCount(0)
          matchCountRef.current = 0
          setLastTranscript('')

          setTimeout(() => {
            switchingRef.current = false
            if (isTrackingRef.current) {
              startTrackingForAyah(next)
            }
          }, 250)
        } else {
          stopTracking()
        }
      }, 800)
    } else {
      if (pauseTimerRef.current) {
        window.clearTimeout(pauseTimerRef.current)
      }
      pauseTimerRef.current = window.setTimeout(() => {
        pauseTimerRef.current = null
        if (!isTrackingRef.current) return
        if (switchingRef.current) return
        if (currentAyahRef.current !== ayahNum) return
        if (matchCountRef.current > 0) {
          switchTrackAyah(ayahNum)
        }
      }, 1000)
    }
  }

  const startTracking = () => {
    if (!surah) return
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current)
      pauseTimerRef.current = null
    }
    isTrackingRef.current = true
    const startAyah = currentAyah ?? surah.ayahs[0].numberInSurah
    currentAyahRef.current = startAyah
    setCurrentAyah(startAyah)
    setMatchCount(0)
    matchCountRef.current = 0
    setLastTranscript('')
    startTrackingForAyah(startAyah)
  }

  const stopTracking = () => {
    isTrackingRef.current = false
    switchingRef.current = false
    recognitionRef.current?.stop?.()
    recognitionRef.current = null
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current)
      pauseTimerRef.current = null
    }
    setTrackStatus('idle')
    setLastTranscript('')
    setMatchCount(0)
    matchCountRef.current = 0
  }

  const switchTrackAyah = (newAyah: number) => {
    if (!surah) return
    if (pauseTimerRef.current) {
      window.clearTimeout(pauseTimerRef.current)
      pauseTimerRef.current = null
    }
    switchingRef.current = true
    recognitionRef.current?.stop?.()
    recognitionRef.current = null
    currentAyahRef.current = newAyah
    setCurrentAyah(newAyah)
    setMatchCount(0)
    matchCountRef.current = 0
    setLastTranscript('')

    if (isTrackingRef.current) {
      setTimeout(() => {
        switchingRef.current = false
        if (isTrackingRef.current) {
          startTrackingForAyah(newAyah)
        }
      }, 250)
    } else {
      switchingRef.current = false
    }
  }

  const trackNext = () => {
    if (!surah || currentAyah === null) return
    if (currentAyah < surah.numberOfAyahs) {
      switchTrackAyah(currentAyah + 1)
    }
  }

  const trackPrev = () => {
    if (!surah || currentAyah === null) return
    if (currentAyah > 1) {
      switchTrackAyah(currentAyah - 1)
    }
  }

  const resetCurrentAyah = () => {
    if (!surah || currentAyah === null) return
    switchTrackAyah(currentAyah)
  }

  // ------ Render helpers ------
  const renderAyahText = (ayah: any) => {
    if (mode === 'tasmee') {
      if (revealedAyahs.has(ayah.numberInSurah)) return ayah.text
      if (currentAyah === ayah.numberInSurah) {
        return <span className="text-muted text-base">اقرأ الآية الآن...</span>
      }
      return <span className="text-muted/40">•••</span>
    }
    if (mode === 'track' && currentAyah === ayah.numberInSurah) {
      const words = ayah.text.split(/\s+/)
      return (
        <>
          {words.map((w: string, i: number) => (
            <span
              key={i}
              className={`transition-colors duration-200 ${
                i < matchCount ? 'text-accent' : 'text-fg'
              }`}
            >
              {w}{' '}
            </span>
          ))}
        </>
      )
    }
    return ayah.text
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <div className="text-muted text-sm">جارٍ التحميل...</div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center p-6">
        <div className="text-center max-w-sm">
          <p className="text-fg font-bold mb-2">تعذر التحميل</p>
          <p className="text-muted text-sm mb-6">{error}</p>
          <Link
            to={`/list/${mode}`}
            className="inline-block px-5 py-2.5 bg-accent text-accent-fg rounded-lg text-sm font-bold hover:opacity-90 transition"
          >
            رجوع
          </Link>
        </div>
      </div>
    )
  }

  if (!surah) return null

  const hasBottomBar = mode === 'listen' || mode === 'track' || mode === 'tasmee'
  const canGoPrev = currentAyah !== null && currentAyah > 1
  const canGoNext =
    currentAyah !== null &&
    (currentAyah < surah.numberOfAyahs || (continuousMode && displaySurahNum < 114))

  return (
    <div className={`min-h-screen bg-bg ${hasBottomBar ? 'pb-40' : 'pb-10'}`}>
      <header className="sticky top-0 z-10 bg-bg/95 backdrop-blur border-b border-border">
        <div className="max-w-2xl mx-auto px-4 h-16 flex items-center justify-between gap-2">
          <Link
            to={`/list/${mode}`}
            className="flex items-center gap-1 text-accent text-sm font-bold px-2 py-1.5 rounded-lg hover:bg-surface-2 transition flex-shrink-0"
          >
            <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
            </svg>
            <span>رجوع</span>
          </Link>
          <div className="text-center min-w-0 flex-1 overflow-hidden">
            <div className="quran-text text-lg text-fg leading-tight truncate">{surah.name}</div>
            <div className="text-[11px] text-muted mt-0.5 whitespace-nowrap overflow-hidden text-ellipsis">
              <span>{toArabicNum(surah.numberOfAyahs)} آية</span>
              <span className="mx-1 opacity-40">·</span>
              <span className="text-accent">{MODE_TITLES[mode]}</span>
              {continuousMode && (
                <>
                  <span className="mx-1 opacity-40">·</span>
                  <span className="text-accent font-bold">مستمر</span>
                </>
              )}
            </div>
          </div>
          <div className="flex-shrink-0">
            <ThemeToggle />
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-6">
        {surah.number !== 1 && surah.number !== 9 && (
          <div className="text-center mb-8">
            <p className="quran-text text-2xl text-accent">بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ</p>
          </div>
        )}

        <div className="quran-text text-2xl md:text-3xl text-fg leading-[2.5] text-center">
          {surah.ayahs.map((ayah) => {
            const isCurrent = currentAyah === ayah.numberInSurah
            return (
              <span
                key={ayah.numberInSurah}
                id={`ayah-${ayah.numberInSurah}`}
                onClick={() => {
                  if (mode === 'listen') playFrom(ayah.numberInSurah)
                  else if (mode === 'track' || mode === 'tasmee') switchTrackAyah(ayah.numberInSurah)
                }}
                className={`inline-block mb-5 rounded-lg transition-all duration-300 ${
                  isCurrent
                    ? 'bg-accent/10 -mx-2 px-2 py-1'
                    : mode === 'listen' || mode === 'track' || mode === 'tasmee'
                    ? 'cursor-pointer hover:bg-accent/5'
                    : ''
                }`}
              >
                {renderAyahText(ayah)}
                <span
                  className={`inline-flex items-center justify-center w-8 h-8 mx-1.5 align-middle rounded-full border text-sm font-bold transition ${
                    isCurrent
                      ? 'bg-accent text-accent-fg border-accent'
                      : 'border-accent/40 text-accent'
                  }`}
                >
                  {toArabicNum(ayah.numberInSurah)}
                </span>
              </span>
            )
          })}
        </div>
      </main>

      {mode === 'listen' && (
        <>
          <div className="fixed bottom-0 left-0 right-0 z-20 bg-bg/95 backdrop-blur border-t border-border">
            <div className="max-w-2xl mx-auto px-4 py-3">
              <div className="h-0.5 bg-border rounded-full overflow-hidden mb-3">
                <div className="h-full bg-accent transition-all duration-300" style={{ width: `${progress}%` }} />
              </div>
              <div className="flex items-center justify-center gap-3">
                <button
                  onClick={goPrevAudio}
                  disabled={!canGoPrev}
                  className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-surface-2 disabled:opacity-25 disabled:cursor-not-allowed transition text-fg"
                  aria-label="السابق"
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                  </svg>
                </button>
                <button
                  onClick={handlePlayPause}
                  className="w-14 h-14 flex items-center justify-center rounded-full bg-accent text-accent-fg hover:opacity-90 transition"
                  aria-label={isPlaying ? 'إيقاف مؤقت' : 'تشغيل'}
                >
                  {isPlaying ? (
                    <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24">
                      <rect x="6" y="5" width="4" height="14" />
                      <rect x="14" y="5" width="4" height="14" />
                    </svg>
                  ) : (
                    <svg className="w-6 h-6 mr-0.5" fill="currentColor" viewBox="0 0 24 24">
                      <path d="M8 5v14l11-7z" />
                    </svg>
                  )}
                </button>
                <button
                  onClick={goNextAudio}
                  disabled={!canGoNext}
                  className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-surface-2 disabled:opacity-25 disabled:cursor-not-allowed transition text-fg"
                  aria-label="التالي"
                >
                  <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
              </div>
              {currentAyah !== null && (
                <div className="flex items-center justify-center gap-3 mt-2 text-xs text-muted">
                  <span>الآية {toArabicNum(currentAyah)} من {toArabicNum(surah.numberOfAyahs)}</span>
                  <button onClick={stop} className="text-accent hover:opacity-70 transition font-bold">
                    إيقاف
                  </button>
                </div>
              )}
              {audioError && (
                <p className="text-center text-xs text-muted mt-2" role="alert">
                  {audioError}
                </p>
              )}
            </div>
          </div>
          <audio ref={audioRef} onEnded={onEnded} onTimeUpdate={handleTimeUpdate} preload="auto" />
        </>
      )}

      {(mode === 'track' || mode === 'tasmee') && (
        <div className="fixed bottom-0 left-0 right-0 z-20 bg-bg/95 backdrop-blur border-t border-border">
          <div className="max-w-2xl mx-auto px-4 py-3">
            {trackStatus !== 'idle' && trackStatus !== 'loading' && trackStatus !== 'listening' && TRACK_ERRORS[trackStatus] && (
              <p className="text-center text-xs text-muted mb-2 px-4">{TRACK_ERRORS[trackStatus]}</p>
            )}

            <div className="flex items-center justify-center gap-3">
              <button
                onClick={trackPrev}
                disabled={!canGoPrev}
                className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-surface-2 disabled:opacity-25 transition text-fg"
                aria-label="السابق"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
              </button>
              <button
                onClick={trackStatus === 'listening' ? stopTracking : startTracking}
                disabled={trackStatus === 'loading'}
                className="w-14 h-14 flex items-center justify-center rounded-full transition bg-accent text-accent-fg hover:opacity-90 disabled:opacity-50"
                aria-label={trackStatus === 'listening' ? 'إيقاف' : 'بدء التتبع'}
              >
                {trackStatus === 'listening' ? (
                  <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24">
                    <rect x="6" y="6" width="12" height="12" rx="2" />
                  </svg>
                ) : (
                  <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <rect x="9" y="2" width="6" height="12" rx="3" />
                    <path d="M5 10a7 7 0 0014 0M12 19v3M8 22h8" />
                  </svg>
                )}
              </button>
              <button
                onClick={trackNext}
                disabled={!canGoNext}
                className="w-11 h-11 flex items-center justify-center rounded-full hover:bg-surface-2 disabled:opacity-25 transition text-fg"
                aria-label="التالي"
              >
                <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </button>
            </div>

            {trackStatus === 'loading' && (
              <p className="text-center text-xs text-muted mt-2">
                جاري تجهيز التعرف الصوتي دون اتصال...
              </p>
            )}
            {trackStatus === 'listening' && (
              <div className="text-center mt-2">
                <div className="flex items-center justify-center gap-3">
                  <p className="text-xs text-accent">
                    يستمع... اقرأ الآية {currentAyah !== null ? toArabicNum(currentAyah) : ''}
                  </p>
                  <button
                    onClick={resetCurrentAyah}
                    className="text-xs text-muted hover:text-accent transition font-bold"
                  >
                    إعادة
                  </button>
                </div>
                {lastTranscript && (
                  <p className="text-[10px] text-muted mt-1 truncate max-w-xs mx-auto" dir="rtl">
                    سمعت: {lastTranscript}
                  </p>
                )}
              </div>
            )}
            {trackStatus === 'idle' && (mode === 'tasmee' || currentAyah !== null) && (
              <p className="text-center text-xs text-muted mt-2">
                {mode === 'tasmee'
                  ? 'اضغط على الميكروفون لبدء التسميع'
                  : 'اضغط على الميكروفون لبدء التتبع'}
              </p>
            )}
          </div>
        </div>
      )}
      {(mode === 'track' || mode === 'tasmee') && <RecogDebugOverlay />}
    </div>
  )
}