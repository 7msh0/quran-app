import { Link } from 'react-router-dom'

export default function DownloadPage() {
  return (
    <main
      dir="rtl"
      className="min-h-[100dvh] bg-bg text-fg flex flex-col items-center justify-center px-5 py-8 pb-[max(2rem,env(safe-area-inset-bottom))]"
    >
      <section className="w-full max-w-sm rounded-3xl border border-border bg-surface p-6 text-center shadow-xl">
        <div
          aria-hidden="true"
          className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full border border-accent/40 bg-accent/10 text-3xl font-bold text-accent"
        >
          ق
        </div>
        <h1 className="text-2xl font-bold text-fg">تحميل تطبيق القرآن الكريم</h1>
        <p className="mt-3 text-sm text-muted">
          للأندرويد — يعمل بدون إنترنت بعد التثبيت
        </p>
        <a
          href="https://github.com/7msh0/quran-app/releases/latest/download/quran-app.apk"
          target="_blank"
          rel="noopener"
          className="mt-6 flex min-h-14 w-full items-center justify-center rounded-2xl bg-accent font-bold text-accent-fg transition hover:opacity-90"
        >
          تحميل التطبيق (APK)
        </a>
        <p className="mt-4 text-xs leading-relaxed text-muted">
          إذا ظهر تحذير، اسمح بتثبيت التطبيقات من مصادر خارجية
        </p>
        <Link
          to="/"
          className="mt-6 inline-block text-sm font-bold text-accent transition hover:opacity-80"
        >
          العودة إلى التطبيق
        </Link>
      </section>
    </main>
  )
}
