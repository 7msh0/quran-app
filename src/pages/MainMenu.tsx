import { Link } from 'react-router-dom'

const MODES = [
  {
    id: 'listen',
    title: 'استماع',
    subtitle: 'استمع لتلاوة القرآن كاملاً',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path d="M3 18v-6a9 9 0 0118 0v6" />
        <path d="M21 19a2 2 0 01-2 2h-1a2 2 0 01-2-2v-3a2 2 0 012-2h3zM3 19a2 2 0 002 2h1a2 2 0 002-2v-3a2 2 0 00-2-2H3z" />
      </svg>
    ),
  },
  {
    id: 'read',
    title: 'قراءة',
    subtitle: 'اقرأ القرآن بهدوء',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <path d="M2 3h6a4 4 0 014 4v14a3 3 0 00-3-3H2z" />
        <path d="M22 3h-6a4 4 0 00-4 4v14a3 3 0 013-3h7z" />
      </svg>
    ),
  },
  {
    id: 'track',
    title: 'تتبع صوتي',
    subtitle: 'اقرأ بصوتك ويتتبع التطبيق تلاوتك',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <rect x="9" y="2" width="6" height="12" rx="3" />
        <path d="M5 10a7 7 0 0014 0M12 19v3M8 22h8" />
      </svg>
    ),
  },
  {
    id: 'tasmee',
    title: 'تسميع',
    subtitle: 'اقرأ من حفظك ثم تحقق من الآية',
    icon: (
      <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.75}>
        <circle cx="12" cy="12" r="9" />
        <path d="M7 8h3a2 2 0 012 2v6a2 2 0 00-2-2H7zM12 10a2 2 0 012-2h2v4" />
        <path d="m14 15 1.5 1.5L19 13" />
      </svg>
    ),
  },
]

export default function MainMenu() {
  return (
    <div className="h-[100dvh] bg-bg flex flex-col overflow-hidden">
      <header className="bg-bg/95 backdrop-blur border-b border-border flex-shrink-0">
        <div className="max-w-2xl mx-auto px-4 h-14 flex items-center justify-between">
          <div className="w-10" />
          <h1 className="quran-text text-xl text-fg">القرآن الكريم</h1>
          <div className="w-10" />
        </div>
      </header>

      <main className="flex-1 flex flex-col max-w-2xl mx-auto w-full px-4 py-2 min-h-0">
        <div className="flex-1 flex flex-col justify-center min-h-0">
          <div className="text-center mb-4 opacity-0 animate-[fadeUp_0.5s_ease-out_forwards]">
            <p className="quran-text text-xl text-fg leading-relaxed">
              بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ
            </p>
            <p className="text-xs text-muted mt-2">اختر وضع الاستخدام</p>
          </div>

          <div className="space-y-2">
            {MODES.map((m, i) => (
              <Link
                key={m.id}
                to={`/list/${m.id}`}
                style={{ animationDelay: `${150 + i * 100}ms` }}
                className="group flex items-center gap-3 p-3 rounded-2xl bg-surface border border-border hover:border-accent/50 hover:bg-surface-2 transition-all duration-300 opacity-0 animate-[fadeUp_0.5s_ease-out_forwards]"
              >
                <div className="w-10 h-10 flex-shrink-0 rounded-full bg-accent/10 border border-accent/25 flex items-center justify-center text-accent group-hover:bg-accent group-hover:text-accent-fg transition-colors duration-300">
                  {m.icon}
                </div>
                <div className="flex-1 min-w-0">
                  <h2 className="text-base font-bold text-fg mb-0.5">{m.title}</h2>
                  <p className="text-xs text-muted truncate">{m.subtitle}</p>
                </div>
                <svg
                  className="w-5 h-5 text-muted group-hover:text-accent transition-all duration-300 flex-shrink-0 group-hover:-translate-x-1"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth={2.5}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                </svg>
              </Link>
            ))}
          </div>
        </div>

        <footer
          className="text-center pt-2 pb-0 flex-shrink-0 opacity-0 animate-[fadeUp_0.5s_ease-out_forwards]"
          style={{ animationDelay: '600ms' }}
        >
          <p className="text-[11px] text-muted">اهداء من فريق فورتكس</p>
          <a
            href="https://www.vortexgroupdev.com"
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className="inline-block mt-0.5 text-[10px] text-muted hover:text-accent transition-colors"
          >
            www.vortexgroupdev.com
          </a>
        </footer>
      </main>
    </div>
  )
}