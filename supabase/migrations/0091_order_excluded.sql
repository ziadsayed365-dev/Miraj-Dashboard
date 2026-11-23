-- Exclude individual orders from every P&L / delivery-rate calculation.
--
-- Some orders should not count at all: a test order, a data-entry mistake, or a
-- one-off that would distort the figures (e.g. order #79556, a 139,900 EGP order
-- on 2026-11-22 - 3x the next largest that day and ~70x a typical one). There was
-- no way to remove such an order short of deleting it, and a delete does not hold:
-- the nightly Shopify sync upserts by shopify_order_id and re-creates it.
--
-- `excluded` is the durable answer. The sync's upsert payload never lists this
-- column (see src/lib/sync/shopify-orders.ts), so on conflict it is left untouched
-- and the flag survives every pass. Every calculation surface - the daily_pnl and
-- per_product SQL functions below, plus the JS readers in src/lib/reports and
-- src/lib/engine - filters `not excluded`, so a flagged order drops out of
-- revenue, COGS, fees, the delivery-rate denominator and the per-product tables
-- alike, exactly as if it had never been placed.
alter table public.orders add column if not exists excluded boolean not null default false;

comment on column public.orders.excluded is
  'Owner-set: treat this order as if it never existed. Excluded from every P&L and delivery-rate calculation. NOT written by any sync, so it survives Shopify re-syncs.';

-- ---------------------------------------------------------------------------
-- Re-create every function that reads public.orders, adding `and not excluded`
-- at the single point each one scopes its orders. Bodies are otherwise verbatim.
-- ---------------------------------------------------------------------------

create or replace function public.daily_pnl(p_mode text)
 returns table(day date, orders_placed bigint, orders_resolved bigint, orders_received bigint, delivered_count bigint, items_sold bigint, revenue numeric, cogs numeric, gross_revenue numeric, gross_cogs numeric, packaging numeric, bosta_penalty numeric, bosta_fees_paid numeric, cod_cash_fee numeric, open_package_fee numeric, shipping_fee_charged numeric)
 language sql
 stable
as $function$
  with ord as (
    select
      o.id,
      o.egypt_day,
      o.outcome,
      o.cancelled_at,
      o.shipping_fee_charged,
      o.bosta_tracking_number,
      -- Must stay in lockstep with isHandedToCourier() in
      -- src/lib/reports/actual-mode.ts.
      (o.bosta_tracking_number is not null or o.self_delivered) as handed_over
    from public.orders o
    where o.egypt_day is not null
      and not o.excluded
  ),
  -- Every order, whatever its mode or outcome: the Delivery Rate denominator.
  received_agg as (
    select egypt_day as day, count(*) as orders_received
    from ord
    group by egypt_day
  ),
  -- The orders this mode actually reports money and counts on.
  ord2 as (
    select * from ord
    where cancelled_at is null
      and (p_mode = 'performance' or handed_over)
  ),
  -- Cancelled but already handed to Bosta: the package went out and came back,
  -- so it owes a return fee and an open-package fee and nothing else. Included
  -- in both modes - it did reach a courier, so Actual owes it too.
  cancelled_shipped as (
    select
      o.egypt_day as day,
      sum(coalesce(l.allocated_courier_fee, 0)) as penalty,
      sum(coalesce(l.allocated_open_package_fee, 0)) as open_package
    from ord o
    join public.order_line_items l on l.order_id = o.id
    where o.cancelled_at is not null
      and o.bosta_tracking_number is not null
    group by 1
  ),
  order_agg as (
    select
      egypt_day as day,
      count(*) as orders_placed,
      count(*) filter (where outcome in ('delivered','failed_rto','exchange','pickup_return')) as orders_resolved,
      count(*) filter (where outcome = 'delivered') as delivered_count,
      sum(case when outcome is distinct from 'failed_rto' then coalesce(shipping_fee_charged,0) else 0 end) as shipping_fee_charged
    from ord2
    group by egypt_day
  ),
  line_agg as (
    select
      ord2.egypt_day as day,
      sum(l.quantity) as items_sold,
      sum(case when ord2.outcome = 'delivered' then coalesce(l.revenue,0) else 0 end) as revenue,
      sum(case when ord2.outcome = 'delivered'
               then coalesce(l.cost_of_goods,0) - coalesce(l.refund_adjustment,0) - coalesce(l.damage_adjustment,0)
               else 0 end) as cogs,
      sum(coalesce(l.revenue,0)) as gross_revenue,
      sum(coalesce(l.cost_of_goods,0)) as gross_cogs,
      sum(coalesce(l.packing_cost,0)) as packaging,
      sum(case when ord2.outcome = 'failed_rto' then coalesce(l.allocated_courier_fee,0) else 0 end) as bosta_penalty,
      sum(case when ord2.outcome is distinct from 'failed_rto' then coalesce(l.allocated_courier_fee,0) else 0 end) as bosta_fees_paid,
      sum(case when ord2.outcome is distinct from 'failed_rto' then coalesce(l.allocated_cod_cash_fee,0) else 0 end) as cod_cash_fee,
      sum(coalesce(l.allocated_open_package_fee,0)) as open_package_fee
    from ord2
    join public.order_line_items l on l.order_id = ord2.id
    group by ord2.egypt_day
  ),
  days as (
    select day from received_agg
    union select day from order_agg
    union select day from line_agg
    union select day from cancelled_shipped
  )
  select
    d.day,
    coalesce(oa.orders_placed, 0),
    coalesce(oa.orders_resolved, 0),
    coalesce(ra.orders_received, 0),
    coalesce(oa.delivered_count, 0),
    coalesce(la.items_sold, 0),
    coalesce(la.revenue, 0),
    coalesce(la.cogs, 0),
    coalesce(la.gross_revenue, 0),
    coalesce(la.gross_cogs, 0),
    coalesce(la.packaging, 0),
    -- Returns plus cancellations that had already shipped.
    coalesce(la.bosta_penalty, 0) + coalesce(cs.penalty, 0),
    coalesce(la.bosta_fees_paid, 0),
    coalesce(la.cod_cash_fee, 0),
    coalesce(la.open_package_fee, 0) + coalesce(cs.open_package, 0),
    coalesce(oa.shipping_fee_charged, 0)
  from days d
  left join received_agg ra on ra.day = d.day
  left join order_agg oa on oa.day = d.day
  left join line_agg la on la.day = d.day
  left join cancelled_shipped cs on cs.day = d.day;
$function$;

create or replace function public.monthly_order_mix()
 returns table(month text, cancelled bigint, never_handed bigint, open_at_courier bigint, open_never_handed bigint)
 language sql
 stable
as $function$
  with o as (
    select
      to_char(orders.egypt_day, 'YYYY-MM') as month,
      orders.cancelled_at is not null as cancelled,
      (orders.bosta_tracking_number is null and not coalesce(orders.self_delivered, false)) as never_handed,
      coalesce(orders.outcome, '') in ('delivered', 'failed_rto', 'exchange', 'pickup_return') as resolved
    from public.orders
    where orders.egypt_day is not null
      and not orders.excluded
  )
  select
    o.month,
    count(*) filter (where o.cancelled)::bigint,
    count(*) filter (where o.never_handed)::bigint,
    count(*) filter (where not o.cancelled and not o.resolved and not o.never_handed)::bigint,
    count(*) filter (where not o.cancelled and not o.resolved and o.never_handed)::bigint
  from o
  group by o.month;
$function$;

create or replace function public.per_product_daily_stats(p_product_id bigint, p_mode text, p_from date, p_to date)
 returns table(day date, items_sold bigint, revenue numeric, cogs numeric)
 language sql
 stable
as $function$
  select
    o.egypt_day as day,
    coalesce(sum(l.quantity) filter (where o.cancelled_at is null), 0) as items_sold,
    sum(case when o.cancelled_at is not null then coalesce(l.quantity, 0) * coalesce(l.unit_price, 0)
             else coalesce(l.revenue, 0) end) as revenue,
    sum(case when o.cancelled_at is not null then coalesce(l.quantity, 0) * public.line_unit_cost(l.variant_id, l.product_id, o.egypt_day)
             else coalesce(l.cost_of_goods, 0) end) as cogs
  from public.order_line_items l
  join public.orders o on o.id = l.order_id
  where l.product_id = p_product_id
    and o.egypt_day >= p_from
    and o.egypt_day <= p_to
    and not o.excluded
    and (p_mode = 'performance' or o.bosta_tracking_number is not null or o.self_delivered)
  group by o.egypt_day;
$function$;

create or replace function public.per_product_stats(p_mode text, p_from date, p_to date)
 returns table(product_id bigint, variant_id bigint, orders_placed bigint, orders_resolved bigint, items_sold bigint, revenue numeric, cogs numeric)
 language sql
 stable
as $function$
  with ord as (
    select o.id, o.outcome, o.egypt_day, (o.cancelled_at is not null) as cancelled
    from public.orders o
    where o.egypt_day >= p_from
      and o.egypt_day <= p_to
      and not o.excluded
      -- Must stay in lockstep with isHandedToCourier() in src/lib/reports/actual-mode.ts.
      and (p_mode = 'performance' or o.bosta_tracking_number is not null or o.self_delivered)
  )
  select
    l.product_id,
    l.variant_id,
    count(*) filter (where not ord.cancelled) as orders_placed,
    count(*) filter (where not ord.cancelled and ord.outcome in ('delivered','failed_rto','exchange','pickup_return')) as orders_resolved,
    coalesce(sum(l.quantity) filter (where not ord.cancelled), 0) as items_sold,
    sum(case when ord.cancelled then coalesce(l.quantity, 0) * coalesce(l.unit_price, 0)
             else coalesce(l.revenue, 0) end) as revenue,
    sum(case when ord.cancelled then coalesce(l.quantity, 0) * public.line_unit_cost(l.variant_id, l.product_id, ord.egypt_day)
             else coalesce(l.cost_of_goods, 0) end) as cogs
  from ord
  join public.order_line_items l on l.order_id = ord.id
  where l.product_id is not null
  group by l.product_id, l.variant_id;
$function$;

create or replace function public.product_monthly_delivery()
 returns table(product_id bigint, month text, received bigint, placed bigint, delivered bigint)
 language sql
 stable
as $function$
  select
    li.product_id::bigint                                           as product_id,
    to_char(o.egypt_day, 'YYYY-MM')                                 as month,
    count(*)::bigint                                                as received,
    -- Alias for `received`, kept for the builds that read `placed` - every one
    -- before 2026-09-18. Costs a duplicate column and means a rollback to any
    -- of them still renders the tab instead of showing an empty grid.
    count(*)::bigint                                                as placed,
    count(*) filter (
      where o.outcome = 'delivered' and o.cancelled_at is null
    )::bigint                                                       as delivered
  from public.order_line_items li
  join public.orders o on o.id = li.order_id
  where li.product_id is not null
    and not o.excluded
  group by li.product_id, to_char(o.egypt_day, 'YYYY-MM');
$function$;

-- ---------------------------------------------------------------------------
-- Flag the order this change was made for: #79556, a 139,900 EGP order placed
-- 2026-11-22 (shopify_order_id 19021677461581). Matched by the stable Shopify id.
-- ---------------------------------------------------------------------------
update public.orders set excluded = true where shopify_order_id = 19021677461581;
