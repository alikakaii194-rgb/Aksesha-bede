import { withSupabase } from "npm:@supabase/server@1";
import { verifyTelegramWebAppData } from "../_shared/telegram_webapp_auth.ts";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorResponse(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}

function boundedInteger(value: unknown, min: number, max: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) &&
      value >= min && value <= max
    ? value
    : null;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      .test(value);
}

async function sendTelegramMessage(
  token: string,
  chatId: number,
  text: string,
  ticketId?: string,
): Promise<void> {
  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      ...(ticketId
        ? {
          reply_markup: {
            inline_keyboard: [[{
              text: "بستن درخواست پشتیبانی",
              callback_data: `support:close:${ticketId}`,
            }]],
          },
        }
        : {}),
    }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !isRecord(result) || result.ok !== true) {
    console.error("Telegram support reply delivery failed:", response.status);
    throw new Error("Telegram support reply delivery failed.");
  }
}

const handler = withSupabase(
  { auth: "publishable" },
  async (request, context) => {
    if (request.method !== "POST") {
      return errorResponse(405, "درخواست پشتیبانی نمی‌شود.");
    }

    const body = await request.text();
    if (body.length > 10_000) {
      return errorResponse(413, "درخواست بیش از اندازه بزرگ است.");
    }

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      return errorResponse(400, "درخواست معتبر نیست.");
    }
    if (!isRecord(payload) || typeof payload.initData !== "string") {
      return errorResponse(400, "اطلاعات ورود تلگرام ارسال نشده است.");
    }

    const botToken = Deno.env.get("TELEGRAM_BOT_TOKEN");
    if (!botToken) {
      console.error("Telegram Mini App admin authentication is not configured.");
      return errorResponse(503, "سرویس مدیریت موقتاً در دسترس نیست.");
    }

    const telegramUser = await verifyTelegramWebAppData(payload.initData, botToken);
    if (!telegramUser) {
      return errorResponse(401, "ورود تلگرام معتبر یا تازه نیست؛ مینی‌اپ را دوباره باز کن.");
    }

    const { data: admin, error: adminError } = await context.supabaseAdmin
      .from("telegram_admins")
      .select("telegram_id")
      .eq("telegram_id", telegramUser.id)
      .eq("is_active", true)
      .maybeSingle();
    if (adminError) {
      console.error("Telegram admin lookup failed:", adminError.message);
      return errorResponse(503, "بررسی دسترسی مدیر انجام نشد.");
    }
    if (!admin) return errorResponse(403, "این بخش فقط برای مدیران مجاز است.");

    const action = payload.action;
    if (action === "summary") {
      const [users, orders, pending, plans, recentOrders, tickets, points] = await Promise.all([
        context.supabaseAdmin.from("telegram_users").select("id", {
          count: "exact",
          head: true,
        }),
        context.supabaseAdmin.from("telegram_orders").select("id", {
          count: "exact",
          head: true,
        }),
        context.supabaseAdmin.from("telegram_orders").select("id", {
          count: "exact",
          head: true,
        }).eq("status", "payment_submitted"),
        context.supabaseAdmin.from("telegram_subscription_plans").select("plan_key", {
          count: "exact",
          head: true,
        }).eq("is_active", true),
        context.supabaseAdmin.from("telegram_orders").select(
          "id,order_number,plan_title_snapshot,amount_toman,points_used,point_discount_toman,status,created_at",
        ).order("created_at", { ascending: false }).limit(8),
        context.supabaseAdmin.from("telegram_support_tickets").select("id", {
          count: "exact",
          head: true,
        }).neq("status", "closed"),
        context.supabaseAdmin.rpc("admin_telegram_points_total", {
          p_admin_telegram_id: telegramUser.id,
        }),
      ]);
      const failed = [users, orders, pending, plans, recentOrders, tickets, points].find((result) =>
        result.error
      );
      if (failed?.error) {
        console.error("Telegram admin dashboard query failed:", failed.error.message);
        return errorResponse(503, "اطلاعات داشبورد بارگذاری نشد.");
      }
      return Response.json({
        stats: {
          users: users.count ?? 0,
          orders: orders.count ?? 0,
          pendingPayments: pending.count ?? 0,
          activePlans: plans.count ?? 0,
          openTickets: tickets.count ?? 0,
          pointsAwarded: points.data ?? 0,
        },
        recentOrders: recentOrders.data ?? [],
      });
    }

    if (action === "orders") {
      const { data, error } = await context.supabaseAdmin
        .from("telegram_orders")
        .select(
          "id,order_number,plan_title_snapshot,amount_toman,points_used,point_discount_toman,status,created_at,telegram_users!telegram_orders_telegram_user_id_fkey(telegram_id,username,first_name),telegram_payment_submissions(transaction_reference,customer_note,submitted_at)",
        )
        .order("created_at", { ascending: false })
        .limit(50);
      if (error) {
        console.error("Telegram admin order query failed:", error.message);
        return errorResponse(503, "فهرست سفارش‌ها بارگذاری نشد.");
      }
      return Response.json({ orders: data ?? [] });
    }

    if (action === "plans") {
      const { data, error } = await context.supabaseAdmin
        .from("telegram_subscription_plans")
        .select("plan_key,title,duration_months,price_toman,description,is_active,sort_order")
        .order("sort_order", { ascending: true })
        .limit(100);
      if (error) {
        console.error("Telegram admin plan query failed:", error.message);
        return errorResponse(503, "فهرست پلن‌ها بارگذاری نشد.");
      }
      return Response.json({ plans: data ?? [] });
    }

    if (action === "users") {
      const telegramId = Number(payload.telegramId);
      if (!Number.isSafeInteger(telegramId) || telegramId <= 0) {
        return errorResponse(400, "شناسه تلگرام معتبر نیست.");
      }
      const { data, error } = await context.supabaseAdmin
        .from("telegram_users")
        .select("telegram_id,username,first_name,last_name,is_blocked,created_at,last_seen_at")
        .eq("telegram_id", telegramId)
        .maybeSingle();
      if (error) {
        console.error("Telegram admin user lookup failed:", error.message);
        return errorResponse(503, "جست‌وجوی کاربر انجام نشد.");
      }
      return Response.json({ user: data });
    }

    if (action === "loyalty_settings") {
      const { data, error } = await context.supabaseAdmin
        .from("telegram_loyalty_rules")
        .select("welcome_points,referral_signup_points,referral_purchase_points,updated_at")
        .eq("singleton", true)
        .single();
      if (error) {
        console.error("Telegram loyalty settings lookup failed:", error.message);
        return errorResponse(503, "تنظیمات امتیازها بارگذاری نشد.");
      }
      return Response.json({ settings: data });
    }

    if (action === "loyalty_settings_update") {
      const welcomePoints = boundedInteger(payload.welcomePoints, 0, 100000);
      const signupPoints = boundedInteger(payload.referralSignupPoints, 0, 100000);
      const purchasePoints = boundedInteger(payload.referralPurchasePoints, 0, 100000);
      if (welcomePoints === null || signupPoints === null || purchasePoints === null) {
        return errorResponse(400, "مقادیر امتیاز باید بین صفر تا ۱۰۰٬۰۰۰ باشند.");
      }
      const { data, error } = await context.supabaseAdmin.rpc(
        "update_telegram_loyalty_rules",
        {
          p_admin_telegram_id: telegramUser.id,
          p_welcome_points: welcomePoints,
          p_referral_signup_points: signupPoints,
          p_referral_purchase_points: purchasePoints,
        },
      );
      if (error) {
        console.error("Telegram loyalty settings update failed:", error.message);
        return errorResponse(503, "تنظیمات امتیازها ذخیره نشد.");
      }
      if (data !== "updated") {
        return errorResponse(data === "unauthorized" ? 403 : 400, "ذخیرهٔ قوانین امتیاز مجاز نیست.");
      }
      return Response.json({ ok: true });
    }

    if (action === "points_adjust") {
      const targetId = boundedInteger(payload.telegramId, 1, Number.MAX_SAFE_INTEGER);
      const amount = boundedInteger(payload.amount, -100000, 100000);
      const reason = typeof payload.reason === "string" ? payload.reason.trim() : "";
      if (targetId === null || amount === null || amount === 0 ||
          reason.length < 3 || reason.length > 300) {
        return errorResponse(400, "شناسه، مقدار غیرصفر و دلیل ۳ تا ۳۰۰ نویسه‌ای لازم است.");
      }
      const { data, error } = await context.supabaseAdmin.rpc("adjust_telegram_points", {
        p_admin_telegram_id: telegramUser.id,
        p_target_telegram_id: targetId,
        p_amount: amount,
        p_reason: reason,
      });
      if (error) {
        console.error("Manual points adjustment failed:", error.message);
        return errorResponse(503, "اصلاح امتیاز انجام نشد.");
      }
      if (data === "insufficient_points") {
        return errorResponse(409, "موجودی کاربر برای کم‌کردن این مقدار کافی نیست.");
      }
      if (data === "points_reserved") {
        return errorResponse(409, "این امتیازها برای سفارش باز رزرو شده‌اند و فعلاً قابل کسر نیستند.");
      }
      if (data !== "adjusted") {
        return errorResponse(data === "user_unavailable" ? 404 : 400, "اصلاح امتیاز مجاز نیست.");
      }
      return Response.json({ ok: true });
    }

    if (action === "support_tickets") {
      const status = payload.status;
      let query = context.supabaseAdmin
        .from("telegram_support_tickets")
        .select(
          "id,ticket_number,category,status,created_at,updated_at,telegram_users!telegram_support_tickets_telegram_user_id_fkey(telegram_id,username,first_name)",
        )
        .order("updated_at", { ascending: false })
        .limit(50);
      if (status === "open") query = query.neq("status", "closed");
      else if (status === "closed") query = query.eq("status", "closed");
      const { data, error } = await query;
      if (error) {
        console.error("Support ticket list query failed:", error.message);
        return errorResponse(503, "فهرست درخواست‌های پشتیبانی بارگذاری نشد.");
      }
      return Response.json({ tickets: data ?? [] });
    }

    if (action === "support_thread") {
      if (!isUuid(payload.ticketId)) return errorResponse(400, "شناسهٔ درخواست معتبر نیست.");
      const [{ data: ticket, error: ticketError }, { data: messages, error: messagesError }] =
        await Promise.all([
          context.supabaseAdmin
            .from("telegram_support_tickets")
            .select(
              "id,ticket_number,category,status,created_at,updated_at,telegram_users!telegram_support_tickets_telegram_user_id_fkey(telegram_id,username,first_name)",
            )
            .eq("id", payload.ticketId)
            .maybeSingle(),
          context.supabaseAdmin
            .from("telegram_support_messages")
            .select("id,sender_type,sender_telegram_user_id,sender_admin_telegram_id,body,media_type,created_at")
            .eq("ticket_id", payload.ticketId)
            .order("created_at", { ascending: true })
            .limit(100),
        ]);
      if (ticketError || messagesError) {
        console.error("Support thread query failed:", ticketError?.message ?? messagesError?.message);
        return errorResponse(503, "گفت‌وگو بارگذاری نشد.");
      }
      if (!ticket) return errorResponse(404, "درخواست پیدا نشد.");
      return Response.json({ ticket, messages: messages ?? [] });
    }

    if (action === "support_reply") {
      if (!isUuid(payload.ticketId) || !isUuid(payload.requestId) ||
          typeof payload.text !== "string" ||
          payload.text.trim().length < 1 || payload.text.trim().length > 4000) {
        return errorResponse(400, "شناسه و پاسخ ۱ تا ۴۰۰۰ نویسه‌ای لازم است.");
      }
      const { data, error } = await context.supabaseAdmin.rpc(
        "reply_telegram_support_ticket",
        {
          p_admin_telegram_id: telegramUser.id,
          p_ticket_id: payload.ticketId,
          p_body: payload.text.trim(),
          p_request_id: payload.requestId,
        },
      );
      if (error) {
        console.error("Support reply save failed:", error.message);
        return errorResponse(503, "پاسخ ذخیره نشد.");
      }
      const reply = isRecord(data) ? data : null;
      if (
        reply?.status !== "replied" ||
        typeof reply.telegram_id !== "number" ||
        typeof reply.body !== "string"
      ) {
        return errorResponse(reply?.status === "ticket_unavailable" ? 404 : 400, "ارسال پاسخ مجاز نیست.");
      }
      const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
      if (!token) {
        console.error("Telegram token is missing for support delivery.");
        return errorResponse(503, "ارسال تلگرامی پاسخ موقتاً در دسترس نیست.");
      }
      try {
        await sendTelegramMessage(
          token,
          reply.telegram_id,
          `پاسخ پشتیبانی برای درخواست #${reply.ticket_number}:\n\n${reply.body}`,
          payload.ticketId,
        );
      } catch {
        return errorResponse(503, "پاسخ ذخیره شد اما ارسال تلگرامی آن ناموفق بود؛ دوباره تلاش کن.");
      }
      return Response.json({ ok: true });
    }

    if (action === "support_close") {
      if (!isUuid(payload.ticketId)) return errorResponse(400, "شناسهٔ درخواست معتبر نیست.");
      const { data: ticket, error: lookupError } = await context.supabaseAdmin
        .from("telegram_support_tickets")
        .select("ticket_number,closed_by_telegram_id,telegram_users!telegram_support_tickets_telegram_user_id_fkey(telegram_id)")
        .eq("id", payload.ticketId)
        .maybeSingle();
      if (lookupError) {
        console.error("Admin support close lookup failed:", lookupError.message);
        return errorResponse(503, "درخواست بارگذاری نشد.");
      }
      if (!ticket) return errorResponse(404, "درخواست پیدا نشد.");
      const { data, error } = await context.supabaseAdmin.rpc(
        "close_telegram_support_ticket",
        {
          p_ticket_id: payload.ticketId,
          p_admin_telegram_id: telegramUser.id,
        },
      );
      if (error) {
        console.error("Admin support ticket close failed:", error.message);
        return errorResponse(503, "بستن درخواست انجام نشد.");
      }
      if (data !== "closed" && data !== "already_closed") {
        return errorResponse(data === "ticket_unavailable" ? 404 : 403, "بستن این درخواست مجاز نیست.");
      }
      const owner = isRecord(ticket.telegram_users) ? ticket.telegram_users : null;
      const closedByThisAdmin = data === "closed" ||
        ticket.closed_by_telegram_id === telegramUser.id;
      if (closedByThisAdmin && owner && typeof owner.telegram_id === "number") {
        const token = Deno.env.get("TELEGRAM_BOT_TOKEN");
        if (!token) {
          console.error("Telegram token is missing for support close notification.");
          return errorResponse(503, "درخواست بسته شد اما اعلان به مشتری ارسال نشد.");
        }
        try {
          await sendTelegramMessage(
            token,
            owner.telegram_id,
            `درخواست پشتیبانی #${ticket.ticket_number} توسط مدیر بسته شد.`,
          );
        } catch {
          return errorResponse(503, "درخواست بسته شد اما اعلان به مشتری ارسال نشد.");
        }
      }
      return Response.json({ ok: true });
    }

    return errorResponse(400, "عملیات درخواستی شناخته‌شده نیست.");
  },
);

export default {
  fetch(request: Request): Promise<Response> | Response {
    return handler(request);
  },
};
