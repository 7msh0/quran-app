import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { fetchSurahList } from '../api'
import ThemeToggle from '../components/ThemeToggle'
import { downloadAllAudio } from '../offline/audioCache'
import type { Surah } from '../types'

function toArabicNum(n: number): string {
  return String(n).replace(/\d/g, (d) => '٠١٢٣٤٥٦٧٨٩'[+d])
}

function normalizeArabic(s: string): string {
  return s
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[إأآٱا]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

function revelationLabel(type: string): string {
  return type === 'Meccan' ? 'مكية' : 'مدنية'
}

const MODE_TITLES: Record<string, string> = {
  listen: 'الاستماع',
  read: 'القراءة',
  track: 'التتبع الصوتي',
  tasmee: 'التسميع',
}

type AudioDownloadStatus = 'idle' | 'downloading' | 'paused' | 'done' | 'error'

interface AudioDownloadState {
  status: AudioDownloadStatus
  done: number
  total: number
  failed: number
  error: string | null
}

export default function SurahList() {
  const { mode = 'listen' } = useParams()
  const [surahs, setSurahs] = useState<Surah[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [audioDownload, setAudioDownload] = useState<AudioDownloadState>({
    status: 'idle',
    done: 0,
    total: 0,
    failed: 0,
    error: null,
  })
  const pauseRef = useRef(false)
  const cancelRef = useRef(false)
  const downloadActiveRef = useRef(false)

  useEffect(() => {
    fetchSurahList()
      .then(setSurahs)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    cancelRef.current = false
    return () => {
      cancelRef.current = true
      pauseRef.current = false
    }
  }, [])

  const startAudioDownload = async () => {
    if (downloadActiveRef.current) return
    downloadActiveRef.current = true
    cancelRef.current = false
    pauseRef.current = false
    setAudioDownload({
      status: 'downloading',
      done: 0,
      total: 0,
      failed: 0,
      error: null,
    })
    try {
      const result = await downloadAllAudio({
        onProgress: (done, total, failed) => {
          if (cancelRef.current) return
          setAudioDownload((current) => ({ ...current, done, total, failed }))
        },
        shouldPause: () => pauseRef.current,
        shouldCancel: () => cancelRef.current,
      })
      if (cancelRef.current) return
      setAudioDownload({ ...result, status: 'done', error: null })
    } catch (downloadError) {
      if (cancelRef.current) return
      setAudioDownload((current) => ({
        ...current,
        status: 'error',
        error: downloadError instanceof Error ? downloadError.message : String(downloadError),
      }))
    } finally {
      downloadActiveRef.current = false
    }
  }

  const handleDownloadAudio = () => {
    if (audioDownload.status === 'downloading') {
      pauseRef.current = true
      setAudioDownload((current) => ({ ...current, status: 'paused' }))
    } else if (audioDownload.status === 'paused') {
      pauseRef.current = false
      setAudioDownload((current) => ({ ...current, status: 'downloading' }))
    } else {
      void startAudioDownload()
    }
  }

  const filtered = useMemo(() => {
    if (!query.trim()) return surahs
    const q = normalizeArabic(query)
    return surahs.filter((s) => {
      const nameNorm = normalizeArabic(s.name)
      return (
        nameNorm.includes(q) ||
        s.englishName.toLowerCase().includes(query.trim().toLowerCase()) ||
        String(s.number) === query.trim() ||
        toArabicNum(s.number) === query.trim()
      )
    })
  }, [surahs, query])

  const isSearching = query.trim().length > 0
  const meta = MODE_TITLES[mode] || MODE_TITLES.listen
  const audioPercentage =
    audioDownload.total === 0
      ? 0
      : Math.min(100, Math.floor((audioDownload.done / audioDownload.total) * 100))
  const audioDownloadSucceeded =
    audioDownload.status === 'done' &&
    audioDownload.failed === 0 &&
    audioDownload.done === audioDownload.total
  const audioButtonLabel =
    audioDownload.status === 'downloading'
      ? 'إيقاف مؤقت'
      : audioDownload.status === 'paused'
        ? 'متابعة التحميل'
        : audioDownloadSucceeded
          ? 'تم تحميل الصوت بنجاح'
          : audioDownload.status === 'done' && audioDownload.failed > 0
            ? `تعذر تحميل بعض الملفات (${toArabicNum(audioDownload.failed)}) — اضغط للمتابعة`
            : audioDownload.status === 'done'
              ? 'متابعة التحميل'
              : audioDownload.status === 'error'
                ? 'إعادة المحاولة'
                : 'تحميل الصوت'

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
          <button
            onClick={() => window.location.reload()}
            className="px-5 py-2.5 bg-accent text-accent-fg rounded-lg text-sm font-bold hover:opacity-90 transition"
          >
            إعادة المحاولة
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-bg">
      <header className="sticky top-0 z-10 bg-bg/95 backdrop-blur border-b border-border">
        <div className="max-w-2xl mx-auto px-4">
          <div className="h-14 flex items-center justify-between">
            <Link
              to="/"
              className="flex items-center gap-1 text-accent text-sm font-bold px-2 py-1.5 rounded-lg hover:bg-surface-2 transition"
            >
              <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
              </svg>
              <span>القائمة</span>
            </Link>
            <div className="text-center">
              <div className="text-fg font-bold text-base">{meta}</div>
            </div>
            <ThemeToggle />
          </div>
          <div className="pb-3">
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="ابحث عن سورة..."
              className="w-full bg-surface border border-border rounded-xl px-4 py-2.5 text-sm text-fg placeholder:text-muted focus:outline-none focus:border-accent/50 transition"
            />
            {Capacitor.isNativePlatform() && (
              <button
                type="button"
                onClick={handleDownloadAudio}
                disabled={
                  surahs.length === 0 ||
                  audioDownloadSucceeded
                }
                className="mt-2 px-4 py-2 rounded-lg bg-accent text-accent-fg text-sm font-bold hover:opacity-90 disabled:opacity-50 transition"
              >
                {audioButtonLabel}
              </button>
            )}
            {Capacitor.isNativePlatform() && audioDownload.total > 0 && (
              <div className="mt-2" aria-live="polite">
                <div
                  className="h-1.5 bg-surface-2 rounded-full overflow-hidden"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={audioPercentage}
                >
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${audioPercentage}%` }}
                  />
                </div>
                <p className="text-xs text-muted mt-1">
                  {audioDownload.status === 'paused' ? 'متوقف مؤقتاً — ' : 'جار التحميل… '}
                  {toArabicNum(audioPercentage)}% ({toArabicNum(audioDownload.done)}/
                  {toArabicNum(audioDownload.total)})
                </p>
              </div>
            )}
            {audioDownload.status === 'error' && (
              <p className="text-xs text-muted mt-2" role="alert">
                تعذر تحميل الصوت: {audioDownload.error}
              </p>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 pt-5 pb-10">
        {mode === 'listen' && !query && (
          <Link
            to="/surah/listen/1?continuous=true"
            className="flex items-center gap-4 p-5 rounded-2xl bg-accent text-accent-fg mb-6 hover:opacity-95 transition opacity-0 animate-[fadeUp_0.4s_ease-out_forwards]"
          >
            <div className="w-12 h-12 rounded-full bg-accent-fg/20 flex items-center justify-center flex-shrink-0">
              <svg className="w-6 h-6 mr-0.5" fill="currentColor" viewBox="0 0 24 24">
                <path d="M8 5v14l11-7z" />
              </svg>
            </div>
            <div className="flex-1">
              <div className="font-bold text-lg leading-tight">استمع للقرآن كاملاً</div>
              <div className="text-sm opacity-80 mt-0.5">من سورة الفاتحة إلى سورة الناس</div>
            </div>
          </Link>
        )}

        {filtered.length === 0 ? (
          <div className="text-center text-muted py-16 text-sm">لا توجد نتائج</div>
        ) : (
          <ul className="space-y-2">
            {filtered.map((s, i) => (
              <li
                key={s.number}
                style={
                  isSearching
                    ? undefined
                    : { animationDelay: `${Math.min(i * 25, 500)}ms` }
                }
                className={
                  isSearching ? '' : 'opacity-0 animate-[fadeUp_0.4s_ease-out_forwards]'
                }
              >
                <Link
                  to={`/surah/${mode}/${s.number}`}
                  className="group flex items-center gap-4 p-4 rounded-xl bg-surface border border-border hover:border-accent/50 hover:bg-surface-2 transition-all"
                >
                  <div className="w-11 h-11 flex-shrink-0 rounded-full bg-accent/10 border border-accent/25 flex items-center justify-center">
                    <span className="text-accent font-bold text-sm">{toArabicNum(s.number)}</span>
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="quran-text text-2xl text-fg leading-tight">{s.name}</div>
                    <div className="flex items-center gap-1.5 text-xs text-muted mt-1">
                      <span>{toArabicNum(s.numberOfAyahs)} آية</span>
                      <span>·</span>
                      <span>{revelationLabel(s.revelationType)}</span>
                    </div>
                  </div>
                  <svg
                    className="w-4 h-4 text-muted group-hover:text-accent group-hover:-translate-x-1 transition-all flex-shrink-0"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={2.5}
                  >
                    <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                  </svg>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </main>
    </div>
  )
}