create table public.telegram_loyalty_rules (
    singleton boolean primary key default true check (singleton),
    welcome_points integer not null default 0 check (welcome_points between 0 and 100000),
    referral_signup_points integer not null default 6 check (referral_signup_points between 0 and 100000),
    referral_purchase_points integer not null default 0 check (referral_purchase_points between 0 and 100000),
    updated_by_telegram_id bigint references public.telegram_admins(telegram_id),
    updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

insert into public.telegram_loyalty_rules (
    singleton,
    welcome_points,
    referral_signup_points,
    referral_purchase_points
)
values (true, 0, 6, 0)
on conflict (singleton) do nothing;

alter table public.telegram_orders
    add column list_price_toman bigint,
    add column points_used integer not null default 0 check (points_used >= 0),
    add column point_discount_toman bigint not null default 0 check (point_discount_toman >= 0);

update public.telegram_orders
set list_price_toman = amount_toman
where list_price_toman is null;

alter table public.telegram_orders
    alter column list_price_toman set not null,
    add constraint telegram_orders_amount_toman_nonnegative check (amount_toman >= 0),
    drop constraint telegram_orders_amount_toman_check,
    add constraint telegram_orders_points_discount_consistency check (
        point_discount_toman = least(points_used::bigint * 5000, list_price_toman)
        and amount_toman + point_discount_toman = list_price_toman
    );

create table public.telegram_points_wallets (
    telegram_user_id uuid primary key
        references public.telegram_users(id) on delete restrict,
    balance integer not null default 0 check (balance >= 0),
    lifetime_earned bigint not null default 0 check (lifetime_earned >= 0),
    lifetime_spent bigint not null default 0 check (lifetime_spent >= 0),
    created_at timestamptz not null default pg_catalog.clock_timestamp(),
    updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create table public.telegram_points_transactions (
    id bigint generated always as identity primary key,
    telegram_user_id uuid not null
        references public.telegram_users(id) on delete restrict,
    amount integer not null check (amount <> 0),
    transaction_type text not null check (
        transaction_type in (
            'welcome',
            'referral_signup',
            'referral_purchase',
            'purchase_redemption',
            'manual_adjustment'
        )
    ),
    reference_key text not null check (
        char_length(reference_key) between 1 and 120
    ),
    description text not null check (char_length(description) between 1 and 300),
    actor_telegram_id bigint references public.telegram_admins(telegram_id),
    created_at timestamptz not null default pg_catalog.clock_timestamp(),
    unique (telegram_user_id, reference_key)
);

create index telegram_points_transactions_user_created_idx
    on public.telegram_points_transactions (telegram_user_id, created_at desc);

create table public.telegram_support_tickets (
    id uuid primary key default gen_random_uuid(),
    ticket_number bigint generated always as identity unique,
    telegram_user_id uuid not null
        references public.telegram_users(id) on delete restrict,
    category text not null check (
        category in ('purchase', 'payment', 'activation', 'app', 'points', 'other')
    ),
    status text not null default 'awaiting_customer' check (
        status in ('awaiting_customer', 'awaiting_admin', 'closed')
    ),
    created_at timestamptz not null default pg_catalog.clock_timestamp(),
    updated_at timestamptz not null default pg_catalog.clock_timestamp(),
    closed_at timestamptz,
    closed_by_telegram_id bigint references public.telegram_admins(telegram_id),
    check (
        (status = 'closed' and closed_at is not null)
        or (status <> 'closed' and closed_at is null)
    )
);

create unique index telegram_support_one_open_ticket_per_user_idx
    on public.telegram_support_tickets (telegram_user_id)
    where status <> 'closed';

create index telegram_support_tickets_status_updated_idx
    on public.telegram_support_tickets (status, updated_at desc);

create table public.telegram_support_messages (
    id bigint generated always as identity primary key,
    ticket_id uuid not null
        references public.telegram_support_tickets(id) on delete restrict,
    sender_type text not null check (sender_type in ('customer', 'admin')),
    sender_telegram_user_id uuid
        references public.telegram_users(id) on delete restrict,
    sender_admin_telegram_id bigint
        references public.telegram_admins(telegram_id) on delete restrict,
    body text check (body is null or char_length(body) between 1 and 4000),
    media_file_id text check (
        media_file_id is null or char_length(media_file_id) between 1 and 512
    ),
    media_type text check (media_type is null or media_type in ('photo', 'document')),
    source_update_id bigint unique,
    admin_request_id uuid unique,
    admins_notified_at timestamptz,
    created_at timestamptz not null default pg_catalog.clock_timestamp(),
    check (body is not null or media_file_id is not null),
    check ((media_file_id is null) = (media_type is null)),
    check (
        (
            sender_type = 'customer'
            and sender_telegram_user_id is not null
            and sender_admin_telegram_id is null
        )
        or (
            sender_type = 'admin'
            and sender_telegram_user_id is null
            and sender_admin_telegram_id is not null
        )
    )
);

create index telegram_support_messages_ticket_created_idx
    on public.telegram_support_messages (ticket_id, created_at);

alter table public.telegram_loyalty_rules enable row level security;
alter table public.telegram_points_wallets enable row level security;
alter table public.telegram_points_transactions enable row level security;
alter table public.telegram_support_tickets enable row level security;
alter table public.telegram_support_messages enable row level security;

revoke all on table
    public.telegram_loyalty_rules,
    public.telegram_points_wallets,
    public.telegram_points_transactions,
    public.telegram_support_tickets,
    public.telegram_support_messages
from public, anon, authenticated;

grant select, insert, update on table
    public.telegram_loyalty_rules,
    public.telegram_points_wallets,
    public.telegram_support_tickets,
    public.telegram_support_messages
to service_role;
grant select, insert on table public.telegram_points_transactions to service_role;
revoke update, delete, truncate on table
    public.telegram_points_transactions
from service_role;

grant usage, select on sequence
    public.telegram_points_transactions_id_seq,
    public.telegram_support_tickets_ticket_number_seq,
    public.telegram_support_messages_id_seq
to service_role;

create function public.create_telegram_order_with_points(
    p_telegram_id bigint,
    p_plan_key text,
    p_use_points boolean
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_plan public.telegram_subscription_plans%rowtype;
    v_order public.telegram_orders%rowtype;
    v_wallet public.telegram_points_wallets%rowtype;
    v_reserved_points bigint;
    v_available_points integer;
    v_points_to_use integer := 0;
    v_discount_toman bigint := 0;
begin
    if p_use_points is null then
        return pg_catalog.jsonb_build_object('status', 'invalid_points_option');
    end if;

    select id into v_user_id
    from public.telegram_users
    where telegram_id = p_telegram_id and not is_blocked;
    if v_user_id is null then
        return pg_catalog.jsonb_build_object('status', 'user_unavailable');
    end if;

    select * into v_plan
    from public.telegram_subscription_plans
    where plan_key = p_plan_key and is_active;
    if not found then
        return pg_catalog.jsonb_build_object('status', 'plan_unavailable');
    end if;

    insert into public.telegram_points_wallets (telegram_user_id)
    values (v_user_id)
    on conflict (telegram_user_id) do nothing;
    select * into v_wallet
    from public.telegram_points_wallets
    where telegram_user_id = v_user_id
    for update;

    select coalesce(pg_catalog.sum(points_used), 0)
    into v_reserved_points
    from public.telegram_orders
    where telegram_user_id = v_user_id
      and status in ('awaiting_payment', 'payment_submitted');
    v_available_points := greatest(
        v_wallet.balance - least(v_reserved_points, v_wallet.balance)::integer,
        0
    );
    if p_use_points then
        v_points_to_use := least(
            v_available_points::bigint,
            ((v_plan.price_toman - 1) / 5000) + 1
        )::integer;
        v_discount_toman := least(
            v_points_to_use::bigint * 5000,
            v_plan.price_toman
        );
    end if;

    begin
        insert into public.telegram_orders (
            telegram_user_id,
            plan_key,
            plan_title_snapshot,
            duration_months_snapshot,
            list_price_toman,
            amount_toman,
            points_used,
            point_discount_toman
        )
        values (
            v_user_id,
            v_plan.plan_key,
            v_plan.title,
            v_plan.duration_months,
            v_plan.price_toman,
            v_plan.price_toman - v_discount_toman,
            v_points_to_use,
            v_discount_toman
        )
        returning * into v_order;
    exception when unique_violation then
        select * into v_order
        from public.telegram_orders
        where telegram_user_id = v_user_id
          and status in ('awaiting_payment', 'payment_submitted', 'approved')
        order by created_at desc
        limit 1;
        if not found then raise; end if;

        return pg_catalog.jsonb_build_object(
            'status', 'open_order_exists',
            'order_id', v_order.id,
            'order_number', v_order.order_number,
            'plan_title', v_order.plan_title_snapshot,
            'list_price_toman', v_order.list_price_toman,
            'amount_toman', v_order.amount_toman,
            'points_used', v_order.points_used,
            'point_discount_toman', v_order.point_discount_toman,
            'order_status', v_order.status
        );
    end;

    insert into public.telegram_audit_log (order_id, event_type, details)
    values (
        v_order.id,
        'order.created',
        pg_catalog.jsonb_build_object(
            'plan_key', v_order.plan_key,
            'amount_toman', v_order.amount_toman,
            'points_used', v_order.points_used,
            'point_discount_toman', v_order.point_discount_toman
        )
    );

    return pg_catalog.jsonb_build_object(
        'status', 'created',
        'order_id', v_order.id,
        'order_number', v_order.order_number,
        'plan_title', v_order.plan_title_snapshot,
        'list_price_toman', v_order.list_price_toman,
        'amount_toman', v_order.amount_toman,
        'points_used', v_order.points_used,
        'point_discount_toman', v_order.point_discount_toman,
        'order_status', v_order.status
    );
end;
$$;

create or replace function public.create_telegram_order(
    p_telegram_id bigint,
    p_plan_key text
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
    select public.create_telegram_order_with_points(
        p_telegram_id,
        p_plan_key,
        false
    );
$$;

create function public.grant_telegram_points(
    p_user_id uuid,
    p_amount integer,
    p_transaction_type text,
    p_reference_key text,
    p_description text,
    p_actor_telegram_id bigint default null
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_inserted_id bigint;
begin
    if p_amount <= 0
       or p_transaction_type not in (
           'welcome', 'referral_signup', 'referral_purchase', 'manual_adjustment'
       )
       or p_reference_key is null
       or pg_catalog.char_length(p_reference_key) not between 1 and 120
       or p_description is null
       or pg_catalog.char_length(p_description) not between 1 and 300
    then
        return false;
    end if;

    insert into public.telegram_points_wallets (telegram_user_id)
    values (p_user_id)
    on conflict (telegram_user_id) do nothing;

    perform 1
    from public.telegram_points_wallets
    where telegram_user_id = p_user_id
    for update;

    insert into public.telegram_points_transactions (
        telegram_user_id,
        amount,
        transaction_type,
        reference_key,
        description,
        actor_telegram_id
    )
    values (
        p_user_id,
        p_amount,
        p_transaction_type,
        p_reference_key,
        p_description,
        p_actor_telegram_id
    )
    on conflict (telegram_user_id, reference_key) do nothing
    returning id into v_inserted_id;

    if v_inserted_id is null then
        return false;
    end if;

    update public.telegram_points_wallets
    set balance = balance + p_amount,
        lifetime_earned = lifetime_earned + p_amount,
        updated_at = pg_catalog.clock_timestamp()
    where telegram_user_id = p_user_id;

    return true;
end;
$$;

create function public.ensure_telegram_points_wallet(
    p_telegram_id bigint,
    p_award_welcome boolean
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_points integer;
    v_wallet public.telegram_points_wallets%rowtype;
begin
    select id into v_user_id
    from public.telegram_users
    where telegram_id = p_telegram_id and not is_blocked;

    if v_user_id is null then
        return pg_catalog.jsonb_build_object('status', 'user_unavailable');
    end if;

    insert into public.telegram_points_wallets (telegram_user_id)
    values (v_user_id)
    on conflict (telegram_user_id) do nothing;

    select welcome_points into v_points
    from public.telegram_loyalty_rules
    where singleton;

    if p_award_welcome and coalesce(v_points, 0) > 0 then
        perform public.grant_telegram_points(
            v_user_id,
            v_points,
            'welcome',
            'welcome:' || v_user_id::text,
            'امتیاز خوش‌آمدگویی'
        );
    end if;

    select * into v_wallet
    from public.telegram_points_wallets
    where telegram_user_id = v_user_id;

    return pg_catalog.jsonb_build_object(
        'status', 'ok',
        'balance', v_wallet.balance,
        'lifetime_earned', v_wallet.lifetime_earned,
        'lifetime_spent', v_wallet.lifetime_spent
    );
end;
$$;

create function public.update_telegram_loyalty_rules(
    p_admin_telegram_id bigint,
    p_welcome_points integer,
    p_referral_signup_points integer,
    p_referral_purchase_points integer
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if not exists (
        select 1 from public.telegram_admins
        where telegram_id = p_admin_telegram_id and is_active
    ) then
        return 'unauthorized';
    end if;
    if p_welcome_points not between 0 and 100000
       or p_referral_signup_points not between 0 and 100000
       or p_referral_purchase_points not between 0 and 100000
    then
        return 'invalid_rules';
    end if;

    update public.telegram_loyalty_rules
    set welcome_points = p_welcome_points,
        referral_signup_points = p_referral_signup_points,
        referral_purchase_points = p_referral_purchase_points,
        updated_by_telegram_id = p_admin_telegram_id,
        updated_at = pg_catalog.clock_timestamp()
    where singleton;
    if not found then return 'rules_unavailable'; end if;

    insert into public.telegram_audit_log (
        actor_telegram_id, event_type, details
    )
    values (
        p_admin_telegram_id,
        'loyalty.rules_updated',
        pg_catalog.jsonb_build_object(
            'welcome_points', p_welcome_points,
            'referral_signup_points', p_referral_signup_points,
            'referral_purchase_points', p_referral_purchase_points
        )
    );
    return 'updated';
end;
$$;

create function public.adjust_telegram_points(
    p_admin_telegram_id bigint,
    p_target_telegram_id bigint,
    p_amount integer,
    p_reason text
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_wallet public.telegram_points_wallets%rowtype;
    v_reason text := nullif(pg_catalog.btrim(p_reason), '');
    v_reference text;
    v_inserted_id bigint;
    v_reserved_points bigint;
begin
    if not exists (
        select 1 from public.telegram_admins
        where telegram_id = p_admin_telegram_id and is_active
    ) then
        return 'unauthorized';
    end if;
    if p_amount = 0 or p_amount < -100000 or p_amount > 100000
       or v_reason is null or pg_catalog.char_length(v_reason) > 300
    then
        return 'invalid_adjustment';
    end if;

    select id into v_user_id
    from public.telegram_users
    where telegram_id = p_target_telegram_id;
    if v_user_id is null then return 'user_unavailable'; end if;

    insert into public.telegram_points_wallets (telegram_user_id)
    values (v_user_id)
    on conflict (telegram_user_id) do nothing;
    select * into v_wallet
    from public.telegram_points_wallets
    where telegram_user_id = v_user_id
    for update;
    if p_amount < 0 and v_wallet.balance < -p_amount then
        return 'insufficient_points';
    end if;
    select coalesce(pg_catalog.sum(points_used), 0)
    into v_reserved_points
    from public.telegram_orders
    where telegram_user_id = v_user_id
      and status in ('awaiting_payment', 'payment_submitted');
    if v_wallet.balance + p_amount < v_reserved_points then
        return 'points_reserved';
    end if;

    v_reference := 'manual:' || p_admin_telegram_id::text || ':' ||
        pg_catalog.gen_random_uuid()::text;
    insert into public.telegram_points_transactions (
        telegram_user_id, amount, transaction_type, reference_key,
        description, actor_telegram_id
    )
    values (
        v_user_id, p_amount, 'manual_adjustment', v_reference,
        v_reason, p_admin_telegram_id
    )
    returning id into v_inserted_id;

    update public.telegram_points_wallets
    set balance = balance + p_amount,
        lifetime_earned = lifetime_earned + greatest(p_amount, 0),
        lifetime_spent = lifetime_spent + greatest(-p_amount, 0),
        updated_at = pg_catalog.clock_timestamp()
    where telegram_user_id = v_user_id;

    insert into public.telegram_audit_log (
        actor_telegram_id, event_type, details
    )
    values (
        p_admin_telegram_id,
        'points.manual_adjustment',
        pg_catalog.jsonb_build_object(
            'target_telegram_id', p_target_telegram_id,
            'amount', p_amount,
            'reason', v_reason
        )
    );
    return 'adjusted';
end;
$$;

create function public.admin_telegram_points_total(p_admin_telegram_id bigint)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
begin
    if not exists (
        select 1 from public.telegram_admins
        where telegram_id = p_admin_telegram_id and is_active
    ) then
        return null;
    end if;
    return coalesce(
        (select pg_catalog.sum(lifetime_earned) from public.telegram_points_wallets),
        0
    );
end;
$$;

create or replace function public.attach_telegram_referrer(
    p_invitee_id uuid,
    p_referral_code text
)
returns boolean
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_inviter_id uuid;
    v_invitee_id uuid;
    v_points integer;
begin
    update public.telegram_users as invitee
    set referred_by = inviter.id
    from public.telegram_users as inviter
    where invitee.id = p_invitee_id
      and invitee.referred_by is null
      and inviter.referral_code = p_referral_code
      and inviter.id <> invitee.id
    returning inviter.id, invitee.id into v_inviter_id, v_invitee_id;

    if v_inviter_id is null then
        return false;
    end if;

    select referral_signup_points into v_points
    from public.telegram_loyalty_rules
    where singleton;

    if coalesce(v_points, 0) > 0 then
        perform public.grant_telegram_points(
            v_inviter_id,
            v_points,
            'referral_signup',
            'referral-signup:' || v_invitee_id::text,
            'پاداش ثبت‌نام دوست دعوت‌شده'
        );
    end if;

    return true;
end;
$$;

create or replace function public.review_telegram_payment(
    p_admin_telegram_id bigint,
    p_order_id uuid,
    p_decision text,
    p_rejection_reason text default null
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_order public.telegram_orders%rowtype;
    v_rejection_reason text := nullif(pg_catalog.btrim(p_rejection_reason), '');
    v_referrer_id uuid;
    v_purchaser_id uuid;
    v_referral_points integer;
    v_wallet public.telegram_points_wallets%rowtype;
    v_redemption_transaction_id bigint;
begin
    if p_decision not in ('approve', 'reject') then
        return 'invalid_decision';
    end if;

    if not exists (
        select 1 from public.telegram_admins
        where telegram_id = p_admin_telegram_id and is_active
    ) then
        return 'unauthorized';
    end if;

    if p_decision = 'reject'
       and (v_rejection_reason is null or pg_catalog.char_length(v_rejection_reason) > 500)
    then
        return 'rejection_reason_required';
    end if;

    select * into v_order
    from public.telegram_orders
    where id = p_order_id
    for update;

    if not found then return 'order_unavailable'; end if;
    if p_decision = 'approve' and v_order.status in ('approved', 'completed') then
        return 'already_approved';
    end if;
    if p_decision = 'reject' and v_order.status = 'rejected' then
        return 'already_rejected';
    end if;
    if v_order.status <> 'payment_submitted' then
        return 'invalid_order_status';
    end if;

    if p_decision = 'approve' and v_order.points_used > 0 then
        select * into v_wallet
        from public.telegram_points_wallets
        where telegram_user_id = v_order.telegram_user_id
        for update;
        if not found or v_wallet.balance < v_order.points_used then
            return 'reserved_points_unavailable';
        end if;

        insert into public.telegram_points_transactions (
            telegram_user_id,
            amount,
            transaction_type,
            reference_key,
            description,
            actor_telegram_id
        )
        values (
            v_order.telegram_user_id,
            -v_order.points_used,
            'purchase_redemption',
            'purchase:' || p_order_id::text,
            'مصرف امتیاز برای سفارش #' || v_order.order_number::text,
            p_admin_telegram_id
        )
        on conflict (telegram_user_id, reference_key) do nothing
        returning id into v_redemption_transaction_id;
        if v_redemption_transaction_id is null then
            return 'points_already_spent';
        end if;

        update public.telegram_points_wallets
        set balance = balance - v_order.points_used,
            lifetime_spent = lifetime_spent + v_order.points_used,
            updated_at = pg_catalog.clock_timestamp()
        where telegram_user_id = v_order.telegram_user_id;
    end if;

    update public.telegram_orders
    set status = case when p_decision = 'approve' then 'approved' else 'rejected' end,
        updated_at = pg_catalog.clock_timestamp()
    where id = p_order_id;

    update public.telegram_payment_submissions
    set reviewed_by_telegram_id = p_admin_telegram_id,
        reviewed_at = pg_catalog.clock_timestamp(),
        rejection_reason = case when p_decision = 'reject' then v_rejection_reason else null end
    where order_id = p_order_id;

    if p_decision = 'approve' then
        select referred_by into v_referrer_id
        from public.telegram_users
        where id = v_order.telegram_user_id;

        if v_referrer_id is not null then
            select referral_purchase_points into v_referral_points
            from public.telegram_loyalty_rules
            where singleton;

            if coalesce(v_referral_points, 0) > 0 then
                perform public.grant_telegram_points(
                    v_referrer_id,
                    v_referral_points,
                    'referral_purchase',
                    'referral-purchase:' || v_order.telegram_user_id::text,
                    'پاداش اولین خرید دوست دعوت‌شده'
                );
            end if;
        end if;
    end if;

    insert into public.telegram_audit_log (
        actor_telegram_id, order_id, event_type, details
    )
    values (
        p_admin_telegram_id,
        p_order_id,
        case when p_decision = 'approve' then 'payment.approved' else 'payment.rejected' end,
        pg_catalog.jsonb_build_object('rejection_reason', v_rejection_reason)
    );

    return case when p_decision = 'approve' then 'approved' else 'rejected' end;
end;
$$;

create function public.redeem_telegram_points_order(
    p_telegram_id bigint,
    p_order_id uuid
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_order public.telegram_orders%rowtype;
    v_wallet public.telegram_points_wallets%rowtype;
    v_transaction_id bigint;
    v_referrer_id uuid;
    v_referral_points integer;
begin
    select o.* into v_order
    from public.telegram_orders o
    join public.telegram_users u on u.id = o.telegram_user_id
    where o.id = p_order_id
      and u.telegram_id = p_telegram_id
      and not u.is_blocked
    for update of o;
    if not found then return 'order_unavailable'; end if;
    if v_order.amount_toman <> 0
       or v_order.points_used <= 0
    then
        return 'invalid_points_order';
    end if;
    if v_order.status in ('approved', 'completed') then
        return 'already_approved';
    end if;
    if v_order.status <> 'awaiting_payment' then
        return 'invalid_points_order';
    end if;

    select * into v_wallet
    from public.telegram_points_wallets
    where telegram_user_id = v_order.telegram_user_id
    for update;
    if not found or v_wallet.balance < v_order.points_used then
        return 'reserved_points_unavailable';
    end if;

    insert into public.telegram_points_transactions (
        telegram_user_id,
        amount,
        transaction_type,
        reference_key,
        description
    )
    values (
        v_order.telegram_user_id,
        -v_order.points_used,
        'purchase_redemption',
        'purchase:' || p_order_id::text,
        'مصرف امتیاز برای سفارش #' || v_order.order_number::text
    )
    on conflict (telegram_user_id, reference_key) do nothing
    returning id into v_transaction_id;
    if v_transaction_id is null then return 'already_redeemed'; end if;

    update public.telegram_points_wallets
    set balance = balance - v_order.points_used,
        lifetime_spent = lifetime_spent + v_order.points_used,
        updated_at = pg_catalog.clock_timestamp()
    where telegram_user_id = v_order.telegram_user_id;

    update public.telegram_orders
    set status = 'approved',
        updated_at = pg_catalog.clock_timestamp()
    where id = p_order_id;

    select referred_by into v_referrer_id
    from public.telegram_users
    where id = v_order.telegram_user_id;
    if v_referrer_id is not null then
        select referral_purchase_points into v_referral_points
        from public.telegram_loyalty_rules
        where singleton;
        if coalesce(v_referral_points, 0) > 0 then
            perform public.grant_telegram_points(
                v_referrer_id,
                v_referral_points,
                'referral_purchase',
                'referral-purchase:' || v_order.telegram_user_id::text,
                'پاداش اولین خرید دوست دعوت‌شده'
            );
        end if;
    end if;

    insert into public.telegram_audit_log (order_id, event_type, details)
    values (
        p_order_id,
        'points.order_redeemed',
        pg_catalog.jsonb_build_object(
            'telegram_id', p_telegram_id,
            'points_used', v_order.points_used,
            'point_discount_toman', v_order.point_discount_toman
        )
    );
    return 'approved';
end;
$$;

create function public.open_telegram_support_ticket(
    p_telegram_id bigint,
    p_category text
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_ticket public.telegram_support_tickets%rowtype;
    v_created boolean := false;
begin
    select id into v_user_id
    from public.telegram_users
    where telegram_id = p_telegram_id and not is_blocked;
    if v_user_id is null then
        return pg_catalog.jsonb_build_object('status', 'user_unavailable');
    end if;
    if p_category not in ('purchase', 'payment', 'activation', 'app', 'points', 'other') then
        return pg_catalog.jsonb_build_object('status', 'invalid_category');
    end if;

    begin
        insert into public.telegram_support_tickets (telegram_user_id, category)
        values (v_user_id, p_category)
        returning * into v_ticket;
        v_created := true;
    exception when unique_violation then
        select * into v_ticket
        from public.telegram_support_tickets
        where telegram_user_id = v_user_id and status <> 'closed'
        order by created_at desc
        limit 1;
    end;

    if v_ticket.id is null then
        return pg_catalog.jsonb_build_object('status', 'unavailable');
    end if;
    return pg_catalog.jsonb_build_object(
        'status', case when v_created then 'opened' else 'already_open' end,
        'ticket_id', v_ticket.id,
        'ticket_number', v_ticket.ticket_number,
        'category', v_ticket.category,
        'ticket_status', v_ticket.status
    );
end;
$$;

create function public.add_telegram_support_message(
    p_telegram_id bigint,
    p_ticket_id uuid,
    p_body text,
    p_media_file_id text,
    p_media_type text,
    p_source_update_id bigint
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_user_id uuid;
    v_ticket public.telegram_support_tickets%rowtype;
    v_body text := nullif(pg_catalog.btrim(p_body), '');
    v_media_file_id text := nullif(pg_catalog.btrim(p_media_file_id), '');
begin
    select id into v_user_id
    from public.telegram_users
    where telegram_id = p_telegram_id and not is_blocked;
    if v_user_id is null then return 'user_unavailable'; end if;

    select * into v_ticket
    from public.telegram_support_tickets
    where id = p_ticket_id and telegram_user_id = v_user_id
    for update;
    if not found or v_ticket.status = 'closed' then return 'ticket_unavailable'; end if;
    if p_source_update_id is not null and exists (
        select 1
        from public.telegram_support_messages
        where source_update_id = p_source_update_id
          and ticket_id = p_ticket_id
    ) then
        return 'already_submitted';
    end if;
    if v_ticket.status <> 'awaiting_customer' then return 'awaiting_admin'; end if;
    if (v_body is null and v_media_file_id is null)
       or (v_body is not null and pg_catalog.char_length(v_body) > 4000)
       or (v_media_file_id is not null and pg_catalog.char_length(v_media_file_id) > 512)
       or (p_media_type not in ('photo', 'document') and v_media_file_id is not null)
       or (v_media_file_id is null and p_media_type is not null)
    then
        return 'invalid_message';
    end if;

    insert into public.telegram_support_messages (
        ticket_id, sender_type, sender_telegram_user_id, body,
        media_file_id, media_type, source_update_id
    )
    values (
        p_ticket_id, 'customer', v_user_id, v_body,
        v_media_file_id, p_media_type, p_source_update_id
    )
    on conflict (source_update_id) do nothing;

    update public.telegram_support_tickets
    set status = 'awaiting_admin',
        updated_at = pg_catalog.clock_timestamp()
    where id = p_ticket_id;
    return 'submitted';
end;
$$;

create function public.reply_telegram_support_ticket(
    p_admin_telegram_id bigint,
    p_ticket_id uuid,
    p_body text,
    p_request_id uuid default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_ticket public.telegram_support_tickets%rowtype;
    v_message_id bigint;
    v_saved_body text;
begin
    if not exists (
        select 1 from public.telegram_admins
        where telegram_id = p_admin_telegram_id and is_active
    ) then
        return pg_catalog.jsonb_build_object('status', 'unauthorized');
    end if;
    if p_body is null or pg_catalog.char_length(pg_catalog.btrim(p_body)) not between 1 and 4000 then
        return pg_catalog.jsonb_build_object('status', 'invalid_message');
    end if;

    select * into v_ticket
    from public.telegram_support_tickets
    where id = p_ticket_id
    for update;
    if not found then
        return pg_catalog.jsonb_build_object('status', 'ticket_unavailable');
    end if;

    if p_request_id is not null then
        select id, body into v_message_id, v_saved_body
        from public.telegram_support_messages
        where admin_request_id = p_request_id
          and ticket_id = p_ticket_id;
        if v_message_id is not null then
            return pg_catalog.jsonb_build_object(
                'status', 'replied',
                'message_id', v_message_id,
                'body', v_saved_body,
                'telegram_id', (
                    select telegram_id from public.telegram_users
                    where id = v_ticket.telegram_user_id
                ),
                'ticket_number', v_ticket.ticket_number
            );
        end if;
    end if;
    if v_ticket.status = 'closed' then
        return pg_catalog.jsonb_build_object('status', 'ticket_unavailable');
    end if;

    insert into public.telegram_support_messages (
        ticket_id, sender_type, sender_admin_telegram_id, body, admin_request_id
    )
    values (
        p_ticket_id, 'admin', p_admin_telegram_id, pg_catalog.btrim(p_body), p_request_id
    )
    on conflict (admin_request_id) do nothing
    returning id into v_message_id;
    if v_message_id is null and p_request_id is not null then
        select id, body into v_message_id, v_saved_body
        from public.telegram_support_messages
        where admin_request_id = p_request_id
          and ticket_id = p_ticket_id;
        if v_message_id is null then
            return pg_catalog.jsonb_build_object('status', 'request_conflict');
        end if;
    end if;

    update public.telegram_support_tickets
    set status = 'awaiting_customer',
        updated_at = pg_catalog.clock_timestamp()
    where id = p_ticket_id;

    return pg_catalog.jsonb_build_object(
        'status', 'replied',
        'message_id', v_message_id,
        'body', pg_catalog.btrim(p_body),
        'telegram_id', (
            select telegram_id from public.telegram_users
            where id = v_ticket.telegram_user_id
        ),
        'ticket_number', v_ticket.ticket_number
    );
end;
$$;

create function public.close_telegram_support_ticket(
    p_ticket_id uuid,
    p_admin_telegram_id bigint default null,
    p_customer_telegram_id bigint default null
)
returns text
language plpgsql
security invoker
set search_path = ''
as $$
declare
    v_ticket public.telegram_support_tickets%rowtype;
begin
    if p_admin_telegram_id is null and p_customer_telegram_id is null then
        return 'unauthorized';
    end if;
    if p_admin_telegram_id is not null and not exists (
        select 1 from public.telegram_admins
        where telegram_id = p_admin_telegram_id and is_active
    ) then
        return 'unauthorized';
    end if;

    select t.* into v_ticket
    from public.telegram_support_tickets t
    join public.telegram_users u on u.id = t.telegram_user_id
    where t.id = p_ticket_id
      and (
          (p_admin_telegram_id is not null)
          or (p_customer_telegram_id is not null and u.telegram_id = p_customer_telegram_id)
      )
    for update of t;
    if not found then return 'ticket_unavailable'; end if;
    if v_ticket.status = 'closed' then return 'already_closed'; end if;

    update public.telegram_support_tickets
    set status = 'closed',
        closed_at = pg_catalog.clock_timestamp(),
        closed_by_telegram_id = p_admin_telegram_id,
        updated_at = pg_catalog.clock_timestamp()
    where id = p_ticket_id;
    return 'closed';
end;
$$;

revoke all on function public.grant_telegram_points(uuid, integer, text, text, text, bigint)
    from public, anon, authenticated;
revoke all on function public.create_telegram_order_with_points(bigint, text, boolean)
    from public, anon, authenticated;
revoke all on function public.redeem_telegram_points_order(bigint, uuid)
    from public, anon, authenticated;
revoke all on function public.ensure_telegram_points_wallet(bigint, boolean)
    from public, anon, authenticated;
revoke all on function public.update_telegram_loyalty_rules(bigint, integer, integer, integer)
    from public, anon, authenticated;
revoke all on function public.adjust_telegram_points(bigint, bigint, integer, text)
    from public, anon, authenticated;
revoke all on function public.admin_telegram_points_total(bigint)
    from public, anon, authenticated;
revoke all on function public.attach_telegram_referrer(uuid, text)
    from public, anon, authenticated;
revoke all on function public.review_telegram_payment(bigint, uuid, text, text)
    from public, anon, authenticated;
revoke all on function public.open_telegram_support_ticket(bigint, text)
    from public, anon, authenticated;
revoke all on function public.add_telegram_support_message(bigint, uuid, text, text, text, bigint)
    from public, anon, authenticated;
revoke all on function public.reply_telegram_support_ticket(bigint, uuid, text, uuid)
    from public, anon, authenticated;
revoke all on function public.close_telegram_support_ticket(uuid, bigint, bigint)
    from public, anon, authenticated;

grant execute on function public.grant_telegram_points(uuid, integer, text, text, text, bigint)
    to service_role;
grant execute on function public.create_telegram_order_with_points(bigint, text, boolean)
    to service_role;
grant execute on function public.redeem_telegram_points_order(bigint, uuid)
    to service_role;
grant execute on function public.ensure_telegram_points_wallet(bigint, boolean)
    to service_role;
grant execute on function public.update_telegram_loyalty_rules(bigint, integer, integer, integer)
    to service_role;
grant execute on function public.adjust_telegram_points(bigint, bigint, integer, text)
    to service_role;
grant execute on function public.admin_telegram_points_total(bigint)
    to service_role;
grant execute on function public.attach_telegram_referrer(uuid, text)
    to service_role;
grant execute on function public.review_telegram_payment(bigint, uuid, text, text)
    to service_role;
grant execute on function public.open_telegram_support_ticket(bigint, text)
    to service_role;
grant execute on function public.add_telegram_support_message(bigint, uuid, text, text, text, bigint)
    to service_role;
grant execute on function public.reply_telegram_support_ticket(bigint, uuid, text, uuid)
    to service_role;
grant execute on function public.close_telegram_support_ticket(uuid, bigint, bigint)
    to service_role;