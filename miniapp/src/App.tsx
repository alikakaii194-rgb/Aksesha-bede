import { useEffect, useState } from 'react'
import {
  ArrowUpLeft,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  CircleHelp,
  Crown,
  Gift,
  Heart,
  Image as ImageIcon,
  MessageCircle,
  ShieldCheck,
  Sparkles,
  Star,
  Ticket,
  Users,
  WandSparkles,
  X,
} from 'lucide-react'
import AdminPanel from './AdminPanel'
import './App.css'

type TelegramWebApp = {
  initData: string
  ready: () => void
  expand: () => void
  setHeaderColor?: (color: string) => void
  setBackgroundColor?: (color: string) => void
  openTelegramLink: (url: string) => void
  HapticFeedback?: {
    impactOccurred: (style: 'light' | 'medium' | 'heavy') => void
  }
}

declare global {
  interface Window {
    Telegram?: {
      WebApp?: TelegramWebApp
    }
  }
}

const BOT_URL = 'https://t.me/Axseshbot'

const galleryPhotos = [
  { file: 'file_0000000023f0820a899045a4abc48da7.webp', title: 'نورهای نئونی', description: 'پوستر معرفی با نورهای صورتی و بنفش' },
  { file: 'file_000000002c248210aa800d80d1f0f80b.webp', title: 'پرترهٔ استودیویی', description: 'نمونهٔ طراحی تبلیغاتی با فضای استودیویی' },
  { file: 'file_00000000301c824694953640fd0a33cc.webp', title: 'استایل‌های متنوع', description: 'پوستر معرفی با چند استایل تصویری' },
  { file: 'file_0000000030d4820aade9a40d807aba79.webp', title: 'فضای سینمایی', description: 'ترکیب رنگ بنفش و نورپردازی سینمایی' },
  { file: 'file_000000003a3482108635dfc479f9db34.webp', title: 'جزئیات در تصویر', description: 'پوستر معرفی با قاب‌های تصویری' },
  { file: 'file_000000004088820ab714504c34938b9c.webp', title: 'گالری استایل', description: 'چند قاب تصویری با رنگ‌های روشن' },
  { file: 'file_0000000078a8820aa34a46f2a4ba89d9.webp', title: 'ترکیب رنگی', description: 'پوستر تبلیغاتی با قاب‌های بنفش' },
  { file: 'file_00000000b7ac820a9c3a65a41049698a.webp', title: 'طراحی اختصاصی', description: 'ترکیب پرتره و طراحی نئونی' },
  { file: 'file_00000000b9208210a5a76b8632e916bd.webp', title: 'نور و رنگ', description: 'نمونهٔ تبلیغاتی با پس‌زمینهٔ رنگی' },
  { file: 'file_00000000c4a0820a8e5f49ba784536d5.webp', title: 'قاب‌های تصویری', description: 'چیدمان چند قاب در یک پوستر' },
  { file: 'file_00000000c8c0820a8bf0a24b20c8627d.webp', title: 'استایل نئونی', description: 'پوستر تصویری با نورهای صورتی' },
  { file: 'file_00000000d47c8210b5df44b1c8fa08e6.webp', title: 'فضای فانتزی', description: 'ترکیب فانتزی و نورپردازی استودیویی' },
  { file: 'file_00000000e668820a8ff73a2c2a83c1a9.webp', title: 'رنگ‌های زنده', description: 'پوستر معرفی با چند ترکیب رنگ' },
  { file: 'file_00000000e8dc8210999f9b298ba734b5.webp', title: 'استایل مجلسی', description: 'قاب‌های تبلیغاتی با رنگ‌های گرم' },
  { file: 'file_00000000f9fc8210848568f8b0dea9a2.webp', title: 'پرترهٔ ویژه', description: 'پوستر عمودی با قاب‌بندی ویژه' },
]

const benefits = [
  { icon: WandSparkles, title: 'استایل‌های متنوع', copy: 'ایده‌هایت را به تصویر تبدیل کن' },
  { icon: ShieldCheck, title: 'حریم خصوصی', copy: 'بدون ساخت حساب کاربری در اپ' },
  { icon: Sparkles, title: 'تجربهٔ ساده', copy: 'از انتخاب سبک تا خروجی، روان و سریع' },
]

const shortcuts = [
  { icon: Ticket, title: 'خرید و فعال‌سازی', note: 'پلن‌ها و ثبت سفارش', tone: 'pink', route: 'plans' },
  { icon: Camera, title: 'ویرایش تک‌عکس', note: 'اعلام هزینه برای عکس', tone: 'pink', route: 'edit' },
  { icon: Gift, title: 'هدیه و امتیاز', note: 'باشگاه مشتریان', tone: 'gold', route: 'club' },
  { icon: Users, title: 'دعوت دوستان', note: 'لینک اختصاصی دعوت', tone: 'violet', route: 'invite' },
  { icon: CircleHelp, title: 'پشتیبانی', note: 'ثبت و پیگیری درخواست', tone: 'blue', route: 'support' },
]

function App() {
  const [activePhoto, setActivePhoto] = useState<number | null>(null)

  useEffect(() => {
    const telegram = window.Telegram?.WebApp
    telegram?.ready()
    telegram?.expand()
    telegram?.setHeaderColor?.('#100914')
    telegram?.setBackgroundColor?.('#100914')
  }, [])

  useEffect(() => {
    if (activePhoto === null) return

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActivePhoto(null)
      if (event.key === 'ArrowLeft') {
        setActivePhoto((index) => index === null ? null : (index + 1) % galleryPhotos.length)
      }
      if (event.key === 'ArrowRight') {
        setActivePhoto((index) => index === null ? null : (index - 1 + galleryPhotos.length) % galleryPhotos.length)
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [activePhoto])

  const openBot = (destination = 'menu') => {
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light')
    const url = `${BOT_URL}?start=${encodeURIComponent(destination)}`
    if (window.Telegram?.WebApp) {
      window.Telegram.WebApp.openTelegramLink(url)
      return
    }
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  const selectShortcut = (destination: string) => {
    window.Telegram?.WebApp?.HapticFeedback?.impactOccurred('light')
    openBot(destination === 'club' ? 'points' : destination)
  }

  if (new URLSearchParams(window.location.search).get('admin') === '1') {
    return <AdminPanel initData={window.Telegram?.WebApp?.initData ?? ''} />
  }

  return (
    <main className="app-shell" dir="rtl">
      <div className="ambient ambient-one" aria-hidden="true" />
      <div className="ambient ambient-two" aria-hidden="true" />

      <header className="topbar">
        <div className="brand-lockup">
          <div className="brand-mark" aria-hidden="true">
            <Camera size={21} strokeWidth={2.2} />
            <span />
          </div>
          <div>
            <p className="brand-name">عکسش بده</p>
            <p className="brand-caption">تصویرت، امضای تو</p>
          </div>
        </div>
        <button className="icon-button" type="button" aria-label="راهنما" onClick={() => openBot('guide')}>
          <MessageCircle size={19} />
        </button>
      </header>

      <section className="hero-card">
        <div className="hero-copy">
          <div className="eyebrow"><Sparkles size={14} /> استودیوی خلاقیت تو</div>
          <h1>
            یک تصویر تازه،
            <br />
            <span>یک حسِ تازه.</span>
          </h1>
          <p>
            استایل دلخواهت را انتخاب کن و عکس‌هایت را با تجربه‌ای ساده و خیال‌انگیز
            متفاوت بساز.
          </p>
          <button className="primary-button" type="button" onClick={() => openBot('plans')}>
            دیدن پلن‌ها
            <ArrowUpLeft size={17} />
          </button>
        </div>

        <div className="hero-art" aria-hidden="true">
          <img
            className="hero-banner-photo"
            src={`${import.meta.env.BASE_URL}gallery/${galleryPhotos[0].file}`}
            alt=""
            fetchPriority="high"
          />
          <div className="floating-tag"><Heart size={13} fill="currentColor" /> سبکِ خودت</div>
          <div className="floating-star"><Star size={15} fill="currentColor" /></div>
        </div>
        <div className="hero-index"><span /> تجربه‌ای برای سلیقهٔ تو</div>
      </section>

      <div className="preview-notice" role="status">
        <span className="notice-dot" />
        خرید و پیگیری سفارش از گفت‌وگوی خصوصی ربات
      </div>

      <section className="section-block gallery-section" aria-labelledby="gallery-title">
        <div className="section-heading">
          <div>
            <p className="section-kicker">گالری عکس‌ها</p>
            <h2 id="gallery-title">نمونه‌های معرفی عکسش بده</h2>
          </div>
          <span className="gallery-total">{galleryPhotos.length} تصویر</span>
        </div>

        <div className="gallery-grid">
          {galleryPhotos.map((photo, index) => (
            <button
              className="gallery-card"
              key={photo.file}
              type="button"
              aria-label={`نمایش تصویر ${index + 1}: ${photo.description}`}
              onClick={() => setActivePhoto(index)}
            >
              <img
                src={`${import.meta.env.BASE_URL}gallery/${photo.file}`}
                alt={photo.description}
                loading="lazy"
                decoding="async"
              />
              <span className="gallery-card-caption">
                <strong>{photo.title}</strong>
                <small>برای دیدن، لمس کن</small>
              </span>
            </button>
          ))}
        </div>
        <div className="gallery-note">
          این‌ها تصاویر معرفی سرویس هستند؛ برای سفارش ویرایش عکس خودت از ربات استفاده کن.
        </div>
        <button className="primary-button gallery-cta" type="button" onClick={() => openBot('edit')}>
          <Camera size={16} />
          درخواست ویرایش عکس
          <ArrowUpLeft size={17} />
        </button>
      </section>

      <section className="section-block">
        <div className="section-heading">
          <div>
            <p className="section-kicker">یک تجربهٔ کامل</p>
            <h2>از ایده تا تصویر</h2>
          </div>
          <span className="section-count">۰۱ — ۰۳</span>
        </div>

        <div className="benefit-grid">
          {benefits.map(({ icon: Icon, title, copy }, index) => (
            <article className="benefit-card" key={title} style={{ animationDelay: `${index * 80}ms` }}>
              <span className="benefit-icon"><Icon size={19} /></span>
              <h3>{title}</h3>
              <p>{copy}</p>
            </article>
          ))}
        </div>
      </section>

      <section className="membership-card">
        <div className="membership-copy">
          <div className="membership-label"><Crown size={15} /> دسترسی ویژه</div>
          <h2>خلاقیتت را<br />یک قدم جلوتر ببر</h2>
          <p>پلن‌ها و قیمت‌های به‌روز را ببین و سفارش را در گفت‌وگوی خصوصی ربات ثبت کن.</p>
          <button className="text-button" type="button" onClick={() => openBot('plans')}>
            دیدن پلن‌ها <ChevronLeft size={16} />
          </button>
        </div>
        <div className="membership-art" aria-hidden="true">
          <img
            className="membership-banner-photo"
            src={`${import.meta.env.BASE_URL}gallery/${galleryPhotos[9].file}`}
            alt=""
            loading="lazy"
            decoding="async"
          />
          <Sparkles className="membership-spark" size={18} />
          <Star className="membership-star" size={14} fill="currentColor" />
        </div>
      </section>

      <section className="section-block shortcut-section">
        <div className="section-heading">
          <div>
            <p className="section-kicker">همه‌چیز سر جای خودش</p>
            <h2>از کجا شروع کنیم؟</h2>
          </div>
          <Heart className="heading-heart" size={18} />
        </div>
        <div className="shortcut-grid">
          {shortcuts.map(({ icon: Icon, title, note, tone, route }) => (
            <button
              className="shortcut-card"
              data-tone={tone}
              key={title}
              type="button"
              onClick={() => selectShortcut(route)}
            >
              <span className="shortcut-icon"><Icon size={19} /></span>
              <span className="shortcut-text">
                <strong>{title}</strong>
                <small>{note}</small>
              </span>
              <ChevronLeft className="shortcut-arrow" size={16} />
            </button>
          ))}
        </div>
      </section>

      <section className="trust-row" aria-label="ویژگی‌های سرویس">
        <span><Check size={14} /> فعال‌سازی یک‌بارمصرف</span>
        <span><ShieldCheck size={14} /> بدون حساب در اپ</span>
        <span><Heart size={14} /> طراحی برای تو</span>
      </section>

      <footer className="footer">
        <div className="footer-logo"><Camera size={17} /> عکسش بده</div>
        <span>ساخته‌شده برای لحظه‌های خاص تو</span>
      </footer>

      {activePhoto !== null && (
        <div className="photo-viewer-backdrop" role="presentation" onClick={() => setActivePhoto(null)}>
          <section
            className="photo-viewer"
            role="dialog"
            aria-modal="true"
            aria-label={`تصویر ${activePhoto + 1} از ${galleryPhotos.length}: ${galleryPhotos[activePhoto].description}`}
            onClick={(event) => event.stopPropagation()}
          >
            <header className="photo-viewer-header">
              <span><ImageIcon size={15} /> {activePhoto + 1} از {galleryPhotos.length}</span>
              <button className="photo-viewer-close" type="button" aria-label="بستن تصویر" onClick={() => setActivePhoto(null)}>
                <X size={20} />
              </button>
            </header>
            <img
              className="photo-viewer-image"
              src={`${import.meta.env.BASE_URL}gallery/${galleryPhotos[activePhoto].file}`}
              alt={galleryPhotos[activePhoto].description}
            />
            <footer className="photo-viewer-footer">
              <button
                className="photo-viewer-nav"
                type="button"
                aria-label="تصویر قبلی"
                onClick={() => setActivePhoto((index) => index === null ? null : (index - 1 + galleryPhotos.length) % galleryPhotos.length)}
              >
                <ChevronRight size={20} />
              </button>
              <div>
                <strong>{galleryPhotos[activePhoto].title}</strong>
                <small>{galleryPhotos[activePhoto].description}</small>
              </div>
              <button
                className="photo-viewer-nav"
                type="button"
                aria-label="تصویر بعدی"
                onClick={() => setActivePhoto((index) => index === null ? null : (index + 1) % galleryPhotos.length)}
              >
                <ChevronLeft size={20} />
              </button>
            </footer>
          </section>
        </div>
      )}
    </main>
  )
}

export default App
