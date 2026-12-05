import { useCallback, useEffect, useState, type FormEvent } from 'react'
import {
  ArrowRight,
  ClipboardList,
  Crown,
  MessageCircle,
  RefreshCw,
  Search,
  ShieldCheck,
  Star,
  Users,
} from 'lucide-react'
import './AdminPanel.css'

type AdminStats = {
  users: number
  orders: number
  pendingPayments: number
  activePlans: number
  openTickets: number
  pointsAwarded: number
}

type AdminOrder = {
  id: string
  order_number: number
  plan_title_snapshot: string
  amount_toman: number
  points_used?: number
  point_discount_toman?: number
  status: string
  created_at: string
}

type AdminPlan = {
  plan_key: string
  title: string
  duration_months: number
  price_toman: number
  description: string
  is_active: boolean
}

type AdminUser = {
  telegram_id: number
  username: string | null
  first_name: string | null
  last_name: string | null
  is_blocked: boolean
  created_at: string
  last_seen_at: string
}

type LoyaltySettings = {
  welcome_points: number
  referral_signup_points: number
  referral_purchase_points: number
}

type AdminTicket = {
  id: string
  ticket_number: number
  category: string
  status: string
  created_at: string
  updated_at: string
  telegram_users: {
    telegram_id: number
    username: string | null
    first_name: string | null
  }
}

type SupportMessage = {
  id: number
  sender_type: 'customer' | 'admin'
  body: string | null
  media_type: 'photo' | 'document' | null
  created_at: string
}

type AdminTab = 'summary' | 'orders' | 'plans' | 'users' | 'points' | 'support'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

async function requestAdmin<T>(
  initData: string,
  action: string,
  payload: Record<string, unknown> = {},
): Promise<T> {
  const projectUrl = import.meta.env.VITE_SUPABASE_URL
  const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY
  if (!projectUrl || !publishableKey) {
    throw new Error('تنظیمات اتصال پنل مدیریت تکمیل نشده است.')
  }
  if (!initData) {
    throw new Error('برای ورود، پنل را از داخل مینی‌اپ تلگرام باز کن.')
  }

  const response = await fetch(`${projectUrl.replace(/\/+$/, '')}/functions/v1/admin-dashboard`, {
    method: 'POST',
    headers: {
      apikey: publishableKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ initData, action, ...payload }),
  })
  const result: unknown = await response.json().catch(() => null)
  if (!response.ok) {
    const message = isRecord(result) && typeof result.error === 'string'
      ? result.error
      : 'دریافت اطلاعات مدیریت انجام نشد.'
    throw new Error(message)
  }
  if (!isRecord(result)) throw new Error('پاسخ سرویس مدیریت معتبر نیست.')
  return result as T
}

const numberFormat = new Intl.NumberFormat('fa-IR')
const orderStatus: Record<string, string> = {
  awaiting_payment: 'در انتظار پرداخت',
  payment_submitted: 'در انتظار بررسی',
  approved: 'تأییدشده',
  rejected: 'ردشده',
  completed: 'تکمیل‌شده',
  cancelled: 'لغوشده',
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat('fa-IR', { dateStyle: 'medium' }).format(new Date(value))
}

export default function AdminPanel({ initData }: { initData: string }) {
  const [tab, setTab] = useState<AdminTab>('summary')
  const [stats, setStats] = useState<AdminStats | null>(null)
  const [orders, setOrders] = useState<AdminOrder[]>([])
  const [plans, setPlans] = useState<AdminPlan[]>([])
  const [loyaltySettings, setLoyaltySettings] = useState<LoyaltySettings | null>(null)
  const [tickets, setTickets] = useState<AdminTicket[]>([])
  const [selectedTicketId, setSelectedTicketId] = useState('')
  const [selectedTicket, setSelectedTicket] = useState<AdminTicket | null>(null)
  const [messages, setMessages] = useState<SupportMessage[]>([])
  const [replyText, setReplyText] = useState('')
  const [replyRequestId, setReplyRequestId] = useState('')
  const [adjustTargetId, setAdjustTargetId] = useState('')
  const [adjustAmount, setAdjustAmount] = useState('')
  const [adjustReason, setAdjustReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [user, setUser] = useState<AdminUser | null>(null)
  const [telegramId, setTelegramId] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async (target: AdminTab) => {
    try {
      if (target === 'summary') {
        const result = await requestAdmin<{ stats: AdminStats; recentOrders: AdminOrder[] }>(
          initData,
          'summary',
        )
        setStats(result.stats)
        setOrders(result.recentOrders)
      } else if (target === 'orders') {
        const result = await requestAdmin<{ orders: AdminOrder[] }>(initData, 'orders')
        setOrders(result.orders)
      } else if (target === 'plans') {
        const result = await requestAdmin<{ plans: AdminPlan[] }>(initData, 'plans')
        setPlans(result.plans)
      } else if (target === 'points') {
        const result = await requestAdmin<{ settings: LoyaltySettings }>(initData, 'loyalty_settings')
        setLoyaltySettings(result.settings)
      } else if (target === 'support') {
        const result = await requestAdmin<{ tickets: AdminTicket[] }>(
          initData,
          'support_tickets',
          { status: 'open' },
        )
        setTickets(result.tickets)
      }
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'بارگذاری اطلاعات ناموفق بود.')
    } finally {
      setLoading(false)
    }
  }, [initData])

  useEffect(() => {
    if (tab === 'users') return
    let active = true
    const fetchTab = async () => {
      try {
        if (tab === 'summary') {
          const result = await requestAdmin<{ stats: AdminStats; recentOrders: AdminOrder[] }>(
            initData,
            'summary',
          )
          if (active) {
            setStats(result.stats)
            setOrders(result.recentOrders)
          }
        } else if (tab === 'orders') {
          const result = await requestAdmin<{ orders: AdminOrder[] }>(initData, 'orders')
          if (active) setOrders(result.orders)
        } else if (tab === 'plans') {
          const result = await requestAdmin<{ plans: AdminPlan[] }>(initData, 'plans')
          if (active) setPlans(result.plans)
        } else if (tab === 'points') {
          const result = await requestAdmin<{ settings: LoyaltySettings }>(initData, 'loyalty_settings')
          if (active) setLoyaltySettings(result.settings)
        } else if (tab === 'support') {
          const result = await requestAdmin<{ tickets: AdminTicket[] }>(
            initData,
            'support_tickets',
            { status: 'open' },
          )
          if (active) setTickets(result.tickets)
        }
      } catch (loadError) {
        if (active) {
          setError(loadError instanceof Error ? loadError.message : 'بارگذاری اطلاعات ناموفق بود.')
        }
      } finally {
        if (active) setLoading(false)
      }
    }
    void fetchTab()
    return () => {
      active = false
    }
  }, [tab, initData])

  const searchUser = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setLoading(true)
    setError('')
    setUser(null)
    try {
      const result = await requestAdmin<{ user: AdminUser | null }>(
        initData,
        'users',
        { telegramId: telegramId.trim() },
      )
      setUser(result.user)
      if (!result.user) setError('کاربری با این شناسه پیدا نشد.')
    } catch (searchError) {
      setError(searchError instanceof Error ? searchError.message : 'جست‌وجو انجام نشد.')
    } finally {
      setLoading(false)
    }
  }

  const loadTicket = async (ticketId: string) => {
    setSelectedTicketId(ticketId)
    setLoading(true)
    setError('')
    try {
      const result = await requestAdmin<{
        ticket: AdminTicket
        messages: SupportMessage[]
      }>(initData, 'support_thread', { ticketId })
      setSelectedTicket(result.ticket)
      setMessages(result.messages)
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'گفت‌وگو بارگذاری نشد.')
    } finally {
      setLoading(false)
    }
  }

  const saveLoyaltySettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!loyaltySettings) return
    setSaving(true)
    setError('')
    try {
      await requestAdmin(initData, 'loyalty_settings_update', {
        welcomePoints: loyaltySettings.welcome_points,
        referralSignupPoints: loyaltySettings.referral_signup_points,
        referralPurchasePoints: loyaltySettings.referral_purchase_points,
      })
      setError('تنظیمات امتیاز ذخیره شد.')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'ذخیرهٔ قوانین ناموفق بود.')
    } finally {
      setSaving(false)
    }
  }

  const adjustPoints = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await requestAdmin(initData, 'points_adjust', {
        telegramId: Number(adjustTargetId),
        amount: Number(adjustAmount),
        reason: adjustReason.trim(),
      })
      setError('اصلاح امتیاز با موفقیت ثبت شد.')
      setAdjustAmount('')
      setAdjustReason('')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'اصلاح امتیاز انجام نشد.')
    } finally {
      setSaving(false)
    }
  }

  const submitSupportReply = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedTicket || !replyText.trim()) return
    const requestId = replyRequestId || crypto.randomUUID()
    setReplyRequestId(requestId)
    setSaving(true)
    setError('')
    try {
      await requestAdmin(initData, 'support_reply', {
        ticketId: selectedTicket.id,
        requestId,
        text: replyText.trim(),
      })
      setReplyText('')
      setReplyRequestId('')
      await loadTicket(selectedTicket.id)
    } catch (replyError) {
      setError(replyError instanceof Error ? replyError.message : 'ارسال پاسخ انجام نشد.')
    } finally {
      setSaving(false)
    }
  }

  const closeSupportTicket = async () => {
    if (!selectedTicket) return
    setSaving(true)
    setError('')
    try {
      await requestAdmin(initData, 'support_close', { ticketId: selectedTicket.id })
      setSelectedTicket({ ...selectedTicket, status: 'closed' })
      const refreshed = await requestAdmin<{ tickets: AdminTicket[] }>(
        initData,
        'support_tickets',
        { status: 'open' },
      )
      setTickets(refreshed.tickets)
    } catch (closeError) {
      setError(closeError instanceof Error ? closeError.message : 'بستن درخواست انجام نشد.')
    } finally {
      setSaving(false)
    }
  }

  const tabs: { id: AdminTab; title: string; icon: typeof ClipboardList }[] = [
    { id: 'summary', title: 'نمای کلی', icon: ShieldCheck },
    { id: 'orders', title: 'سفارش‌ها', icon: ClipboardList },
    { id: 'plans', title: 'پلن‌ها', icon: Crown },
    { id: 'users', title: 'کاربران', icon: Users },
    { id: 'points', title: 'امتیاز', icon: Star },
    { id: 'support', title: 'پشتیبانی', icon: MessageCircle },
  ]

  return (
    <main className="admin-shell" dir="rtl">
      <header className="admin-header">
        <a className="admin-back" href={window.location.pathname} aria-label="بازگشت به صفحه اصلی">
          <ArrowRight size={18} />
        </a>
        <div>
          <span className="admin-eyebrow"><ShieldCheck size={14} /> دسترسی محدود</span>
          <h1>مدیریت عکسش بده</h1>
        </div>
        <button
          className="admin-refresh"
          type="button"
          onClick={() => {
            setError('')
            setLoading(true)
            void load(tab)
          }}
          aria-label="بارگذاری دوباره"
        >
          <RefreshCw size={17} />
        </button>
      </header>

      <nav className="admin-tabs" aria-label="بخش‌های مدیریت">
        {tabs.map(({ id, title, icon: Icon }) => (
          <button
            className={tab === id ? 'admin-tab is-active' : 'admin-tab'}
            key={id}
            type="button"
            aria-current={tab === id ? 'page' : undefined}
            onClick={() => {
              setError('')
              setUser(null)
              if (tab === id) {
                setLoading(true)
                void load(id)
              } else {
                setLoading(id !== 'users')
                setTab(id)
              }
            }}
          >
            <Icon size={16} />
            {title}
          </button>
        ))}
      </nav>

      {error && <p className="admin-message is-error" role="alert">{error}</p>}
      {loading && <p className="admin-message" role="status">در حال دریافت اطلاعات…</p>}

      {!loading && tab === 'summary' && stats && (
        <section className="admin-content" aria-label="آمار سامانه">
          <div className="admin-stat-grid">
            <article className="admin-stat"><Users size={18} /><span>کاربران</span><strong>{numberFormat.format(stats.users)}</strong></article>
            <article className="admin-stat"><ClipboardList size={18} /><span>کل سفارش‌ها</span><strong>{numberFormat.format(stats.orders)}</strong></article>
            <article className="admin-stat is-pending"><RefreshCw size={18} /><span>رسیدهای در انتظار</span><strong>{numberFormat.format(stats.pendingPayments)}</strong></article>
            <article className="admin-stat"><Crown size={18} /><span>پلن‌های فعال</span><strong>{numberFormat.format(stats.activePlans)}</strong></article>
            <article className="admin-stat"><MessageCircle size={18} /><span>درخواست پشتیبانی باز</span><strong>{numberFormat.format(stats.openTickets)}</strong></article>
            <article className="admin-stat"><Star size={18} /><span>امتیازهای توزیع‌شده</span><strong>{numberFormat.format(stats.pointsAwarded)}</strong></article>
          </div>
          <section className="admin-card">
            <h2>آخرین سفارش‌ها</h2>
            <OrderList orders={orders} />
          </section>
          <p className="admin-hint">برای تأیید یا رد رسید، از ابزار بررسی پرداخت در گفت‌وگوی مدیر با ربات استفاده کن.</p>
        </section>
      )}

      {!loading && tab === 'orders' && (
        <section className="admin-content admin-card">
          <h2>سفارش‌ها و پرداخت‌ها</h2>
          {orders.length ? <OrderList orders={orders} /> : <p className="admin-empty">هنوز سفارشی ثبت نشده است.</p>}
        </section>
      )}

      {!loading && tab === 'plans' && (
        <section className="admin-content admin-card">
          <h2>پلن‌های اشتراک</h2>
          <div className="admin-plan-list">
            {plans.map((plan) => (
              <article className="admin-plan" key={plan.plan_key}>
                <div>
                  <strong>{plan.title}</strong>
                  <span>{numberFormat.format(plan.duration_months)} ماه · {numberFormat.format(plan.price_toman)} تومان</span>
                  {plan.description && <small>{plan.description}</small>}
                </div>
                <span className={plan.is_active ? 'admin-badge is-active' : 'admin-badge'}>
                  {plan.is_active ? 'فعال' : 'غیرفعال'}
                </span>
              </article>
            ))}
            {!plans.length && <p className="admin-empty">پلنی برای نمایش وجود ندارد.</p>}
          </div>
          <p className="admin-hint">ویرایش قیمت و وضعیت پلن از پنل امن مدیریت تکمیل نشده است.</p>
        </section>
      )}

      {!loading && tab === 'users' && (
        <section className="admin-content admin-card">
          <h2>جست‌وجوی کاربر</h2>
          <form className="admin-search" onSubmit={searchUser}>
            <label htmlFor="admin-telegram-id">شناسه تلگرام</label>
            <div>
              <input
                id="admin-telegram-id"
                inputMode="numeric"
                pattern="[0-9]+"
                value={telegramId}
                onChange={(event) => setTelegramId(event.target.value)}
                placeholder="مثلاً 123456789"
                required
              />
              <button type="submit" disabled={!telegramId.trim() || loading} aria-label="جست‌وجو">
                <Search size={17} />
              </button>
            </div>
          </form>
          {user && (
            <article className="admin-user">
              <strong>{[user.first_name, user.last_name].filter(Boolean).join(' ') || 'بدون نام'}</strong>
              <span>شناسه: {numberFormat.format(user.telegram_id)}</span>
              {user.username && <span>نام کاربری: @{user.username}</span>}
              <span>عضویت: {formatDate(user.created_at)}</span>
              <span className={user.is_blocked ? 'admin-badge' : 'admin-badge is-active'}>
                {user.is_blocked ? 'مسدود' : 'فعال'}
              </span>
            </article>
          )}
        </section>
      )}

      {!loading && tab === 'points' && (
        <section className="admin-content">
          <section className="admin-card">
            <h2>قوانین امتیازدهی</h2>
            {loyaltySettings ? (
              <form className="admin-form" onSubmit={saveLoyaltySettings}>
                <NumberField
                  label="امتیاز خوش‌آمدگویی"
                  value={loyaltySettings.welcome_points}
                  onChange={(value) => setLoyaltySettings({ ...loyaltySettings, welcome_points: value })}
                />
                <NumberField
                  label="امتیاز هر دعوت معتبر"
                  value={loyaltySettings.referral_signup_points}
                  onChange={(value) => setLoyaltySettings({ ...loyaltySettings, referral_signup_points: value })}
                />
                <NumberField
                  label="امتیاز اولین خرید موفق دوست دعوت‌شده"
                  value={loyaltySettings.referral_purchase_points}
                  onChange={(value) => setLoyaltySettings({ ...loyaltySettings, referral_purchase_points: value })}
                />
                <button className="admin-primary-button" type="submit" disabled={saving}>
                  ذخیرهٔ قوانین
                </button>
              </form>
            ) : <p className="admin-empty">تنظیمات امتیاز در دسترس نیست.</p>}
            <p className="admin-hint">ارزش هر امتیاز ۵٬۰۰۰ تومان است؛ پاداش پیش‌فرض هر دعوت معتبر ۶ امتیاز است. با ۱۰ دعوت، ۶۰ امتیاز می‌گیری که برای پلن ماهانهٔ ۲۹۹٬۰۰۰ تومانی کافی است؛ ۱٬۰۰۰ تومان اضافه به اعتبار منتقل نمی‌شود. صفر بودن هر پاداش آن را غیرفعال می‌کند.</p>
          </section>

          <section className="admin-card">
            <h2>اصلاح دستی امتیاز</h2>
            <form className="admin-form" onSubmit={adjustPoints}>
              <label>
                شناسه تلگرام کاربر
                <input
                  inputMode="numeric"
                  pattern="[0-9]+"
                  value={adjustTargetId}
                  onChange={(event) => setAdjustTargetId(event.target.value)}
                  required
                />
              </label>
              <NumberField
                label="مقدار (منفی برای کسر)"
                value={Number(adjustAmount)}
                onChange={(value) => setAdjustAmount(String(value))}
                min={-100000}
                max={100000}
              />
              <label>
                دلیل اصلاح (اجباری)
                <textarea
                  value={adjustReason}
                  onChange={(event) => setAdjustReason(event.target.value)}
                  minLength={3}
                  maxLength={300}
                  required
                />
              </label>
              <button
                className="admin-primary-button"
                type="submit"
                disabled={saving || !adjustAmount || Number(adjustAmount) === 0}
              >
                ثبت در سابقهٔ امتیاز
              </button>
            </form>
          </section>
        </section>
      )}

      {!loading && tab === 'support' && (
        <section className="admin-support-layout">
          <section className="admin-card">
            <h2>درخواست‌های باز</h2>
            <div className="admin-ticket-list">
              {tickets.map((ticket) => (
                <button
                  className={selectedTicketId === ticket.id ? 'admin-ticket is-selected' : 'admin-ticket'}
                  key={ticket.id}
                  type="button"
                  onClick={() => void loadTicket(ticket.id)}
                >
                  <strong>درخواست #{numberFormat.format(ticket.ticket_number)}</strong>
                  <span>{[ticket.telegram_users.first_name, ticket.telegram_users.username && `@${ticket.telegram_users.username}`].filter(Boolean).join(' · ') || numberFormat.format(ticket.telegram_users.telegram_id)}</span>
                  <small>{supportCategoryLabel[ticket.category] ?? ticket.category} · {ticket.status === 'awaiting_admin' ? 'منتظر پاسخ مدیر' : 'منتظر مشتری'}</small>
                </button>
              ))}
              {!tickets.length && <p className="admin-empty">درخواست بازی وجود ندارد.</p>}
            </div>
          </section>

          <section className="admin-card admin-support-thread">
            {selectedTicket ? (
              <>
                <div className="admin-thread-heading">
                  <div>
                    <h2>گفت‌وگوی #{numberFormat.format(selectedTicket.ticket_number)}</h2>
                    <span>{numberFormat.format(selectedTicket.telegram_users.telegram_id)} · {supportCategoryLabel[selectedTicket.category] ?? selectedTicket.category}</span>
                  </div>
                  {selectedTicket.status !== 'closed' && (
                    <button className="admin-secondary-button" type="button" onClick={() => void closeSupportTicket()} disabled={saving}>
                      بستن
                    </button>
                  )}
                </div>
                <div className="admin-thread-messages">
                  {messages.map((message) => (
                    <article className={message.sender_type === 'admin' ? 'admin-chat-message is-admin' : 'admin-chat-message'} key={message.id}>
                      <strong>{message.sender_type === 'admin' ? 'پشتیبانی' : 'کاربر'}</strong>
                      {message.body && <p>{message.body}</p>}
                      {message.media_type && <small>پیوست {message.media_type === 'photo' ? 'تصویر' : 'فایل'} در گفت‌وگوی خصوصی مدیران ربات ارسال شده است.</small>}
                      <time dateTime={message.created_at}>{formatDate(message.created_at)}</time>
                    </article>
                  ))}
                  {!messages.length && <p className="admin-empty">هنوز پیامی ثبت نشده است.</p>}
                </div>
                {selectedTicket.status !== 'closed' && (
                  <form className="admin-form" onSubmit={submitSupportReply}>
                    <label>
                      پاسخ به مشتری
                      <textarea
                        value={replyText}
                        onChange={(event) => setReplyText(event.target.value)}
                        maxLength={4000}
                        required
                      />
                    </label>
                    <button className="admin-primary-button" type="submit" disabled={saving || !replyText.trim()}>
                      ارسال پاسخ در تلگرام
                    </button>
                  </form>
                )}
              </>
            ) : <p className="admin-empty">برای دیدن پیام‌ها، یک درخواست را انتخاب کن.</p>}
          </section>
        </section>
      )}
    </main>
  )
}

const supportCategoryLabel: Record<string, string> = {
  purchase: 'خرید اشتراک',
  payment: 'پرداخت',
  activation: 'کد فعال‌سازی',
  app: 'اپلیکیشن',
  points: 'امتیازها',
  other: 'سایر موارد',
}

function NumberField({
  label,
  value,
  onChange,
  min = 0,
  max = 100000,
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
}) {
  return (
    <label>
      {label}
      <input
        type="number"
        min={min}
        max={max}
        step={1}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        required
      />
    </label>
  )
}

function OrderList({ orders }: { orders: AdminOrder[] }) {
  if (!orders.length) return <p className="admin-empty">هنوز سفارشی ثبت نشده است.</p>
  return (
    <div className="admin-order-list">
      {orders.map((order) => (
        <article className="admin-order" key={order.id}>
          <div className="admin-order-heading">
            <strong>سفارش {numberFormat.format(order.order_number)}</strong>
            <span className={`admin-badge status-${order.status}`}>
              {orderStatus[order.status] ?? order.status}
            </span>
          </div>
          <span>
            {order.plan_title_snapshot} · {numberFormat.format(order.amount_toman)} تومان
            {order.points_used ? ` · ${numberFormat.format(order.points_used)} امتیاز` : ''}
            {order.point_discount_toman
              ? ` · تخفیف ${numberFormat.format(order.point_discount_toman)} تومان`
              : ''}
          </span>
          <time dateTime={order.created_at}>{formatDate(order.created_at)}</time>
        </article>
      ))}
    </div>
  )
}
