import { useEffect, useMemo, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Capacitor } from '@capacitor/core'
import { fetchSurahList } from '../api'
import ThemeToggle from '../components/ThemeToggle'
import { downloadAllAudio, isAudioCached, type AudioDownloadProgress } from '../offline/audioCache'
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

export default function SurahList() {
  const { mode = 'listen' } = useParams()
  const [surahs, setSurahs] = useState<Surah[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [audioDownloadStatus, setAudioDownloadStatus] = useState<'idle' | 'downloading' | 'complete'>('idle')
  const [audioProgress, setAudioProgress] = useState<AudioDownloadProgress>({
    current: 0,
    total: 0,
    percentage: 0,
  })
  const [audioDownloadError, setAudioDownloadError] = useState<string | null>(null)

  useEffect(() => {
    fetchSurahList()
      .then(setSurahs)
      .catch((e) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])

  useEffect(() => {
    let cancelled = false
    isAudioCached(1, 1)
      .then((cached) => {
        if (cancelled) return
        setAudioDownloadStatus(cached ? 'complete' : 'idle')
      })
      .catch(() => {
        if (!cancelled) setAudioDownloadError('تعذر التحقق من ملفات الصوت المحفوظة.')
      })
    return () => { cancelled = true }
  }, [])

  const handleDownloadAudio = async () => {
    setAudioDownloadError(null)
    setAudioDownloadStatus('downloading')
    setAudioProgress({ current: 0, total: 0, percentage: 0 })
    try {
      await downloadAllAudio(surahs, setAudioProgress)
      setAudioDownloadStatus('complete')
    } catch {
      setAudioDownloadStatus('idle')
      setAudioDownloadError('تعذر تحميل الصوت. تحقق من الاتصال وحاول مرة أخرى.')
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
                disabled={audioDownloadStatus === 'downloading' || surahs.length === 0}
                className="mt-2 px-4 py-2 rounded-lg bg-accent text-accent-fg text-sm font-bold hover:opacity-90 disabled:opacity-50 transition"
              >
                {audioDownloadStatus === 'complete' ? 'إعادة التحميل' : 'تحميل الصوت'}
              </button>
            )}
            {audioDownloadStatus === 'downloading' && (
              <div className="mt-2" aria-live="polite">
                <div
                  className="h-1.5 bg-border rounded-full overflow-hidden"
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={audioProgress.percentage}
                >
                  <div
                    className="h-full bg-accent transition-all"
                    style={{ width: `${audioProgress.percentage}%` }}
                  />
                </div>
                <p className="text-xs text-muted mt-1">
                  جاري تحميل الصوت... {audioProgress.percentage}%
                </p>
                <p className="text-xs text-muted">
                  تم تحميل {audioProgress.current} من {audioProgress.total} آية
                </p>
              </div>
            )}
            {audioDownloadStatus === 'complete' && (
              <p className="text-xs text-muted mt-2" aria-live="polite">
                تم تحميل الصوت بنجاح
              </p>
            )}
            {audioDownloadError && (
              <p className="text-xs text-muted mt-2" role="alert">
                {audioDownloadError}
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