import { type SupabaseContext, withSupabase } from "npm:@supabase/server@1";
import {
  decryptActivationCode,
  encryptActivationCode,
  generateActivationCode,
} from "./code_crypto.ts";
import {
  constantTimeEqual,
  isTelegramUpdate,
  parseStartPayload,
} from "./validation.ts";

const MAX_UPDATE_BYTES = 64 * 1024;
const TELEGRAM_SECRET_HEADER = "x-telegram-bot-api-secret-token";
const ORDER_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type JsonRecord = Record<string, unknown>;
type TelegramUser = {
  id: number;
  first_name?: string;
  last_name?: string;
  username?: string;
};
type TelegramMessage = {
  chat: { id: number; type: string };
  message_id?: number;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  photo?: Array<{ file_id: string }>;
  document?: { file_id: string; file_name?: string };
};
type TelegramCallbackQuery = {
  id: string;
  from: TelegramUser;
  data?: string;
  message?: TelegramMessage;
};
type TelegramUpdate = {
  update_id: number;
  message?: unknown;
  callback_query?: unknown;
};
type InlineKeyboardButton = {
  text: string;
  callback_data?: string;
  url?: string;
  copy_text?: { text: string };
};
type InlineKeyboard = {
  inline_keyboard: Array<Array<InlineKeyboardButton>>;
};
type SubscriptionPlan = {
  plan_key: string;
  title: string;
  duration_months: number;
  price_toman: number;
  description: string;
  is_active: boolean;
  sort_order: number;
};
type OrderResult = {
  status: string;
  order_id?: string;
  order_number?: number;
  plan_title?: string;
  list_price_toman?: number;
  amount_toman?: number;
  points_used?: number;
  point_discount_toman?: number;
  order_status?: string;
};
type PaymentSettings = {
  card_number: string;
  card_holder?: string;
  bank_name?: string;
};

function asRecord(value: unknown): JsonRecord | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as JsonRecord;
}

function parseTelegramUser(value: unknown): TelegramUser | null {
  const record = asRecord(value);
  if (
    !record ||
    typeof record.id !== "number" ||
    !Number.isSafeInteger(record.id) ||
    record.id <= 0
  ) {
    return null;
  }
  return {
    id: record.id,
    ...(typeof record.first_name === "string"
      ? { first_name: record.first_name }
      : {}),
    ...(typeof record.last_name === "string"
      ? { last_name: record.last_name }
      : {}),
    ...(typeof record.username === "string"
      ? { username: record.username }
      : {}),
  };
}

function parseTelegramMessage(value: unknown): TelegramMessage | null {
  const record = asRecord(value);
  const chat = asRecord(record?.chat);
  if (
    !record ||
    !chat ||
    typeof chat.id !== "number" ||
    !Number.isSafeInteger(chat.id) ||
    typeof chat.type !== "string"
  ) {
    return null;
  }

  const photos = Array.isArray(record.photo)
    ? record.photo.flatMap((photo) => {
      const photoRecord = asRecord(photo);
      return typeof photoRecord?.file_id === "string"
        ? [{ file_id: photoRecord.file_id }]
        : [];
    })
    : [];
  const document = asRecord(record.document);
  const from = parseTelegramUser(record.from);

  return {
    chat: { id: chat.id, type: chat.type },
    ...(from ? { from } : {}),
    ...(typeof record.message_id === "number" &&
        Number.isSafeInteger(record.message_id)
      ? { message_id: record.message_id }
      : {}),
    ...(typeof record.text === "string" ? { text: record.text } : {}),
    ...(typeof record.caption === "string" ? { caption: record.caption } : {}),
    ...(photos.length > 0 ? { photo: photos } : {}),
    ...(typeof document?.file_id === "string"
      ? {
        document: {
          file_id: document.file_id,
          ...(typeof document.file_name === "string"
            ? { file_name: document.file_name }
            : {}),
        },
      }
      : {}),
  };
}

function parseTelegramCallback(value: unknown): TelegramCallbackQuery | null {
  const record = asRecord(value);
  const user = parseTelegramUser(record?.from);
  if (!record || typeof record.id !== "string" || !user) {
    return null;
  }
  const message = parseTelegramMessage(record.message);
  return {
    id: record.id,
    from: user,
    ...(typeof record.data === "string" ? { data: record.data } : {}),
    ...(message ? { message } : {}),
  };
}

function jsonResponse(status: number): Response {
  return Response.json({ ok: status < 400 }, { status });
}

async function readLimitedBody(request: Request): Promise<string | null> {
  const reader = request.body?.getReader();
  if (!reader) {
    return null;
  }

  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    totalBytes += value.byteLength;
    if (totalBytes > MAX_UPDATE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatToman(value: number): string {
  return `${value.toLocaleString("fa-IR")} تومان`;
}

function parsePlan(value: unknown): SubscriptionPlan | null {
  const record = asRecord(value);
  if (
    !record ||
    typeof record.plan_key !== "string" ||
    typeof record.title !== "string" ||
    typeof record.duration_months !== "number" ||
    typeof record.price_toman !== "number" ||
    typeof record.is_active !== "boolean"
  ) {
    return null;
  }
  return {
    plan_key: record.plan_key,
    title: record.title,
    duration_months: record.duration_months,
    price_toman: record.price_toman,
    description: typeof record.description === "string"
      ? record.description
      : "",
    is_active: record.is_active,
    sort_order: typeof record.sort_order === "number" ? record.sort_order : 0,
  };
}

function parseOrderResult(value: unknown): OrderResult | null {
  const record = asRecord(value);
  if (!record || typeof record.status !== "string") {
    return null;
  }
  return {
    status: record.status,
    ...(typeof record.order_id === "string"
      ? { order_id: record.order_id }
      : {}),
    ...(typeof record.order_number === "number"
      ? { order_number: record.order_number }
      : {}),
    ...(typeof record.plan_title === "string"
      ? { plan_title: record.plan_title }
      : {}),
    ...(typeof record.list_price_toman === "number"
      ? { list_price_toman: record.list_price_toman }
      : {}),
    ...(typeof record.amount_toman === "number"
      ? { amount_toman: record.amount_toman }
      : {}),
    ...(typeof record.points_used === "number"
      ? { points_used: record.points_used }
      : {}),
    ...(typeof record.point_discount_toman === "number"
      ? { point_discount_toman: record.point_discount_toman }
      : {}),
    ...(typeof record.order_status === "string"
      ? { order_status: record.order_status }
      : {}),
  };
}

function parsePaymentSettings(value: unknown): PaymentSettings | null {
  const record = asRecord(value);
  const settings = asRecord(record?.setting_value);
  const rawCardNumber = settings?.card_number;
  const cardHolder = settings?.card_holder;
  if (typeof rawCardNumber !== "string") {
    return null;
  }
  const cardNumber = rawCardNumber.replace(/[\s-]/g, "");
  if (!/^\d{16}$/.test(cardNumber)) {
    return null;
  }
  return {
    card_number: cardNumber.replace(/(\d{4})(?=\d)/g, "$1-"),
    ...(typeof cardHolder === "string" && cardHolder.trim().length >= 2
      ? { card_holder: cardHolder.trim() }
      : {}),
    ...(typeof settings?.bank_name === "string" &&
        settings.bank_name.trim().length > 0
      ? { bank_name: settings.bank_name.trim() }
      : {}),
  };
}

async function telegramRequest(
  botToken: string,
  method: string,
  payload: JsonRecord,
): Promise<unknown> {
  const response = await fetch(
    `https://api.telegram.org/bot${botToken}/${method}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const responseBody: unknown = await response.json();
  const result = asRecord(responseBody);
  if (!response.ok || result?.ok !== true) {
    console.error(`Telegram ${method} request failed:`, response.status);
    throw new Error("Telegram request failed.");
  }
  return result.result;
}

function sendMessage(
  botToken: string,
  chatId: number,
  text: string,
  keyboard?: InlineKeyboard,
): Promise<unknown> {
  return telegramRequest(botToken, "sendMessage", {
    chat_id: chatId,
    parse_mode: "HTML",
    text,
    ...(keyboard ? { reply_markup: keyboard } : {}),
  });
}

function mainMenuKeyboard(): InlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: "🛍 خرید اشتراک", callback_data: "shop:plans" }],
      [{ text: "🖼 درخواست ویرایش تک‌عکس", callback_data: "edit:start" }],
      [{ text: "📦 سفارش‌های من", callback_data: "shop:orders" }],
      [{ text: "🤝 دعوت دوستان", callback_data: "shop:invite" }],
      [{ text: "⭐ امتیازهای من", callback_data: "shop:points" }],
      [{ text: "🎧 پشتیبانی", callback_data: "shop:support" }],
      [{ text: "📖 راهنمای فعال‌سازی", callback_data: "shop:guide" }],
    ],
  };
}

function backHomeKeyboard(): InlineKeyboard {
  return {
    inline_keyboard: [[{ text: "⌂ منوی اصلی", callback_data: "shop:home" }]],
  };
}

async function ensureTelegramUser(
  context: SupabaseContext,
  user: TelegramUser,
): Promise<{ id: string; isBlocked: boolean }> {
  const { data: existingUser, error: existingUserError } = await context.supabaseAdmin
    .from("telegram_users")
    .select("id")
    .eq("telegram_id", user.id)
    .maybeSingle();
  if (existingUserError) {
    console.error("Telegram user existence lookup failed:", existingUserError.message);
    throw new Error("Telegram user registration failed.");
  }

  const { data, error } = await context.supabaseAdmin
    .from("telegram_users")
    .upsert(
      {
        telegram_id: user.id,
        username: user.username ?? null,
        first_name: user.first_name ?? null,
        last_name: user.last_name ?? null,
        last_seen_at: new Date().toISOString(),
      },
      { onConflict: "telegram_id" },
    )
    .select("id,is_blocked")
    .single();

  if (error || !data || typeof data.id !== "string") {
    console.error(
      "Telegram user upsert failed:",
      error?.message ?? "missing row",
    );
    throw new Error("Telegram user registration failed.");
  }
  if (data.is_blocked !== true) {
    const { data: wallet, error: walletError } = await context.supabaseAdmin.rpc(
      "ensure_telegram_points_wallet",
      {
        p_telegram_id: user.id,
        p_award_welcome: !existingUser,
      },
    );
    if (walletError || asRecord(wallet)?.status !== "ok") {
      console.error(
        "Telegram points wallet initialization failed:",
        walletError?.message ?? "unexpected wallet result",
      );
      throw new Error("Telegram points wallet initialization failed.");
    }
  }
  return { id: data.id, isBlocked: data.is_blocked === true };
}

async function sendWelcome(
  botToken: string,
  chatId: number,
  firstName?: string,
): Promise<void> {
  const greeting = firstName ? `سلام ${escapeHtml(firstName)} عزیز!` : "سلام!";
  await sendMessage(
    botToken,
    chatId,
    `${greeting}\n\nبه <b>عکسش بده</b> خوش آمدی ✨\nاشتراک را از همین ربات بخر، رسید را خصوصی بفرست و پس از تأیید مدیر کد فعال‌سازی را دریافت کن.\n\nکد فقط یک‌بار قابل استفاده است؛ آن را در جای امن نگه دار.`,
    mainMenuKeyboard(),
  );
}

async function loadPlans(
  context: SupabaseContext,
): Promise<SubscriptionPlan[]> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_subscription_plans")
    .select(
      "plan_key,title,duration_months,price_toman,description,is_active,sort_order",
    )
    .eq("is_active", true)
    .order("sort_order", { ascending: true });

  if (error) {
    console.error("Subscription plan query failed:", error.message);
    throw new Error("Could not load subscription plans.");
  }
  return Array.isArray(data)
    ? data.map(parsePlan).filter((plan): plan is SubscriptionPlan =>
      plan !== null
    )
    : [];
}

async function showPlans(
  context: SupabaseContext,
  botToken: string,
  chatId: number,
): Promise<void> {
  const plans = await loadPlans(context);
  if (plans.length === 0) {
    await sendMessage(
      botToken,
      chatId,
      "در حال حاضر پلن فعالی برای خرید وجود ندارد.",
      backHomeKeyboard(),
    );
    return;
  }

  const keyboard: InlineKeyboard = {
    inline_keyboard: plans.map((plan) => [{
      text: `${plan.title} · ${formatToman(plan.price_toman)}`,
      callback_data: `shop:plan:${plan.plan_key}`,
    }]).concat([[{ text: "⌂ منوی اصلی", callback_data: "shop:home" }]]),
  };
  const lines = plans.map((plan) =>
    `✨ <b>${escapeHtml(plan.title)}</b>\n${plan.duration_months} ماه · ${
      formatToman(plan.price_toman)
    }\n${escapeHtml(plan.description)}`
  );
  await sendMessage(
    botToken,
    chatId,
    `<b>پلن اشتراک را انتخاب کن</b>\n\n${lines.join("\n\n")}`,
    keyboard,
  );
}

async function showPlanDetails(
  context: SupabaseContext,
  botToken: string,
  chatId: number,
  userId: string,
  planKey: string,
): Promise<void> {
  if (!/^[a-z0-9_]{2,40}$/.test(planKey)) {
    await sendMessage(
      botToken,
      chatId,
      "این پلن معتبر نیست.",
      backHomeKeyboard(),
    );
    return;
  }
  const plans = await loadPlans(context);
  const plan = plans.find((candidate) => candidate.plan_key === planKey);
  if (!plan) {
    await sendMessage(
      botToken,
      chatId,
      "این پلن دیگر برای خرید فعال نیست.",
      backHomeKeyboard(),
    );
    return;
  }

  const points = await loadPointsBalance(context, userId);
  const redeemablePoints = Math.min(
    points.available,
    Math.ceil(plan.price_toman / 5000),
  );
  const pointDiscount = Math.min(redeemablePoints * 5000, plan.price_toman);
  const pointsSummary = points.available > 0
    ? `\nامتیاز قابل استفاده: <b>${points.available.toLocaleString("fa-IR")}</b> · ارزش هر امتیاز ${formatToman(5000)}`
    : "";
  const pointsOption = redeemablePoints > 0
    ? [{
      text: `استفاده از ${redeemablePoints.toLocaleString("fa-IR")} امتیاز · تخفیف ${formatToman(pointDiscount)}`,
      callback_data: `shop:buy_points:${plan.plan_key}`,
    }]
    : null;

  await sendMessage(
    botToken,
    chatId,
    `<b>${
      escapeHtml(plan.title)
    }</b>\n\nمدت: ${plan.duration_months} ماه\nمبلغ: <b>${
      formatToman(plan.price_toman)
    }</b>\n\n${
      escapeHtml(plan.description)
    }${pointsSummary}\n\nپس از پرداخت، رسید به‌صورت خصوصی برای بررسی ارسال می‌شود.`,
    {
      inline_keyboard: [
        ...(pointsOption ? [pointsOption] : []),
        [{
          text: pointsOption ? "ادامه بدون مصرف امتیاز" : "تأیید و ادامهٔ خرید",
          callback_data: `shop:buy:${plan.plan_key}`,
        }],
        [{ text: "بازگشت به پلن‌ها", callback_data: "shop:plans" }],
        [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
      ],
    },
  );
}

async function loadPaymentSettings(
  context: SupabaseContext,
): Promise<PaymentSettings | null> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_settings")
    .select("setting_value")
    .eq("setting_key", "payment")
    .maybeSingle();
  if (error) {
    console.error("Payment settings query failed:", error.message);
    throw new Error("Could not load payment settings.");
  }
  return parsePaymentSettings(data);
}

async function hasActiveAdmins(context: SupabaseContext): Promise<boolean> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_admins")
    .select("telegram_id")
    .eq("is_active", true)
    .limit(1);
  if (error) {
    console.error("Admin lookup failed:", error.message);
    throw new Error("Could not check payment reviewers.");
  }
  return Array.isArray(data) && data.length > 0;
}

async function canIssueCodes(): Promise<boolean> {
  const key = Deno.env.get("TELEGRAM_CODE_ENCRYPTION_KEY");
  if (!key) {
    return false;
  }
  try {
    await encryptActivationCode("xs000000", "preflight", key);
    return true;
  } catch {
    return false;
  }
}

function orderStatusLabel(status: string): string {
  const labels: Record<string, string> = {
    awaiting_payment: "در انتظار پرداخت",
    payment_submitted: "در انتظار بررسی رسید",
    approved: "پرداخت تأیید شد؛ در حال صدور کد",
    rejected: "پرداخت رد شد",
    completed: "تکمیل‌شده",
    cancelled: "لغوشده",
  };
  return labels[status] ?? "نامشخص";
}

async function sendOrderPaymentInstructions(
  context: SupabaseContext,
  botToken: string,
  chatId: number,
  order: OrderResult,
): Promise<void> {
  if (!order.order_id || !ORDER_ID_PATTERN.test(order.order_id)) {
    throw new Error("Order creation returned an invalid identifier.");
  }
  if (order.order_status !== "awaiting_payment") {
    const status = order.order_status ?? "unknown";
    await sendMessage(
      botToken,
      chatId,
      `سفارش <b>${order.order_number ?? "—"}</b>\nوضعیت: <b>${
        orderStatusLabel(status)
      }</b>\n\nاز بخش «سفارش‌های من» می‌توانی وضعیت را پیگیری کنی.`,
      backHomeKeyboard(),
    );
    return;
  }
  if (
    typeof order.amount_toman !== "number" ||
    !Number.isSafeInteger(order.amount_toman) ||
    order.amount_toman <= 0
  ) {
    throw new Error("Order creation returned an invalid payment amount.");
  }

  const paymentSettings = await loadPaymentSettings(context);
  if (!paymentSettings) {
    await sendMessage(
      botToken,
      chatId,
      "اطلاعات پرداخت هنوز برای خرید تنظیم نشده است. لطفاً کمی بعد دوباره تلاش کن.",
      backHomeKeyboard(),
    );
    return;
  }

  const cardLines = [
    "╭━━━━━━━━━━━━━━━━━━╮",
    "      💳 <b>کارت پرداخت اشتراک</b>",
    "╰━━━━━━━━━━━━━━━━━━╯",
    paymentSettings.bank_name
      ? `🏦 ${escapeHtml(paymentSettings.bank_name)}`
      : null,
    `🔢 شماره کارت:\n<code>${paymentSettings.card_number}</code>`,
    paymentSettings.card_holder
      ? `👤 به نام: <b>${escapeHtml(paymentSettings.card_holder)}</b>`
      : null,
    "",
    order.point_discount_toman && order.points_used
      ? `⭐ تخفیف امتیازی: ${order.points_used.toLocaleString("fa-IR")} امتیاز · <b>${formatToman(order.point_discount_toman)}</b>`
      : null,
    `💰 مبلغ قابل پرداخت:\n<b>${formatToman(order.amount_toman)}</b>`,
  ].filter((line): line is string => line !== null);
  const listPrice = order.list_price_toman ??
    order.amount_toman + (order.point_discount_toman ?? 0);
  await sendMessage(
    botToken,
    chatId,
    `🧾 <b>خلاصهٔ سفارش</b>\nشماره سفارش: <b>${
      order.order_number ?? "—"
    }</b>\nپلن: ${escapeHtml(order.plan_title ?? "اشتراک")}\nمبلغ: <b>${
      formatToman(listPrice)
    }</b>${
      order.points_used && order.point_discount_toman
        ? `\nامتیاز مصرفی پس از تأیید پرداخت: <b>${order.points_used.toLocaleString("fa-IR")}</b> · تخفیف ${formatToman(order.point_discount_toman)}`
        : ""
    }\nمبلغ نهایی: <b>${formatToman(order.amount_toman)}</b>\n\n${
      cardLines.join("\n")
    }\n\nبعد از واریز، شمارهٔ تراکنش را به‌صورت پیام یا تصویر رسید را همین‌جا بفرست. اطلاعات فقط برای بررسی همین سفارش استفاده می‌شود.`,
    {
      inline_keyboard: [
        [{
          text: "📋 کپی شماره کارت",
          copy_text: { text: paymentSettings.card_number.replaceAll("-", "") },
        }],
        [{
          text: "لغو سفارش",
          callback_data: `order:cancel:${order.order_id}`,
        }],
        [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
      ],
    },
  );
}

async function startOrder(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
  planKey: string,
  usePoints: boolean,
): Promise<void> {
  if (!/^[a-z0-9_]{2,40}$/.test(planKey)) {
    await sendMessage(
      botToken,
      user.id,
      "این پلن معتبر نیست.",
      backHomeKeyboard(),
    );
    return;
  }

  const ready = await loadPaymentSettings(context);
  const adminsReady = await hasActiveAdmins(context);
  const encryptionReady = await canIssueCodes();
  if (!ready || !adminsReady || !encryptionReady) {
    await sendMessage(
      botToken,
      user.id,
      "خرید هنوز برای دریافت و بررسی پرداخت آماده نشده است. لطفاً کمی بعد دوباره تلاش کن.",
      backHomeKeyboard(),
    );
    return;
  }

  const { data, error } = await context.supabaseAdmin.rpc(
    "create_telegram_order_with_points",
    {
      p_telegram_id: user.id,
      p_plan_key: planKey,
      p_use_points: usePoints,
    },
  );
  if (error) {
    console.error("Order creation failed:", error.message);
    throw new Error("Could not create the order.");
  }

  const order = parseOrderResult(data);
  if (!order) {
    throw new Error("Order creation returned an invalid response.");
  }
  if (order.status === "plan_unavailable") {
    await sendMessage(
      botToken,
      user.id,
      "این پلن دیگر فعال نیست. فهرست پلن‌ها را دوباره ببین.",
      backHomeKeyboard(),
    );
    return;
  }
  if (
    order.status !== "created" &&
    order.status !== "open_order_exists"
  ) {
    await sendMessage(
      botToken,
      user.id,
      "ثبت سفارش ممکن نشد. دوباره تلاش کن یا از منوی اصلی برگرد.",
      backHomeKeyboard(),
    );
    return;
  }

  if (order.amount_toman === 0) {
    if (
      !order.order_id || !ORDER_ID_PATTERN.test(order.order_id) ||
      typeof order.points_used !== "number" || order.points_used <= 0
    ) {
      throw new Error("Points-only order data is invalid.");
    }
    const { data: redemption, error: redemptionError } = await context.supabaseAdmin.rpc(
      "redeem_telegram_points_order",
      { p_telegram_id: user.id, p_order_id: order.order_id },
    );
    if (redemptionError) {
      console.error("Points-only order redemption failed:", redemptionError.message);
      throw new Error("Could not complete the points-only order.");
    }
    if (redemption !== "approved" && redemption !== "already_approved") {
      await sendMessage(
        botToken,
        user.id,
        "مصرف امتیاز برای این سفارش انجام نشد. موجودی امتیازها و وضعیت سفارش را بررسی کن.",
        backHomeKeyboard(),
      );
      return;
    }
    const admins = await loadActiveAdmins(context);
    if (admins.length === 0) {
      throw new Error("No active admin is available to issue the subscription code.");
    }
    await deliverOrderCode(context, botToken, admins[0], order.order_id);
    return;
  }

  await sendOrderPaymentInstructions(context, botToken, user.id, order);
}

async function showOrders(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
): Promise<void> {
  const { data: profile, error: profileError } = await context.supabaseAdmin
    .from("telegram_users")
    .select("id")
    .eq("telegram_id", user.id)
    .maybeSingle();
  if (profileError) {
    console.error("Order history profile lookup failed:", profileError.message);
    throw new Error("Could not load order history.");
  }
  if (!profile || typeof profile.id !== "string") {
    await sendMessage(
      botToken,
      user.id,
      "هنوز سفارشی ثبت نکرده‌ای.",
      backHomeKeyboard(),
    );
    return;
  }

  const { data: orders, error } = await context.supabaseAdmin
    .from("telegram_orders")
    .select(
      "order_number,plan_title_snapshot,amount_toman,points_used,point_discount_toman,status,created_at",
    )
    .eq("telegram_user_id", profile.id)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) {
    console.error("Order history query failed:", error.message);
    throw new Error("Could not load order history.");
  }
  if (!Array.isArray(orders) || orders.length === 0) {
    await sendMessage(
      botToken,
      user.id,
      "هنوز سفارشی ثبت نکرده‌ای.",
      backHomeKeyboard(),
    );
    return;
  }

  const orderLines = orders.map((value) => {
    const order = asRecord(value);
    if (!order) {
      return null;
    }
    const orderNumber = typeof order.order_number === "number"
      ? order.order_number.toLocaleString("fa-IR")
      : "—";
    const planTitle = typeof order.plan_title_snapshot === "string"
      ? escapeHtml(order.plan_title_snapshot)
      : "اشتراک";
    const amount = typeof order.amount_toman === "number"
      ? order.amount_toman === 0
        ? "تکمیل با امتیاز"
        : formatToman(order.amount_toman)
      : "—";
    const points = typeof order.points_used === "number" && order.points_used > 0
      ? ` · ${order.points_used.toLocaleString("fa-IR")} امتیاز مصرف‌شده`
      : "";
    const status = typeof order.status === "string"
      ? orderStatusLabel(order.status)
      : "نامشخص";
    const date = typeof order.created_at === "string"
      ? new Date(order.created_at).toLocaleDateString("fa-IR")
      : "—";
    return `• <b>#${orderNumber}</b> · ${planTitle}\n  ${amount}${points} · ${status} · ${date}`;
  }).filter((line): line is string => line !== null);

  await sendMessage(
    botToken,
    user.id,
    `<b>سفارش‌های تو</b>\n\n${
      orderLines.join("\n\n")
    }\n\nکدهای ارسال‌شده از این بخش قابل بازیابی نیستند.`,
    backHomeKeyboard(),
  );
}

async function showReferral(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
): Promise<void> {
  const { data: profile, error: profileError } = await context.supabaseAdmin
    .from("telegram_users")
    .select("id,referral_code")
    .eq("telegram_id", user.id)
    .maybeSingle();
  if (
    profileError ||
    !profile ||
    typeof profile.id !== "string" ||
    typeof profile.referral_code !== "string"
  ) {
    console.error(
      "Referral profile lookup failed:",
      profileError?.message ?? "missing profile",
    );
    throw new Error("Could not load referral details.");
  }

  const { count, error } = await context.supabaseAdmin
    .from("telegram_users")
    .select("id", { count: "exact", head: true })
    .eq("referred_by", profile.id);
  if (error) {
    console.error("Referral count query failed:", error.message);
    throw new Error("Could not load referral count.");
  }

  const [points, { data: loyaltyRules, error: rulesError }] = await Promise.all([
    loadPointsBalance(context, profile.id),
    context.supabaseAdmin
      .from("telegram_loyalty_rules")
      .select("referral_signup_points")
      .eq("singleton", true)
      .single(),
  ]);
  if (rulesError) {
    console.error("Referral reward rule lookup failed:", rulesError.message);
    throw new Error("Could not load referral reward details.");
  }

  const inviteLink = `https://t.me/Axseshbot?start=${profile.referral_code}`;
  const shareUrl = `https://t.me/share/url?url=${
    encodeURIComponent(inviteLink)
  }&text=${encodeURIComponent("اپ عکسش بده را ببین!")}`;
  await sendMessage(
    botToken,
    user.id,
    `<b>لینک دعوت اختصاصی تو</b>\n\n<code>${inviteLink}</code>\n\nتعداد افرادی که با لینک تو وارد ربات شده‌اند: <b>${
      (count ?? 0).toLocaleString("fa-IR")
    }</b>\nامتیاز قابل استفاده: <b>${
      points.available.toLocaleString("fa-IR")
    }</b>\n\nبا هر دعوت معتبر <b>${
      Number(loyaltyRules.referral_signup_points).toLocaleString("fa-IR")
    } امتیاز</b> می‌گیری؛ هر امتیاز <b>${formatToman(5000)}</b> اعتبار خرید است.`,
    {
      inline_keyboard: [
        [{ text: "اشتراک‌گذاری لینک", url: shareUrl }],
        [{ text: "⭐ مشاهدهٔ امتیازها", callback_data: "shop:points" }],
        [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
      ],
    },
  );
}

const supportCategories: Record<string, string> = {
  purchase: "خرید اشتراک",
  payment: "پرداخت",
  activation: "کد فعال‌سازی",
  app: "اپلیکیشن",
  points: "امتیازها",
  other: "سایر موارد",
};

function supportTicketKeyboard(ticketId: string): InlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: "💬 مشاهدهٔ گفت‌وگو", callback_data: `support:ticket:${ticketId}` }],
      [{ text: "بستن درخواست", callback_data: `support:close:${ticketId}` }],
      [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
    ],
  };
}

async function loadPointsBalance(
  context: SupabaseContext,
  userId: string,
): Promise<{ balance: number; reserved: number; available: number }> {
  const [{ data: wallet, error: walletError }, { data: orders, error: ordersError }] =
    await Promise.all([
      context.supabaseAdmin
        .from("telegram_points_wallets")
        .select("balance")
        .eq("telegram_user_id", userId)
        .maybeSingle(),
      context.supabaseAdmin
        .from("telegram_orders")
        .select("points_used")
        .eq("telegram_user_id", userId)
        .in("status", ["awaiting_payment", "payment_submitted"]),
    ]);
  if (walletError || ordersError) {
    console.error("Points balance lookup failed:", walletError?.message ?? ordersError?.message);
    throw new Error("Could not load available points.");
  }
  const balance = Number(wallet?.balance ?? 0);
  const reserved = (orders ?? []).reduce(
    (total, order) => total + Number(order.points_used ?? 0),
    0,
  );
  if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(reserved)) {
    throw new Error("Points balance returned an invalid value.");
  }
  return { balance, reserved, available: Math.max(balance - reserved, 0) };
}

async function showPoints(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
  userId: string,
): Promise<void> {
  const [{ data: wallet, error: walletError }, { data: transactions, error }] =
    await Promise.all([
      context.supabaseAdmin
        .from("telegram_points_wallets")
        .select("balance,lifetime_earned,lifetime_spent")
        .eq("telegram_user_id", userId)
        .maybeSingle(),
      context.supabaseAdmin
        .from("telegram_points_transactions")
        .select("amount,description")
        .eq("telegram_user_id", userId)
        .order("created_at", { ascending: false })
        .limit(5),
    ]);
  if (walletError || error) {
    console.error("Points history lookup failed:", walletError?.message ?? error?.message);
    throw new Error("Could not load points history.");
  }
  const { data: loyaltyRules, error: rulesError } = await context.supabaseAdmin
    .from("telegram_loyalty_rules")
    .select("referral_signup_points")
    .eq("singleton", true)
    .single();
  if (rulesError) {
    console.error("Referral reward rule lookup failed:", rulesError.message);
    throw new Error("Could not load referral reward details.");
  }
  const { reserved, available } = await loadPointsBalance(context, userId);
  const earned = Number(wallet?.lifetime_earned ?? 0);
  const spent = Number(wallet?.lifetime_spent ?? 0);
  const history = (transactions ?? []).map((entry) => {
    const amount = Number(entry.amount);
    return `• ${escapeHtml(String(entry.description))}: ${
      amount > 0 ? "+" : ""
    }${amount.toLocaleString("fa-IR")}`;
  });
  await sendMessage(
    botToken,
    user.id,
    `<b>باشگاه امتیاز</b>\n\nامتیاز قابل استفاده: <b>${available.toLocaleString("fa-IR")}</b> · معادل ${formatToman(available * 5000)}\nامتیاز رزروشده برای سفارش باز: ${
      reserved.toLocaleString("fa-IR")
    }\nارزش هر امتیاز: ${formatToman(5000)}\nدریافتی: ${
      earned.toLocaleString("fa-IR")
    } · مصرفی: ${spent.toLocaleString("fa-IR")}\n\n${
      history.length
        ? `<b>تراکنش‌های اخیر</b>\n${history.join("\n")}`
        : "هنوز تراکنش امتیازی نداری."
    }\n\nهر دعوت معتبر ${
      Number(loyaltyRules.referral_signup_points).toLocaleString("fa-IR")
    } امتیاز (معادل ${formatToman(Number(loyaltyRules.referral_signup_points) * 5000)}) پاداش دارد. هنگام خرید می‌توانی از امتیازها برای تخفیف استفاده کنی.`,
    {
      inline_keyboard: [
        [{ text: "🤝 دعوت دوستان", callback_data: "shop:invite" }],
        [{ text: "🎧 پشتیبانی", callback_data: "shop:support" }],
        [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
      ],
    },
  );
}

async function showSupportCategories(
  botToken: string,
  chatId: number,
): Promise<void> {
  await sendMessage(
    botToken,
    chatId,
    "<b>پشتیبانی</b>\nموضوع درخواست را انتخاب کن. پیام، تصویر یا فایل ارسالی فقط برای مدیران پشتیبانی فرستاده می‌شود.",
    {
      inline_keyboard: [
        [{ text: "🛍 خرید اشتراک", callback_data: "support:category:purchase" }],
        [{ text: "💳 پرداخت", callback_data: "support:category:payment" }],
        [{ text: "🔑 کد فعال‌سازی", callback_data: "support:category:activation" }],
        [{ text: "📱 اپلیکیشن", callback_data: "support:category:app" }],
        [{ text: "⭐ امتیازها", callback_data: "support:category:points" }],
        [{ text: "سایر موارد", callback_data: "support:category:other" }],
        [{ text: "📂 درخواست‌های من", callback_data: "shop:support" }],
        [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
      ],
    },
  );
}

async function openSupportTicket(
  context: SupabaseContext,
  botToken: string,
  telegramId: number,
  category: string,
): Promise<void> {
  if (!(category in supportCategories)) {
    await sendMessage(botToken, telegramId, "دسته‌بندی پشتیبانی معتبر نیست.", backHomeKeyboard());
    return;
  }
  const { data, error } = await context.supabaseAdmin.rpc(
    "open_telegram_support_ticket",
    { p_telegram_id: telegramId, p_category: category },
  );
  if (error) {
    console.error("Support ticket creation failed:", error.message);
    throw new Error("Could not open support ticket.");
  }
  const result = asRecord(data);
  if (!result || typeof result.ticket_id !== "string" ||
      typeof result.ticket_number !== "number") {
    throw new Error("Support ticket creation returned invalid data.");
  }
  await sendMessage(
    botToken,
    telegramId,
    result.status === "already_open"
      ? `درخواست باز <b>#${result.ticket_number}</b> وجود دارد. موضوع: ${
        escapeHtml(supportCategories[String(result.category)] ?? "پشتیبانی")
      }.\n${
        result.ticket_status === "awaiting_admin"
          ? "پیام قبلی برای مدیر فرستاده شده؛ تا دریافت پاسخ منتظر بمان."
          : "پیام یا تصویر/فایل موردنظرت را همین‌جا بفرست."
      }`
      : `درخواست <b>#${result.ticket_number}</b> برای «${
        escapeHtml(supportCategories[category])
      }» ثبت شد.\nحالا پیام، تصویر یا فایل موردنظرت را بفرست.`,
    supportTicketKeyboard(result.ticket_id),
  );
}

async function showSupportTickets(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
  userId: string,
): Promise<void> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_support_tickets")
    .select("id,ticket_number,category,status")
    .eq("telegram_user_id", userId)
    .order("updated_at", { ascending: false })
    .limit(10);
  if (error) {
    console.error("Support history lookup failed:", error.message);
    throw new Error("Could not load support history.");
  }
  if (!data?.length) {
    await showSupportCategories(botToken, user.id);
    return;
  }
  const statusLabel = (status: string) => status === "closed"
    ? "بسته"
    : status === "awaiting_admin"
    ? "در انتظار پاسخ مدیر"
    : "در انتظار پیام شما";
  const lines = data.map((ticket) =>
    `• <b>#${ticket.ticket_number}</b> · ${
      escapeHtml(supportCategories[ticket.category] ?? "پشتیبانی")
    } · ${statusLabel(ticket.status)}`
  );
  const buttons = data.slice(0, 5).map((ticket) => [{
    text: `#${ticket.ticket_number} · گفت‌وگو`,
    callback_data: `support:ticket:${ticket.id}`,
  }]);
  buttons.push([{ text: "➕ درخواست جدید", callback_data: "shop:support_new" }]);
  buttons.push([{ text: "⌂ منوی اصلی", callback_data: "shop:home" }]);
  await sendMessage(
    botToken,
    user.id,
    `<b>درخواست‌های پشتیبانی تو</b>\n\n${lines.join("\n")}`,
    { inline_keyboard: buttons },
  );
}

async function showSupportTicket(
  context: SupabaseContext,
  botToken: string,
  telegramId: number,
  userId: string,
  ticketId: string,
): Promise<void> {
  if (!ORDER_ID_PATTERN.test(ticketId)) {
    await sendMessage(botToken, telegramId, "شناسهٔ درخواست معتبر نیست.", backHomeKeyboard());
    return;
  }
  const { data: ticket, error: ticketError } = await context.supabaseAdmin
    .from("telegram_support_tickets")
    .select("id,ticket_number,category,status")
    .eq("id", ticketId)
    .eq("telegram_user_id", userId)
    .maybeSingle();
  if (ticketError || !ticket) {
    if (ticketError) console.error("Support ticket lookup failed:", ticketError.message);
    await sendMessage(botToken, telegramId, "این درخواست پیدا نشد.", backHomeKeyboard());
    return;
  }
  const { data: messages, error } = await context.supabaseAdmin
    .from("telegram_support_messages")
    .select("sender_type,body,media_type")
    .eq("ticket_id", ticketId)
    .order("created_at", { ascending: false })
    .limit(10);
  if (error) {
    console.error("Support conversation lookup failed:", error.message);
    throw new Error("Could not load the support conversation.");
  }
  const history = (messages ?? []).reverse().map((message) => {
    const sender = message.sender_type === "admin" ? "پشتیبانی" : "شما";
    const body = typeof message.body === "string" ? escapeHtml(message.body) : "";
    const media = message.media_type === "photo" ? " [تصویر]" : message.media_type === "document" ? " [فایل]" : "";
    return `• <b>${sender}:</b> ${body}${media}`;
  });
  const status = ticket.status === "closed"
    ? "بسته"
    : ticket.status === "awaiting_admin"
    ? "در انتظار پاسخ مدیر"
    : "در انتظار پیام شما";
  await sendMessage(
    botToken,
    telegramId,
    `<b>درخواست #${ticket.ticket_number}</b> · ${
      escapeHtml(supportCategories[ticket.category] ?? "پشتیبانی")
    }\nوضعیت: ${status}\n\n${
      history.length ? history.join("\n") : "هنوز پیامی در این درخواست ثبت نشده است."
    }\n\n${
      ticket.status === "awaiting_customer"
        ? "برای ادامهٔ گفت‌وگو، پیام یا تصویر/فایل را همین‌جا بفرست."
        : ""
    }`,
    supportTicketKeyboard(ticket.id),
  );
}

async function notifyAdminsOfSupportMessage(
  context: SupabaseContext,
  botToken: string,
  ticketId: string,
  body: string | null,
  mediaFileId: string | null,
  mediaType: "photo" | "document" | null,
): Promise<void> {
  const { data: ticket, error: ticketError } = await context.supabaseAdmin
    .from("telegram_support_tickets")
    .select("ticket_number,category,telegram_user_id")
    .eq("id", ticketId)
    .maybeSingle();
  if (ticketError || !ticket) {
    console.error("Support notification ticket lookup failed:", ticketError?.message);
    throw new Error("Could not load support ticket notification.");
  }
  const [{ data: customer, error: userError }, admins] = await Promise.all([
    context.supabaseAdmin
      .from("telegram_users")
      .select("telegram_id,first_name,username")
      .eq("id", String(ticket.telegram_user_id))
      .maybeSingle(),
    loadActiveAdmins(context),
  ]);
  if (userError || !customer || admins.length === 0) {
    console.error("Support notification recipient lookup failed:", userError?.message);
    throw new Error("Could not load support notification recipients.");
  }
  const customerInfo = [
    typeof customer.first_name === "string" ? customer.first_name : "",
    typeof customer.username === "string" ? `@${customer.username}` : "",
  ].filter(Boolean).map(escapeHtml).join(" · ") || "بدون نام";
  const details =
    `🎧 <b>پیام پشتیبانی جدید</b>\nدرخواست: <b>#${ticket.ticket_number}</b>\nموضوع: ${
      escapeHtml(supportCategories[String(ticket.category)] ?? "پشتیبانی")
    }\nکاربر: ${customerInfo}\nشناسه: <code>${customer.telegram_id}</code>\n\n${
      escapeHtml(body ?? (mediaType === "photo" ? "تصویر پیوست شد." : "فایل پیوست شد."))
    }`;
  const keyboard: InlineKeyboard = {
    inline_keyboard: [[{
      text: "بازکردن پنل پشتیبانی",
      url: "https://alikakaii194-rgb.github.io/Aksesha-bede/?admin=1",
    }]],
  };
  const deliver = async (adminId: number) => {
    if (mediaFileId && mediaType === "photo") {
      await telegramRequest(botToken, "sendPhoto", { chat_id: adminId, photo: mediaFileId });
    } else if (mediaFileId && mediaType === "document") {
      await telegramRequest(botToken, "sendDocument", {
        chat_id: adminId,
        document: mediaFileId,
      });
    }
    await sendMessage(botToken, adminId, details, keyboard);
  };
  const results = await Promise.allSettled(admins.map(deliver));
  if (results.some((result) => result.status === "rejected")) {
    console.error("One or more support notifications failed.");
    throw new Error("Could not notify support admins.");
  }
}

async function handleSupportMessage(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
  userId: string,
  message: TelegramMessage,
  updateId: number,
): Promise<boolean> {
  const { data: ticket, error } = await context.supabaseAdmin
    .from("telegram_support_tickets")
    .select("id,ticket_number,status")
    .eq("telegram_user_id", userId)
    .neq("status", "closed")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("Open support ticket lookup failed:", error.message);
    throw new Error("Could not load open support ticket.");
  }
  if (!ticket) return false;
  const mediaFileId = message.photo?.at(-1)?.file_id ??
    message.document?.file_id ?? null;
  const body = message.text?.trim() || message.caption?.trim() || null;
  const mediaType: "photo" | "document" | null = message.photo?.length
    ? "photo"
    : message.document
    ? "document"
    : null;
  const { data: result, error: submitError } = await context.supabaseAdmin.rpc(
    "add_telegram_support_message",
    {
      p_telegram_id: user.id,
      p_ticket_id: ticket.id,
      p_body: body,
      p_media_file_id: mediaFileId,
      p_media_type: mediaType,
      p_source_update_id: updateId,
    },
  );
  if (submitError) {
    console.error("Support message submission failed:", submitError.message);
    throw new Error("Could not submit support message.");
  }
  if (result === "invalid_message") {
    await sendMessage(
      botToken,
      user.id,
      "پیام باید متن، تصویر یا فایل باشد. متن حداکثر ۴۰۰۰ نویسه است.",
      supportTicketKeyboard(ticket.id),
    );
    return true;
  }
  if (result === "submitted" || result === "already_submitted") {
    const { data: savedMessage, error: savedMessageError } = await context.supabaseAdmin
      .from("telegram_support_messages")
      .select("body,media_file_id,media_type,admins_notified_at")
      .eq("source_update_id", updateId)
      .eq("ticket_id", ticket.id)
      .maybeSingle();
    if (savedMessageError || !savedMessage) {
      console.error("Support message retry lookup failed:", savedMessageError?.message);
      throw new Error("Could not reload support message.");
    }
    if (!savedMessage.admins_notified_at) {
      await notifyAdminsOfSupportMessage(
        context,
        botToken,
        ticket.id,
        savedMessage.body,
        savedMessage.media_file_id,
        savedMessage.media_type,
      );
      const { error: notificationError } = await context.supabaseAdmin
        .from("telegram_support_messages")
        .update({ admins_notified_at: new Date().toISOString() })
        .eq("source_update_id", updateId)
        .eq("ticket_id", ticket.id);
      if (notificationError) {
        console.error("Support notification status update failed:", notificationError.message);
        throw new Error("Could not record support notification.");
      }
    }
    if (result === "submitted") {
      await sendMessage(
        botToken,
        user.id,
        `پیام درخواست #${ticket.ticket_number} برای پشتیبانی ارسال شد.`,
        supportTicketKeyboard(ticket.id),
      );
    }
  } else if (result === "awaiting_admin") {
    await sendMessage(
      botToken,
      user.id,
      `درخواست #${ticket.ticket_number} در انتظار پاسخ مدیر است. برای موضوع دیگری ابتدا این درخواست را ببند.`,
      supportTicketKeyboard(ticket.id),
    );
  } else {
    await sendMessage(botToken, user.id, "پیام ثبت نشد؛ وضعیت درخواست را بررسی کن.");
  }
  return true;
}

async function closeSupportTicket(
  context: SupabaseContext,
  botToken: string,
  telegramId: number,
  ticketId: string,
): Promise<void> {
  if (!ORDER_ID_PATTERN.test(ticketId)) {
    await sendMessage(botToken, telegramId, "شناسهٔ درخواست معتبر نیست.", backHomeKeyboard());
    return;
  }
  const { data, error } = await context.supabaseAdmin.rpc(
    "close_telegram_support_ticket",
    { p_ticket_id: ticketId, p_customer_telegram_id: telegramId },
  );
  if (error) {
    console.error("Support ticket close failed:", error.message);
    throw new Error("Could not close support ticket.");
  }
  await sendMessage(
    botToken,
    telegramId,
    data === "closed" || data === "already_closed"
      ? "درخواست پشتیبانی بسته شد."
      : "درخواست پیدا نشد یا قابل بستن نیست.",
    mainMenuKeyboard(),
  );
}

async function cancelOrder(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
  orderId: string,
): Promise<void> {
  if (!ORDER_ID_PATTERN.test(orderId)) {
    await sendMessage(
      botToken,
      user.id,
      "شناسهٔ سفارش معتبر نیست.",
      backHomeKeyboard(),
    );
    return;
  }
  const { data, error } = await context.supabaseAdmin.rpc(
    "cancel_telegram_order",
    {
      p_telegram_id: user.id,
      p_order_id: orderId,
    },
  );
  if (error) {
    console.error("Order cancellation failed:", error.message);
    throw new Error("Could not cancel the order.");
  }
  await sendMessage(
    botToken,
    user.id,
    data === "cancelled"
      ? "سفارش لغو شد. هر زمان خواستی می‌توانی پلن دیگری انتخاب کنی."
      : "این سفارش قابل لغو نیست؛ ممکن است پرداخت آن ارسال یا بررسی شده باشد.",
    mainMenuKeyboard(),
  );
}

async function loadLatestOpenOrder(
  context: SupabaseContext,
  userId: string,
): Promise<JsonRecord | null> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_orders")
    .select("id,order_number,plan_title_snapshot,amount_toman,status")
    .eq("telegram_user_id", userId)
    .in("status", ["awaiting_payment", "payment_submitted", "approved"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) {
    console.error("Open order lookup failed:", error.message);
    throw new Error("Could not load the current order.");
  }
  return asRecord(data);
}

async function loadActiveAdmins(
  context: SupabaseContext,
): Promise<number[]> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_admins")
    .select("telegram_id")
    .eq("is_active", true);
  if (error) {
    console.error("Admin list query failed:", error.message);
    throw new Error("Could not load payment reviewers.");
  }
  return Array.isArray(data)
    ? data.flatMap((entry) => {
      const record = asRecord(entry);
      return typeof record?.telegram_id === "number" &&
          Number.isSafeInteger(record.telegram_id) &&
          record.telegram_id > 0
        ? [record.telegram_id]
        : [];
    })
    : [];
}

async function notifyAdminsOfPayment(
  context: SupabaseContext,
  botToken: string,
  orderId: string,
): Promise<void> {
  const { data: orderData, error: orderError } = await context.supabaseAdmin
    .from("telegram_orders")
    .select(
      "id,order_number,telegram_user_id,plan_title_snapshot,amount_toman",
    )
    .eq("id", orderId)
    .maybeSingle();
  if (orderError || !orderData) {
    console.error(
      "Payment notification order lookup failed:",
      orderError?.message,
    );
    throw new Error("Could not load the payment order.");
  }

  const order = asRecord(orderData);
  if (
    !order ||
    typeof order.telegram_user_id !== "string" ||
    typeof order.order_number !== "number"
  ) {
    throw new Error("Payment notification order data is invalid.");
  }
  const [userResult, paymentResult, admins] = await Promise.all([
    context.supabaseAdmin
      .from("telegram_users")
      .select("telegram_id,username,first_name")
      .eq("id", order.telegram_user_id)
      .maybeSingle(),
    context.supabaseAdmin
      .from("telegram_payment_submissions")
      .select("transaction_reference,receipt_file_id,customer_note")
      .eq("order_id", orderId)
      .maybeSingle(),
    loadActiveAdmins(context),
  ]);
  if (userResult.error || paymentResult.error) {
    console.error(
      "Payment notification details query failed:",
      userResult.error?.message ?? paymentResult.error?.message,
    );
    throw new Error("Could not load payment notification details.");
  }
  if (!userResult.data || !paymentResult.data || admins.length === 0) {
    throw new Error("Payment reviewers or payment details are unavailable.");
  }
  const customer = asRecord(userResult.data);
  const payment = asRecord(paymentResult.data);
  if (
    !customer ||
    typeof customer.telegram_id !== "number" ||
    !payment
  ) {
    throw new Error("Payment notification details are invalid.");
  }

  const customerName = [
    typeof customer.first_name === "string" ? customer.first_name : "",
    typeof customer.username === "string" ? `@${customer.username}` : "",
  ].filter(Boolean).map(escapeHtml).join(" · ") || "بدون نام";
  const transaction = typeof payment.transaction_reference === "string"
    ? `\nشماره تراکنش: <code>${
      escapeHtml(payment.transaction_reference)
    }</code>`
    : "";
  const note = typeof payment.customer_note === "string"
    ? `\nتوضیح مشتری: ${escapeHtml(payment.customer_note)}`
    : "";
  const reviewKeyboard: InlineKeyboard = {
    inline_keyboard: [[
      {
        text: "✅ تأیید و صدور کد",
        callback_data: `payment:approve:${orderId}`,
      },
      { text: "❌ رد پرداخت", callback_data: `payment:reject:${orderId}` },
    ]],
  };
  const caption =
    `🔔 <b>رسید جدید برای بررسی</b>\nسفارش: <b>#${order.order_number}</b>\nپلن: ${
      escapeHtml(String(order.plan_title_snapshot))
    }\nمبلغ: <b>${
      formatToman(Number(order.amount_toman))
    }</b>\nمشتری: ${customerName}\nشناسه تلگرام: <code>${customer.telegram_id}</code>${transaction}${note}`;

  const photoFileId = typeof payment.receipt_file_id === "string"
    ? payment.receipt_file_id
    : null;
  const sendToAdmin = (adminId: number) =>
    photoFileId
      ? telegramRequest(botToken, "sendPhoto", {
        chat_id: adminId,
        photo: photoFileId,
        caption,
        parse_mode: "HTML",
        reply_markup: reviewKeyboard,
      })
      : sendMessage(botToken, adminId, caption, reviewKeyboard);
  const results = await Promise.allSettled(admins.map(sendToAdmin));
  if (results.some((result) => result.status === "rejected")) {
    console.error("One or more private payment-review notifications failed.");
    throw new Error("Payment review notification failed.");
  }
}

async function submitPaymentMessage(
  context: SupabaseContext,
  botToken: string,
  user: TelegramUser,
  telegramUserId: string,
  message: TelegramMessage,
): Promise<void> {
  const openOrder = await loadLatestOpenOrder(context, telegramUserId);
  if (!openOrder || typeof openOrder.id !== "string") {
    await sendMessage(
      botToken,
      user.id,
      "برای ارسال رسید، اول از منوی خرید یک سفارش بساز.",
      mainMenuKeyboard(),
    );
    return;
  }

  if (openOrder.status === "payment_submitted") {
    const { data: payment, error } = await context.supabaseAdmin
      .from("telegram_payment_submissions")
      .select("transaction_reference,receipt_file_id")
      .eq("order_id", openOrder.id)
      .maybeSingle();
    if (error) {
      console.error("Payment submission lookup failed:", error.message);
      throw new Error("Could not check the submitted payment.");
    }
    const savedPayment = asRecord(payment);
    const incomingPhoto = message.photo?.at(-1)?.file_id;
    const matchesExisting = (typeof message.text === "string" &&
      message.text.trim() === savedPayment?.transaction_reference) ||
      (typeof incomingPhoto === "string" &&
        incomingPhoto === savedPayment?.receipt_file_id);
    if (matchesExisting) {
      await notifyAdminsOfPayment(context, botToken, openOrder.id);
    }
    await sendMessage(
      botToken,
      user.id,
      "اطلاعات پرداخت این سفارش قبلاً دریافت شده و در انتظار بررسی مدیر است.",
      backHomeKeyboard(),
    );
    return;
  }

  if (openOrder.status !== "awaiting_payment") {
    await sendMessage(
      botToken,
      user.id,
      `وضعیت سفارش: <b>${
        orderStatusLabel(String(openOrder.status))
      }</b>. برای راهنمایی بیشتر از منوی اصلی استفاده کن.`,
      mainMenuKeyboard(),
    );
    return;
  }

  const receiptFileId = message.photo?.at(-1)?.file_id ?? null;
  const transactionReference = typeof message.text === "string"
    ? message.text.trim()
    : null;
  const customerNote = message.caption?.trim() || null;
  if (
    (!receiptFileId && !transactionReference) ||
    (transactionReference !== null &&
      (transactionReference.length > 120 ||
        transactionReference.startsWith("/")))
  ) {
    await sendMessage(
      botToken,
      user.id,
      "فقط شمارهٔ تراکنش (حداکثر ۱۲۰ نویسه) یا تصویر رسید پرداخت را بفرست.",
      backHomeKeyboard(),
    );
    return;
  }

  const { data, error } = await context.supabaseAdmin.rpc(
    "submit_telegram_payment",
    {
      p_telegram_id: user.id,
      p_order_id: openOrder.id,
      p_transaction_reference: receiptFileId ? null : transactionReference,
      p_receipt_file_id: receiptFileId,
      p_customer_note: customerNote,
    },
  );
  if (error) {
    console.error("Payment submission failed:", error.message);
    throw new Error("Could not submit payment details.");
  }
  if (data === "duplicate_submission") {
    await sendMessage(
      botToken,
      user.id,
      "این شماره تراکنش قبلاً برای سفارش دیگری ثبت شده است. لطفاً اطلاعات درست را بررسی و ارسال کن.",
      backHomeKeyboard(),
    );
    return;
  }
  if (data !== "submitted") {
    await sendMessage(
      botToken,
      user.id,
      "اطلاعات پرداخت ثبت نشد؛ شاید وضعیت سفارش تغییر کرده باشد. وضعیت را از بخش سفارش‌ها بررسی کن.",
      mainMenuKeyboard(),
    );
    return;
  }

  await notifyAdminsOfPayment(context, botToken, openOrder.id);
  await sendMessage(
    botToken,
    user.id,
    `رسید سفارش <b>#${openOrder.order_number}</b> دریافت شد و برای بررسی خصوصی ارسال شد. نتیجه از همین ربات به تو خبر داده می‌شود.`,
    mainMenuKeyboard(),
  );
}

async function showGuide(
  botToken: string,
  chatId: number,
): Promise<void> {
  await sendMessage(
    botToken,
    chatId,
    "<b>راهنمای خرید و فعال‌سازی</b>\n۱. پلن را انتخاب و سفارش را تأیید کن.\n۲. مبلغ نمایش‌داده‌شده را به کارت اعلام‌شده واریز کن.\n۳. شمارهٔ تراکنش یا تصویر رسید را در همین گفت‌وگوی خصوصی بفرست.\n۴. پس از تأیید پرداخت، کد را در اپ وارد کن.\n\nکد فعال‌سازی یک‌بارمصرف است و پس از مصرف یا حذف اطلاعات اپ قابل بازیابی نیست.",
    backHomeKeyboard(),
  );
}

type PhotoEditRequest = {
  id: string;
  status: "awaiting_photo" | "awaiting_description";
  photo_file_id: string | null;
};

async function loadPendingPhotoEditRequest(
  context: SupabaseContext,
  telegramUserId: string,
): Promise<PhotoEditRequest | null> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_photo_edit_requests")
    .select("id,status,photo_file_id")
    .eq("telegram_user_id", telegramUserId)
    .in("status", ["awaiting_photo", "awaiting_description"])
    .maybeSingle();
  if (error) {
    console.error("Pending photo-edit request lookup failed:", error.message);
    throw new Error("Could not load the photo-edit request.");
  }
  const request = asRecord(data);
  if (
    !request ||
    typeof request.id !== "string" ||
    (request.status !== "awaiting_photo" &&
      request.status !== "awaiting_description")
  ) {
    return null;
  }
  return {
    id: request.id,
    status: request.status,
    photo_file_id: typeof request.photo_file_id === "string"
      ? request.photo_file_id
      : null,
  };
}

function photoEditCancelKeyboard(requestId: string): InlineKeyboard {
  return {
    inline_keyboard: [
      [{ text: "لغو درخواست", callback_data: `edit:cancel:${requestId}` }],
      [{ text: "⌂ منوی اصلی", callback_data: "shop:home" }],
    ],
  };
}

async function promptForPhotoEditStep(
  botToken: string,
  chatId: number,
  request: PhotoEditRequest,
): Promise<void> {
  const prompt = request.status === "awaiting_photo"
    ? "برای برآورد هزینه، عکس موردنظرت را بفرست. می‌توانی توضیح ویرایش را در کپشن همان عکس بنویسی؛ اگر جداگانه بفرستی هم از تو می‌پرسم."
    : "عکس دریافت شد. حالا در یک پیام کوتاه توضیح بده چه ویرایشی می‌خواهی (حداکثر ۸۰۰ نویسه).";
  await sendMessage(
    botToken,
    chatId,
    `<b>درخواست ویرایش تک‌عکس</b>\n${prompt}\n\nعکس و توضیحت خصوصی برای مدیر ارسال می‌شود تا هزینه را اعلام کند.`,
    photoEditCancelKeyboard(request.id),
  );
}

async function startPhotoEditRequest(
  context: SupabaseContext,
  botToken: string,
  chatId: number,
  telegramUserId: string,
): Promise<void> {
  if (!(await hasActiveAdmins(context))) {
    await sendMessage(
      botToken,
      chatId,
      "درخواست ویرایش تک‌عکس هنوز برای دریافت سفارش آماده نیست. لطفاً کمی بعد دوباره تلاش کن.",
      backHomeKeyboard(),
    );
    return;
  }

  const existing = await loadPendingPhotoEditRequest(context, telegramUserId);
  if (existing) {
    await promptForPhotoEditStep(botToken, chatId, existing);
    return;
  }

  const { data, error } = await context.supabaseAdmin
    .from("telegram_photo_edit_requests")
    .insert({
      telegram_user_id: telegramUserId,
      status: "awaiting_photo",
    })
    .select("id,status,photo_file_id")
    .single();
  if (error) {
    if (error.code === "23505") {
      const current = await loadPendingPhotoEditRequest(
        context,
        telegramUserId,
      );
      if (current) {
        await promptForPhotoEditStep(botToken, chatId, current);
        return;
      }
    }
    console.error("Photo-edit request creation failed:", error.message);
    throw new Error("Could not create the photo-edit request.");
  }

  const request = asRecord(data);
  if (
    !request ||
    typeof request.id !== "string" ||
    request.status !== "awaiting_photo"
  ) {
    throw new Error("Photo-edit request creation returned invalid data.");
  }
  await promptForPhotoEditStep(botToken, chatId, {
    id: request.id,
    status: "awaiting_photo",
    photo_file_id: null,
  });
}

async function cancelPhotoEditRequest(
  context: SupabaseContext,
  botToken: string,
  chatId: number,
  telegramUserId: string,
  requestId: string,
): Promise<void> {
  if (!ORDER_ID_PATTERN.test(requestId)) {
    await sendMessage(botToken, chatId, "شناسهٔ درخواست معتبر نیست.");
    return;
  }
  const { data, error } = await context.supabaseAdmin
    .from("telegram_photo_edit_requests")
    .update({ status: "cancelled", updated_at: new Date().toISOString() })
    .eq("id", requestId)
    .eq("telegram_user_id", telegramUserId)
    .in("status", ["awaiting_photo", "awaiting_description"])
    .select("id")
    .maybeSingle();
  if (error) {
    console.error("Photo-edit request cancellation failed:", error.message);
    throw new Error("Could not cancel the photo-edit request.");
  }
  await sendMessage(
    botToken,
    chatId,
    data ? "درخواست ویرایش لغو شد." : "این درخواست دیگر قابل لغو نیست.",
    mainMenuKeyboard(),
  );
}

async function notifyAdminsOfPhotoEditRequest(
  context: SupabaseContext,
  botToken: string,
  requestId: string,
  photoFileId: string,
  description: string,
): Promise<void> {
  const { data: request, error: requestError } = await context.supabaseAdmin
    .from("telegram_photo_edit_requests")
    .select("telegram_user_id")
    .eq("id", requestId)
    .maybeSingle();
  if (requestError || !request) {
    console.error(
      "Photo-edit request owner lookup failed:",
      requestError?.message,
    );
    throw new Error("Could not load the photo-edit request owner.");
  }
  const owner = asRecord(request);
  if (!owner || typeof owner.telegram_user_id !== "string") {
    throw new Error("Photo-edit request owner data is invalid.");
  }

  const [userResult, admins] = await Promise.all([
    context.supabaseAdmin
      .from("telegram_users")
      .select("telegram_id,username,first_name")
      .eq("id", owner.telegram_user_id)
      .maybeSingle(),
    loadActiveAdmins(context),
  ]);
  if (userResult.error || !userResult.data || admins.length === 0) {
    console.error(
      "Photo-edit notification data lookup failed:",
      userResult.error?.message ?? "No active admins.",
    );
    throw new Error("Could not load photo-edit notification recipients.");
  }

  const customer = asRecord(userResult.data);
  if (!customer || typeof customer.telegram_id !== "number") {
    throw new Error("Photo-edit customer data is invalid.");
  }
  const customerLabel = [
    typeof customer.first_name === "string" ? customer.first_name : "",
    typeof customer.username === "string" ? `@${customer.username}` : "",
  ].filter(Boolean).join(" · ") || "بدون نام";
  const caption =
    `درخواست برآورد ویرایش تک‌عکس\nمشتری: ${customerLabel}\nشناسه تلگرام: ${customer.telegram_id}\n\nتوضیح ویرایش:\n${description}`;
  const results = await Promise.allSettled(
    admins.map((adminId) =>
      telegramRequest(botToken, "sendPhoto", {
        chat_id: adminId,
        photo: photoFileId,
        caption,
      })
    ),
  );
  if (results.some((result) => result.status === "rejected")) {
    console.error("One or more photo-edit notifications failed.");
    throw new Error("Photo-edit notification failed.");
  }
}

async function handlePhotoEditMessage(
  context: SupabaseContext,
  botToken: string,
  chatId: number,
  telegramUserId: string,
  message: TelegramMessage,
): Promise<boolean> {
  const request = await loadPendingPhotoEditRequest(context, telegramUserId);
  if (!request) {
    return false;
  }

  const photoFileId = message.photo?.at(-1)?.file_id;
  const text = message.text?.trim() ?? "";

  if (request.status === "awaiting_photo") {
    if (!photoFileId) {
      await promptForPhotoEditStep(botToken, chatId, request);
      return true;
    }
    const description = message.caption?.trim() ?? "";
    if (description.length > 800) {
      await sendMessage(
        botToken,
        chatId,
        "توضیح عکس حداکثر ۸۰۰ نویسه باشد. عکس را دوباره با کپشن کوتاه‌تر بفرست، یا توضیح را در پیام جداگانه بنویس.",
        photoEditCancelKeyboard(request.id),
      );
      return true;
    }

    if (description.length >= 5) {
      const { data, error } = await context.supabaseAdmin
        .from("telegram_photo_edit_requests")
        .update({
          photo_file_id: photoFileId,
          description,
          status: "submitted",
          submitted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", request.id)
        .eq("status", "awaiting_photo")
        .select("id")
        .maybeSingle();
      if (error || !data) {
        console.error(
          "Photo-edit request submission failed:",
          error?.message ?? "request changed concurrently",
        );
        throw new Error("Could not submit the photo-edit request.");
      }
      await notifyAdminsOfPhotoEditRequest(
        context,
        botToken,
        request.id,
        photoFileId,
        description,
      );
      await sendMessage(
        botToken,
        chatId,
        "عکس و توضیحت برای بررسی و اعلام هزینه به مدیر ارسال شد.",
        mainMenuKeyboard(),
      );
      return true;
    }

    const { error } = await context.supabaseAdmin
      .from("telegram_photo_edit_requests")
      .update({
        photo_file_id: photoFileId,
        status: "awaiting_description",
        updated_at: new Date().toISOString(),
      })
      .eq("id", request.id)
      .eq("status", "awaiting_photo");
    if (error) {
      console.error("Photo-edit image save failed:", error.message);
      throw new Error("Could not save the requested photo.");
    }
    await promptForPhotoEditStep(botToken, chatId, {
      ...request,
      status: "awaiting_description",
      photo_file_id: photoFileId,
    });
    return true;
  }

  if (photoFileId) {
    const description = message.caption?.trim() ?? "";
    if (description.length >= 5 && description.length <= 800) {
      const { data, error } = await context.supabaseAdmin
        .from("telegram_photo_edit_requests")
        .update({
          photo_file_id: photoFileId,
          description,
          status: "submitted",
          submitted_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", request.id)
        .eq("status", "awaiting_description")
        .select("id")
        .maybeSingle();
      if (error || !data) {
        console.error(
          "Photo-edit request submission failed:",
          error?.message ?? "request changed concurrently",
        );
        throw new Error("Could not submit the photo-edit request.");
      }
      await notifyAdminsOfPhotoEditRequest(
        context,
        botToken,
        request.id,
        photoFileId,
        description,
      );
      await sendMessage(
        botToken,
        chatId,
        "عکس و توضیحت برای بررسی و اعلام هزینه به مدیر ارسال شد.",
        mainMenuKeyboard(),
      );
      return true;
    }
    await sendMessage(
      botToken,
      chatId,
      "برای تکمیل درخواست، یک عکس بفرست و در کپشن حداقل ۵ نویسه دربارهٔ ویرایش دلخواه بنویس؛ یا توضیحت را جداگانه بفرست.",
      photoEditCancelKeyboard(request.id),
    );
    return true;
  }

  if (text.length < 5 || text.length > 800) {
    await sendMessage(
      botToken,
      chatId,
      "لطفاً توضیح ویرایش را در یک پیام ۵ تا ۸۰۰ نویسه‌ای بفرست.",
      photoEditCancelKeyboard(request.id),
    );
    return true;
  }

  if (!request.photo_file_id) {
    throw new Error("Pending photo-edit request has no photo.");
  }
  const { data, error } = await context.supabaseAdmin
    .from("telegram_photo_edit_requests")
    .update({
      description: text,
      status: "submitted",
      submitted_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq("id", request.id)
    .eq("status", "awaiting_description")
    .select("id")
    .maybeSingle();
  if (error || !data) {
    console.error(
      "Photo-edit request submission failed:",
      error?.message ?? "request changed concurrently",
    );
    throw new Error("Could not submit the photo-edit request.");
  }
  await notifyAdminsOfPhotoEditRequest(
    context,
    botToken,
    request.id,
    request.photo_file_id,
    text,
  );
  await sendMessage(
    botToken,
    chatId,
    "عکس و توضیحت برای بررسی و اعلام هزینه به مدیر ارسال شد.",
    mainMenuKeyboard(),
  );
  return true;
}

function parseCallbackAction(data: string): {
  action: string;
  value?: string;
} {
  if (
    data === "shop:home" || data === "shop:plans" || data === "shop:orders" ||
    data === "shop:invite" || data === "shop:points" ||
    data === "shop:support" || data === "shop:support_new" ||
    data === "shop:guide" || data === "edit:start"
  ) {
    return { action: data };
  }
  const match =
    /^(shop:plan|shop:buy|shop:buy_points|order:cancel|payment:approve|payment:reject|edit:cancel|support:category|support:ticket|support:close):([A-Za-z0-9_-]{1,64})$/
      .exec(data);
  if (match) {
    return { action: match[1], value: match[2] };
  }
  return { action: "unknown" };
}

async function isActiveAdmin(
  context: SupabaseContext,
  telegramId: number,
): Promise<boolean> {
  const { data, error } = await context.supabaseAdmin
    .from("telegram_admins")
    .select("telegram_id")
    .eq("telegram_id", telegramId)
    .eq("is_active", true)
    .maybeSingle();
  if (error) {
    console.error("Admin authorization query failed:", error.message);
    throw new Error("Could not verify admin access.");
  }
  return Boolean(data);
}

async function loadOrderRecipient(
  context: SupabaseContext,
  orderId: string,
): Promise<{
  telegramId: number;
  orderNumber: number;
  amountToman: number;
  pointsUsed: number;
} | null> {
  const { data: orderData, error: orderError } = await context.supabaseAdmin
    .from("telegram_orders")
    .select("telegram_user_id,order_number,amount_toman,points_used")
    .eq("id", orderId)
    .maybeSingle();
  if (orderError || !orderData) {
    console.error("Order recipient lookup failed:", orderError?.message);
    throw new Error("Could not load the order recipient.");
  }
  if (
    typeof orderData.telegram_user_id !== "string" ||
    typeof orderData.order_number !== "number" ||
    typeof orderData.amount_toman !== "number" ||
    typeof orderData.points_used !== "number"
  ) {
    throw new Error("Order recipient data is invalid.");
  }
  const { data: userData, error: userError } = await context.supabaseAdmin
    .from("telegram_users")
    .select("telegram_id")
    .eq("id", orderData.telegram_user_id)
    .maybeSingle();
  if (userError || !userData || typeof userData.telegram_id !== "number") {
    console.error(
      "Order recipient Telegram lookup failed:",
      userError?.message,
    );
    throw new Error("Could not load the order recipient.");
  }
  return {
    telegramId: userData.telegram_id,
    orderNumber: orderData.order_number,
    amountToman: orderData.amount_toman,
    pointsUsed: orderData.points_used,
  };
}

async function deliverOrderCode(
  context: SupabaseContext,
  botToken: string,
  adminId: number,
  orderId: string,
): Promise<void> {
  const encodedKey = Deno.env.get("TELEGRAM_CODE_ENCRYPTION_KEY");
  if (!encodedKey) {
    await sendMessage(
      botToken,
      adminId,
      "صدور کد متوقف شد: کلید امن تحویل کد در تنظیمات سرور موجود نیست.",
    );
    return;
  }

  const recipient = await loadOrderRecipient(context, orderId);
  if (!recipient) {
    throw new Error("Order recipient was not found.");
  }
  const isPointsOrder = recipient.amountToman === 0 && recipient.pointsUsed > 0;
  const newCode = generateActivationCode();
  const encrypted = await encryptActivationCode(
    newCode,
    orderId,
    encodedKey,
  );
  const { data, error } = await context.supabaseAdmin.rpc(
    "prepare_telegram_order_code",
    {
      p_admin_telegram_id: adminId,
      p_order_id: orderId,
      p_code: newCode,
      p_encrypted_code: encrypted.ciphertext,
      p_encryption_nonce: encrypted.nonce,
    },
  );
  if (error) {
    console.error("Subscription code preparation failed:", error.message);
    throw new Error("Could not prepare the subscription code.");
  }

  const result = asRecord(data);
  if (!result || typeof result.status !== "string") {
    throw new Error("Code issuance returned an invalid response.");
  }
  if (result.status === "already_delivered") {
    await sendMessage(
      botToken,
      adminId,
      `کد سفارش #${recipient.orderNumber} قبلاً به مشتری تحویل شده است.`,
    );
    return;
  }
  if (
    result.status !== "pending_delivery" ||
    typeof result.encrypted_code !== "string" ||
    typeof result.encryption_nonce !== "string"
  ) {
    await sendMessage(
      botToken,
      adminId,
      `صدور کد انجام نشد. وضعیت سامانه: ${escapeHtml(result.status)}.`,
    );
    return;
  }

  const code = await decryptActivationCode(
    result.encrypted_code,
    result.encryption_nonce,
    orderId,
    encodedKey,
  );
  const pointsSpentMessage = isPointsOrder
    ? `\n\n⭐ ${recipient.pointsUsed.toLocaleString("fa-IR")} امتیاز از موجودی‌ات کم شد.`
    : "";
  await sendMessage(
    botToken,
    recipient.telegramId,
    `${isPointsOrder ? "🎉 سفارش با امتیازها تکمیل شد." : "✅ پرداخت سفارش تأیید شد."} <b>#${recipient.orderNumber}</b>${pointsSpentMessage}\n\nکد فعال‌سازی تو:\n<code>${code}</code>\n\nکد را در اپ «عکسش بده» وارد کن. این کد فقط یک‌بار قابل استفاده است و پس از تحویل، دوباره از ربات قابل بازیابی نیست.`,
  );

  const { data: delivered, error: deliveryError } = await context.supabaseAdmin
    .rpc("mark_telegram_order_code_delivered", {
      p_admin_telegram_id: adminId,
      p_order_id: orderId,
    });
  if (deliveryError || delivered !== true) {
    console.error(
      "Code delivery state update failed:",
      deliveryError?.message ?? "delivery state was not updated",
    );
    throw new Error("The code was sent but delivery status was not recorded.");
  }
  await sendMessage(
    botToken,
    adminId,
    isPointsOrder
      ? `سفارش امتیازی #${recipient.orderNumber} تکمیل شد و کد به مشتری ارسال شد.`
      : `پرداخت سفارش #${recipient.orderNumber} تأیید شد و کد به مشتری ارسال شد.`,
  );
}

async function handleAdminReview(
  context: SupabaseContext,
  botToken: string,
  callback: TelegramCallbackQuery,
  decision: "approve" | "reject",
  orderId: string,
): Promise<void> {
  if (!ORDER_ID_PATTERN.test(orderId)) {
    await sendMessage(botToken, callback.from.id, "شناسهٔ سفارش معتبر نیست.");
    return;
  }
  const authorized = await isActiveAdmin(context, callback.from.id);
  if (!authorized) {
    await sendMessage(
      botToken,
      callback.from.id,
      "این عملیات فقط برای مدیر مجاز است.",
    );
    return;
  }
  if (decision === "approve" && !(await canIssueCodes())) {
    await sendMessage(
      botToken,
      callback.from.id,
      "تأیید متوقف شد؛ کلید امن صدور و تحویل کد در تنظیمات سرور آماده نیست.",
    );
    return;
  }

  const rejectionReason =
    "اطلاعات پرداخت با سفارش مطابقت نداشت. برای پیگیری با پشتیبانی پیام بده.";
  const { data, error } = await context.supabaseAdmin.rpc(
    "review_telegram_payment",
    {
      p_admin_telegram_id: callback.from.id,
      p_order_id: orderId,
      p_decision: decision,
      p_rejection_reason: decision === "reject" ? rejectionReason : null,
    },
  );
  if (error) {
    console.error("Payment review failed:", error.message);
    throw new Error("Could not review the payment.");
  }

  if (
    decision === "approve" &&
    (data === "approved" || data === "already_approved")
  ) {
    await deliverOrderCode(context, botToken, callback.from.id, orderId);
  } else if (
    decision === "reject" &&
    (data === "rejected" || data === "already_rejected")
  ) {
    const recipient = await loadOrderRecipient(context, orderId);
    if (recipient) {
      await sendMessage(
        botToken,
        recipient.telegramId,
        `پرداخت سفارش <b>#${recipient.orderNumber}</b> تأیید نشد.\nدلیل: ${
          escapeHtml(rejectionReason)
        }\n\nمی‌توانی با انتخاب پلن، سفارش تازه‌ای ثبت کنی.`,
        mainMenuKeyboard(),
      );
    }
    await sendMessage(
      botToken,
      callback.from.id,
      `پرداخت سفارش #${recipient?.orderNumber ?? "—"} رد شد.`,
    );
  } else {
    await sendMessage(
      botToken,
      callback.from.id,
      `تغییر وضعیت انجام نشد. پاسخ سامانه: ${escapeHtml(String(data))}`,
    );
    return;
  }

  if (callback.message) {
    await telegramRequest(botToken, "editMessageReplyMarkup", {
      chat_id: callback.message.chat.id,
      message_id: asRecord(callback.message)?.message_id,
      reply_markup: { inline_keyboard: [] },
    });
  }
}

async function answerCallback(
  botToken: string,
  callbackId: string,
  text?: string,
  showAlert = false,
): Promise<void> {
  await telegramRequest(botToken, "answerCallbackQuery", {
    callback_query_id: callbackId,
    ...(text ? { text } : {}),
    ...(showAlert ? { show_alert: true } : {}),
  });
}

async function handleCallbackQuery(
  context: SupabaseContext,
  botToken: string,
  callback: TelegramCallbackQuery,
): Promise<void> {
  if (!callback.message || callback.message.chat.type !== "private") {
    await answerCallback(
      botToken,
      callback.id,
      "این منو فقط در گفت‌وگوی خصوصی کار می‌کند.",
      true,
    );
    return;
  }
  await answerCallback(botToken, callback.id);

  const userRecord = await ensureTelegramUser(context, callback.from);
  if (userRecord.isBlocked) {
    await sendMessage(
      botToken,
      callback.from.id,
      "دسترسی این کاربر محدود شده است.",
    );
    return;
  }

  const action = parseCallbackAction(callback.data ?? "");
  switch (action.action) {
    case "shop:home":
      await sendWelcome(botToken, callback.from.id, callback.from.first_name);
      return;
    case "shop:plans":
      await showPlans(context, botToken, callback.from.id);
      return;
    case "shop:orders":
      await showOrders(context, botToken, callback.from);
      return;
    case "shop:invite":
      await showReferral(context, botToken, callback.from);
      return;
    case "shop:points":
      await showPoints(context, botToken, callback.from, userRecord.id);
      return;
    case "shop:support":
    case "shop:support_new":
      await showSupportTickets(
        context,
        botToken,
        callback.from,
        userRecord.id,
      );
      return;
    case "support:category":
      await openSupportTicket(
        context,
        botToken,
        callback.from.id,
        action.value ?? "",
      );
      return;
    case "support:ticket":
      await showSupportTicket(
        context,
        botToken,
        callback.from.id,
        userRecord.id,
        action.value ?? "",
      );
      return;
    case "support:close":
      await closeSupportTicket(
        context,
        botToken,
        callback.from.id,
        action.value ?? "",
      );
      return;
    case "shop:guide":
      await showGuide(botToken, callback.from.id);
      return;
    case "edit:start":
      await startPhotoEditRequest(
        context,
        botToken,
        callback.from.id,
        userRecord.id,
      );
      return;
    case "shop:plan":
      await showPlanDetails(
        context,
        botToken,
        callback.from.id,
        userRecord.id,
        action.value ?? "",
      );
      return;
    case "shop:buy":
    case "shop:buy_points":
      await startOrder(
        context,
        botToken,
        callback.from,
        action.value ?? "",
        action.action === "shop:buy_points",
      );
      return;
    case "order:cancel":
      await cancelOrder(
        context,
        botToken,
        callback.from,
        action.value ?? "",
      );
      return;
    case "edit:cancel":
      await cancelPhotoEditRequest(
        context,
        botToken,
        callback.from.id,
        userRecord.id,
        action.value ?? "",
      );
      return;
    case "payment:approve":
    case "payment:reject":
      await handleAdminReview(
        context,
        botToken,
        callback,
        action.action === "payment:approve" ? "approve" : "reject",
        action.value ?? "",
      );
      return;
    default:
      await sendMessage(
        botToken,
        callback.from.id,
        "این گزینه دیگر فعال نیست. از منوی اصلی یکی از مسیرها را انتخاب کن.",
        mainMenuKeyboard(),
      );
  }
}

async function handleMessage(
  context: SupabaseContext,
  botToken: string,
  message: TelegramMessage,
  updateId: number,
): Promise<void> {
  if (
    message.chat.type !== "private" ||
    !message.from ||
    !Number.isSafeInteger(message.chat.id)
  ) {
    return;
  }

  const userRecord = await ensureTelegramUser(context, message.from);
  if (userRecord.isBlocked) {
    await sendMessage(
      botToken,
      message.chat.id,
      "دسترسی این کاربر محدود شده است.",
    );
    return;
  }

  const text = message.text?.trim() ?? "";
  const command = /^\/([a-z]+)(?:@\w+)?(?:\s+([\s\S]*))?$/i.exec(text);
  if (command) {
    const commandName = command[1].toLowerCase();
    if (commandName === "myid") {
      await sendMessage(
        botToken,
        message.chat.id,
        `شناسهٔ تلگرام تو: <code>${message.from.id}</code>`,
      );
      return;
    }
    if (commandName === "start") {
      const payload = parseStartPayload(text);
      if (payload === "plans") {
        await showPlans(context, botToken, message.chat.id);
        return;
      }
      if (payload === "orders") {
        await showOrders(context, botToken, message.from);
        return;
      }
      if (payload === "invite") {
        await showReferral(context, botToken, message.from);
        return;
      }
      if (payload === "points") {
        await showPoints(context, botToken, message.from, userRecord.id);
        return;
      }
      if (payload === "support") {
        await showSupportTickets(context, botToken, message.from, userRecord.id);
        return;
      }
      if (payload === "guide") {
        await showGuide(botToken, message.chat.id);
        return;
      }
      if (payload === "edit") {
        await startPhotoEditRequest(
          context,
          botToken,
          message.chat.id,
          userRecord.id,
        );
        return;
      }
      if (payload === "menu") {
        await sendWelcome(botToken, message.chat.id, message.from.first_name);
        return;
      }
      if (payload) {
        const { error } = await context.supabaseAdmin.rpc(
          "attach_telegram_referrer",
          {
            p_invitee_id: userRecord.id,
            p_referral_code: payload,
          },
        );
        if (error) {
          console.error("Telegram referral attribution failed:", error.message);
          throw new Error("Telegram referral attribution failed.");
        }
      }
      await sendWelcome(botToken, message.chat.id, message.from.first_name);
      return;
    }
    if (commandName === "menu" || commandName === "help") {
      await sendWelcome(botToken, message.chat.id, message.from.first_name);
      return;
    }
    if (commandName === "plans") {
      await showPlans(context, botToken, message.chat.id);
      return;
    }
    if (commandName === "orders") {
      await showOrders(context, botToken, message.from);
      return;
    }
    if (commandName === "points") {
      await showPoints(context, botToken, message.from, userRecord.id);
      return;
    }
    if (commandName === "support") {
      await showSupportCategories(botToken, message.chat.id);
      return;
    }
    if (commandName === "edit") {
      await startPhotoEditRequest(
        context,
        botToken,
        message.chat.id,
        userRecord.id,
      );
      return;
    }
    if (commandName === "cancel") {
      const openOrder = await loadLatestOpenOrder(context, userRecord.id);
      if (openOrder && typeof openOrder.id === "string") {
        await cancelOrder(context, botToken, message.from, openOrder.id);
      } else {
        await sendMessage(
          botToken,
          message.chat.id,
          "سفارش بازی برای لغو وجود ندارد.",
        );
      }
      return;
    }
  }

  if (
    await handleSupportMessage(
      context,
      botToken,
      message.from,
      userRecord.id,
      message,
      updateId,
    )
  ) {
    return;
  }

  if (
    await handlePhotoEditMessage(
      context,
      botToken,
      message.chat.id,
      userRecord.id,
      message,
    )
  ) {
    return;
  }

  await submitPaymentMessage(
    context,
    botToken,
    message.from,
    userRecord.id,
    message,
  );
}

async function handleTelegramUpdate(
  update: TelegramUpdate,
  context: SupabaseContext,
  botToken: string,
): Promise<void> {
  const callback = parseTelegramCallback(update.callback_query);
  if (callback) {
    await handleCallbackQuery(context, botToken, callback);
    return;
  }
  const message = parseTelegramMessage(update.message);
  if (message) {
    await handleMessage(context, botToken, message, update.update_id);
  }
}

const handler = withSupabase(
  { auth: "none", cors: "disabled" },
  async (request, context) => {
    if (request.method !== "POST") {
      return jsonResponse(405);
    }

    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    const webhookSecret = Deno.env.get("TELEGRAM_WEBHOOK_SECRET");
    if (
      !botToken ||
      !webhookSecret ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(webhookSecret)
    ) {
      console.error("Telegram webhook secrets are not configured.");
      return jsonResponse(503);
    }

    const suppliedSecret = request.headers.get(TELEGRAM_SECRET_HEADER) ?? "";
    if (
      suppliedSecret.length > 256 ||
      !constantTimeEqual(suppliedSecret, webhookSecret)
    ) {
      return jsonResponse(401);
    }

    const body = await readLimitedBody(request);
    if (body === null) {
      return jsonResponse(413);
    }

    let update: unknown;
    try {
      update = JSON.parse(body);
    } catch {
      return jsonResponse(400);
    }
    if (!isTelegramUpdate(update)) {
      return jsonResponse(400);
    }

    const telegramUpdate = update as TelegramUpdate;
    const { data: claimStatus, error: claimError } = await context.supabaseAdmin
      .rpc("claim_telegram_update", {
        p_update_id: telegramUpdate.update_id,
      });
    if (claimError) {
      console.error("Telegram update claim failed:", claimError.message);
      return jsonResponse(503);
    }
    if (claimStatus === "completed") {
      return jsonResponse(200);
    }
    if (claimStatus === "processing") {
      return jsonResponse(503);
    }
    if (claimStatus !== "claimed") {
      console.error("Telegram update claim returned an unexpected status.");
      return jsonResponse(503);
    }

    try {
      await handleTelegramUpdate(telegramUpdate, context, botToken);
      const { data: completed, error: completeError } = await context
        .supabaseAdmin.rpc("complete_telegram_update", {
          p_update_id: telegramUpdate.update_id,
        });
      if (completeError || !completed) {
        console.error(
          "Telegram update completion failed:",
          completeError?.message ?? "update was not processing",
        );
        return jsonResponse(503);
      }
      return jsonResponse(200);
    } catch (error) {
      const { error: failError } = await context.supabaseAdmin.rpc(
        "fail_telegram_update",
        { p_update_id: telegramUpdate.update_id },
      );
      if (failError) {
        console.error(
          "Telegram update retry scheduling failed:",
          failError.message,
        );
      }
      console.error(
        "Telegram update processing failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      return jsonResponse(503);
    }
  },
);

export default { fetch: handler };
