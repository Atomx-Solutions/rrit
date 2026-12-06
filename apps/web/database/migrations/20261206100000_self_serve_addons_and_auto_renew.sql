-- Customers buy posts, videos and credits on top of their running package
-- without waiting for an offer, and may let a package renew every month
-- through a Paddle subscription they agreed to at checkout.

ALTER TABLE public.custom_packages
  ADD COLUMN IF NOT EXISTS self_serve boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS auto_renew boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS paddle_subscription_id text;
CREATE INDEX IF NOT EXISTS custom_packages_paddle_subscription
  ON public.custom_packages (paddle_subscription_id, ends_at DESC)
  WHERE paddle_subscription_id IS NOT NULL;

ALTER TABLE public.paddle_payment_orders
  ADD COLUMN IF NOT EXISTS auto_renew boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS paddle_subscription_id text;
CREATE INDEX IF NOT EXISTS paddle_payment_orders_subscription
  ON public.paddle_payment_orders (paddle_subscription_id, created_at)
  WHERE paddle_subscription_id IS NOT NULL;
ALTER TABLE public.paddle_payment_orders
  DROP CONSTRAINT IF EXISTS paddle_payment_orders_purpose_check;
ALTER TABLE public.paddle_payment_orders
  ADD CONSTRAINT paddle_payment_orders_purpose_check
  CHECK (purpose IN ('parent_package', 'add_on', 'renewal'));

-- A self-serve add-on: priced here, at the platform rates the billing page
-- shows, never from an amount the browser sends. Only sold on top of a
-- package that is running.
CREATE OR REPLACE FUNCTION app.create_self_serve_addon(
  p_organization_id uuid, p_posts integer, p_videos integer, p_credits integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  parent public.custom_packages%ROWTYPE;
  post_rate integer;
  video_rate integer;
  credit_rate integer;
  selected_currency text;
  total integer;
  created_id uuid;
BEGIN
  IF p_posts IS NULL OR p_videos IS NULL OR p_credits IS NULL
     OR p_posts < 0 OR p_videos < 0 OR p_credits < 0
     OR p_posts > 1000 OR p_videos > 1000 OR p_credits > 1000000
     OR p_posts + p_videos + p_credits = 0 THEN
    RAISE EXCEPTION 'ADDON_INVALID' USING ERRCODE = 'P0001';
  END IF;

  SELECT * INTO parent FROM public.custom_packages
   WHERE organization_id = p_organization_id AND status = 'active'
     AND starts_at <= pg_catalog.now() AND ends_at > pg_catalog.now()
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'ACTIVE_PACKAGE_REQUIRED' USING ERRCODE = 'P0001';
  END IF;

  SELECT custom_package_post_price_cents, custom_package_video_price_cents,
         CASE WHEN package_currency = 'EUR' THEN 'EUR' ELSE 'CHF' END
    INTO post_rate, video_rate, selected_currency
    FROM public.platform_settings WHERE singleton;
  SELECT credit_price_cents INTO credit_rate FROM public.credit_pricing WHERE singleton;
  IF (p_posts > 0 AND COALESCE(post_rate, 0) <= 0)
     OR (p_videos > 0 AND COALESCE(video_rate, 0) <= 0)
     OR (p_credits > 0 AND COALESCE(credit_rate, 0) <= 0) THEN
    RAISE EXCEPTION 'ADDON_PRICE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  total := p_posts * COALESCE(post_rate, 0) + p_videos * COALESCE(video_rate, 0)
    + p_credits * COALESCE(credit_rate, 0);

  -- An earlier add-on the customer opened but never paid is replaced.
  UPDATE public.paddle_payment_orders AS payment
     SET status = 'canceled', updated_at = pg_catalog.now()
    FROM public.custom_packages AS draft
   WHERE draft.id = payment.package_id AND draft.organization_id = p_organization_id
     AND draft.self_serve AND draft.status = 'draft' AND payment.status = 'pending';
  UPDATE public.custom_packages
     SET status = 'cancelled', updated_at = pg_catalog.now()
   WHERE organization_id = p_organization_id AND self_serve AND status = 'draft';

  INSERT INTO public.custom_packages
    (organization_id, name, posts_included, videos_included, credits_included,
     post_price_cents, video_price_cents, price_cents, suggested_price_cents,
     currency, starts_at, ends_at, status, self_serve)
  VALUES
    (p_organization_id, parent.name, p_posts, p_videos, p_credits,
     COALESCE(post_rate, 0), COALESCE(video_rate, 0), total, total,
     selected_currency, pg_catalog.now(), parent.ends_at, 'draft', true)
  RETURNING id INTO created_id;
  RETURN created_id;
END
$function$;
REVOKE ALL ON FUNCTION app.create_self_serve_addon(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_self_serve_addon(uuid, integer, integer, integer) TO app_runtime;

-- A package of its own, bought without an offer: a month from today at the
-- platform rates. The team may still send an offer at a price of its own.
CREATE OR REPLACE FUNCTION app.create_self_serve_package(
  p_organization_id uuid, p_posts integer, p_videos integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  post_rate integer;
  video_rate integer;
  selected_currency text;
  created_id uuid;
BEGIN
  IF p_posts IS NULL OR p_videos IS NULL OR p_posts < 1 OR p_posts > 1000
     OR p_videos < 0 OR p_videos > 1000 THEN
    RAISE EXCEPTION 'PACKAGE_INVALID' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.custom_packages
              WHERE organization_id = p_organization_id AND status = 'active') THEN
    RAISE EXCEPTION 'PACKAGE_ACTIVE_EXISTS' USING ERRCODE = 'P0001';
  END IF;

  SELECT custom_package_post_price_cents, custom_package_video_price_cents,
         CASE WHEN package_currency = 'EUR' THEN 'EUR' ELSE 'CHF' END
    INTO post_rate, video_rate, selected_currency
    FROM public.platform_settings WHERE singleton;
  IF COALESCE(post_rate, 0) <= 0 OR (p_videos > 0 AND COALESCE(video_rate, 0) <= 0) THEN
    RAISE EXCEPTION 'ADDON_PRICE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.paddle_payment_orders AS payment
     SET status = 'canceled', updated_at = pg_catalog.now()
    FROM public.custom_packages AS draft
   WHERE draft.id = payment.package_id AND draft.organization_id = p_organization_id
     AND draft.self_serve AND draft.status = 'draft' AND payment.status = 'pending';
  UPDATE public.custom_packages
     SET status = 'cancelled', updated_at = pg_catalog.now()
   WHERE organization_id = p_organization_id AND self_serve AND status = 'draft';

  INSERT INTO public.custom_packages
    (organization_id, name, posts_included, videos_included, credits_included,
     post_price_cents, video_price_cents, price_cents, suggested_price_cents,
     currency, starts_at, ends_at, status, self_serve)
  VALUES
    (p_organization_id, 'Framic', p_posts, p_videos, 0,
     post_rate, COALESCE(video_rate, 0),
     p_posts * post_rate + p_videos * COALESCE(video_rate, 0),
     p_posts * post_rate + p_videos * COALESCE(video_rate, 0),
     selected_currency, pg_catalog.now(), pg_catalog.now() + interval '1 month', 'draft', true)
  RETURNING id INTO created_id;
  RETURN created_id;
END
$function$;
REVOKE ALL ON FUNCTION app.create_self_serve_package(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_self_serve_package(uuid, integer, integer) TO app_runtime;

-- The first payment of a subscription ties it to the package it activated
-- and lines the package's end up with Paddle's billing period.
CREATE OR REPLACE FUNCTION app.link_paddle_subscription(
  p_order_id uuid, p_subscription_id text, p_period_ends_at timestamptz
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  payment_order public.paddle_payment_orders%ROWTYPE;
  target uuid;
BEGIN
  SELECT * INTO payment_order FROM public.paddle_payment_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND OR payment_order.status <> 'paid' OR NOT payment_order.auto_renew THEN RETURN; END IF;
  UPDATE public.paddle_payment_orders
     SET paddle_subscription_id = p_subscription_id, updated_at = pg_catalog.now()
   WHERE id = p_order_id;
  SELECT COALESCE(package.parent_package_id, package.id) INTO target
    FROM public.custom_packages AS package WHERE package.id = payment_order.package_id;
  UPDATE public.custom_packages
     SET paddle_subscription_id = p_subscription_id, auto_renew = true,
         ends_at = GREATEST(ends_at, COALESCE(p_period_ends_at, ends_at)),
         updated_at = pg_catalog.now()
   WHERE id = target AND status = 'active';
END
$function$;
REVOKE ALL ON FUNCTION app.link_paddle_subscription(uuid, text, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.link_paddle_subscription(uuid, text, timestamptz) TO app_runtime;

-- A monthly renewal becomes an order for the same posts, videos and credits
-- the customer first bought. app.process_paddle_payment then joins it to the
-- running package, or starts a new one when the old one has already ended.
CREATE OR REPLACE FUNCTION app.prepare_paddle_renewal(
  p_subscription_id text, p_transaction_id text,
  p_period_starts_at timestamptz, p_period_ends_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  existing uuid;
  base public.paddle_payment_orders%ROWTYPE;
  source public.custom_packages%ROWTYPE;
  period_start timestamptz;
  renewal_package uuid;
  renewal_order uuid;
BEGIN
  SELECT id INTO existing FROM public.paddle_payment_orders WHERE paddle_transaction_id = p_transaction_id;
  IF FOUND THEN RETURN existing; END IF;

  SELECT * INTO base FROM public.paddle_payment_orders
   WHERE paddle_subscription_id = p_subscription_id AND purpose = 'parent_package' AND status = 'paid'
   ORDER BY created_at LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paddle subscription has no first order: %', p_subscription_id;
  END IF;
  SELECT * INTO source FROM public.custom_packages
   WHERE paddle_subscription_id = p_subscription_id AND organization_id = base.organization_id
     AND status IN ('active', 'expired', 'cancelled')
   ORDER BY ends_at DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paddle subscription has no package: %', p_subscription_id;
  END IF;

  period_start := COALESCE(p_period_starts_at, GREATEST(source.ends_at, pg_catalog.now()));
  INSERT INTO public.custom_packages
    (organization_id, name, posts_included, videos_included, credits_included,
     post_price_cents, video_price_cents, price_cents, suggested_price_cents,
     currency, starts_at, ends_at, status, notes, auto_renew, paddle_subscription_id)
  VALUES
    (base.organization_id, source.name, base.posts_included, base.videos_included, base.credits_included,
     source.post_price_cents, source.video_price_cents, base.amount_cents, base.amount_cents,
     base.currency, period_start, COALESCE(p_period_ends_at, period_start + interval '1 month'),
     'draft', 'Automatic monthly renewal', true, p_subscription_id)
  RETURNING id INTO renewal_package;

  INSERT INTO public.paddle_payment_orders
    (organization_id, package_id, purpose, posts_included, videos_included, credits_included,
     amount_cents, currency, paddle_transaction_id, auto_renew, paddle_subscription_id)
  VALUES
    (base.organization_id, renewal_package, 'renewal', base.posts_included, base.videos_included,
     base.credits_included, base.amount_cents, base.currency, p_transaction_id, true, p_subscription_id)
  RETURNING id INTO renewal_order;
  RETURN renewal_order;
END
$function$;
REVOKE ALL ON FUNCTION app.prepare_paddle_renewal(text, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prepare_paddle_renewal(text, text, timestamptz, timestamptz) TO app_runtime;

-- Pays the renewal and carries the running package to the end of the new
-- billing period. Joining an add-on keeps the package's own end, so the
-- renewal sets it here. Repeated deliveries of the same charge change nothing.
CREATE OR REPLACE FUNCTION app.process_paddle_renewal(
  p_subscription_id text, p_transaction_id text, p_event_id text,
  p_period_starts_at timestamptz, p_period_ends_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  renewal_order public.paddle_payment_orders%ROWTYPE;
  renewal_ends_at timestamptz;
BEGIN
  SELECT * INTO renewal_order FROM public.paddle_payment_orders
   WHERE id = app.prepare_paddle_renewal(p_subscription_id, p_transaction_id, p_period_starts_at, p_period_ends_at);
  SELECT ends_at INTO renewal_ends_at FROM public.custom_packages WHERE id = renewal_order.package_id;
  PERFORM app.process_paddle_payment(renewal_order.id, p_transaction_id, p_event_id);
  UPDATE public.custom_packages
     SET ends_at = GREATEST(ends_at, renewal_ends_at), auto_renew = true, updated_at = pg_catalog.now()
   WHERE paddle_subscription_id = p_subscription_id AND status = 'active'
     AND organization_id = renewal_order.organization_id;
  RETURN renewal_order.id;
END
$function$;
REVOKE ALL ON FUNCTION app.process_paddle_renewal(text, text, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.process_paddle_renewal(text, text, text, timestamptz, timestamptz) TO app_runtime;

-- Whether the subscription will charge again, as Paddle or the customer last
-- said. Ended packages keep the value they ended with.
CREATE OR REPLACE FUNCTION app.set_paddle_auto_renew(p_subscription_id text, p_enabled boolean)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  UPDATE public.custom_packages
     SET auto_renew = p_enabled, updated_at = pg_catalog.now()
   WHERE paddle_subscription_id = p_subscription_id AND status IN ('active', 'draft')
     AND auto_renew IS DISTINCT FROM p_enabled;
$function$;
REVOKE ALL ON FUNCTION app.set_paddle_auto_renew(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_paddle_auto_renew(text, boolean) TO app_runtime;

-- A renewing package waits two days past its end for Paddle's charge before
-- it expires and takes its unused credits with it.
CREATE OR REPLACE FUNCTION app.expire_custom_packages(p_now timestamptz DEFAULT pg_catalog.now())
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  expired_count integer;
BEGIN
  WITH expired AS (
    UPDATE public.custom_packages
       SET status = 'expired', updated_at = p_now
     WHERE status = 'active' AND ends_at <= p_now
       AND NOT (auto_renew AND paddle_subscription_id IS NOT NULL
                AND ends_at > p_now - interval '2 days')
     RETURNING id, organization_id
  ), audited AS (
    INSERT INTO public.audit_events
      (business_id, organization_id, actor_id, action, resource_type, resource_id, result, metadata, revision)
    SELECT
      expired.organization_id,
      expired.organization_id,
      business.owner_id,
      'admin_custom_package.expired',
      'custom_package',
      expired.id::text,
      'succeeded',
      pg_catalog.jsonb_build_object(
        'event_type', 'admin_custom_package_change',
        'actor_email', 'system',
        'changes', pg_catalog.jsonb_build_object('status', 'expired', 'action', 'expiry'),
        'before', pg_catalog.jsonb_build_object('status', 'active'),
        'after', pg_catalog.jsonb_build_object('status', 'expired')
      ),
      business.revision
    FROM expired
    JOIN public.businesses AS business ON business.id = expired.organization_id
    RETURNING id
  )
  SELECT count(*)::integer INTO expired_count FROM audited;
  RETURN expired_count;
END
$function$;
REVOKE ALL ON FUNCTION app.expire_custom_packages(timestamptz) FROM PUBLIC;

-- A package that renews by itself does not get the "your package ends" email.
CREATE OR REPLACE FUNCTION public.package_expiry_reminders_due()
RETURNS TABLE (
  package_id uuid,
  organization_id uuid,
  organization_name text,
  package_name text,
  ends_at timestamptz,
  email text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  SELECT package.id, package.organization_id, organization.name,
         package.name, package.ends_at, account.email::text
    FROM public.custom_packages AS package
    JOIN public.organizations AS organization ON organization.id = package.organization_id
    JOIN public.organization_memberships AS membership
      ON membership.organization_id = package.organization_id
     AND membership.role = 'owner'
     AND membership.status = 'active'
    JOIN auth.users AS account ON account.id = membership.user_id
    CROSS JOIN public.platform_settings AS settings
    LEFT JOIN public.package_expiry_reminders AS reminder ON reminder.package_id = package.id
   WHERE package.status = 'active'
     AND NOT package.auto_renew
     AND package.ends_at > pg_catalog.now()
     AND package.ends_at <= pg_catalog.now() + make_interval(days => settings.package_expiry_reminder_days)
     AND (
       reminder.package_id IS NULL
       OR (reminder.status = 'failed' AND reminder.updated_at < pg_catalog.now() - interval '6 hours')
     )
   ORDER BY package.ends_at, package.id
   LIMIT 100;
$function$;
REVOKE ALL ON FUNCTION public.package_expiry_reminders_due() FROM PUBLIC;

-- A renewal charge carries the first order in its custom data; the invoice
-- belongs to the order made for that very transaction when there is one.
CREATE OR REPLACE FUNCTION app.issue_paddle_invoice(p_transaction_id text, p_buyer jsonb DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
-- public first: app.next_invoice_sequence reads current_schema() and refuses
-- to number invoices when that reports pg_catalog.
SET search_path = public, pg_catalog
AS $function$
DECLARE
  tx jsonb;
  payment_order public.paddle_payment_orders%ROWTYPE;
  settings public.invoice_settings%ROWTYPE;
  buyer jsonb;
  invoice_source text;
  issued timestamptz;
  year integer;
  seq integer;
  subtotal integer;
  discount integer;
  vat integer;
  lines jsonb;
  stored_currency text;
  existing uuid;
  new_id uuid;
BEGIN
  SELECT payload->'data' INTO tx
    FROM public.paddle_webhook_events
   WHERE payload->'data'->>'id' = p_transaction_id
     AND event_type IN ('transaction.completed', 'transaction.paid')
   ORDER BY (event_type = 'transaction.completed') DESC, occurred_at DESC
   LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paddle transaction not stored: %', p_transaction_id;
  END IF;

  SELECT * INTO payment_order
    FROM public.paddle_payment_orders
   WHERE paddle_transaction_id = p_transaction_id
      OR id = (tx->'custom_data'->>'orderId')::uuid
   ORDER BY (paddle_transaction_id IS NOT DISTINCT FROM p_transaction_id) DESC
   LIMIT 1;
  IF NOT FOUND OR payment_order.status <> 'paid' THEN
    RETURN NULL;
  END IF;

  invoice_source := CASE
    WHEN payment_order.posts_included = 0 AND payment_order.videos_included = 0 THEN 'credit_top_up'
    WHEN payment_order.posts_included = 0 AND payment_order.credits_included = 0 THEN 'video_purchase'
    ELSE 'custom_package'
  END;

  -- One invoice per Paddle transaction: webhook retries and the backfill never
  -- issue a second one.
  SELECT id INTO existing FROM public.invoices
   WHERE organization_id = payment_order.organization_id
     AND source_type = invoice_source
     AND source_reference = p_transaction_id;
  IF FOUND THEN
    RETURN existing;
  END IF;

  SELECT * INTO settings FROM public.invoice_settings WHERE singleton = true;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice settings are not configured.';
  END IF;

  -- Paddle collects the buyer at checkout and the webhook passes it on; the
  -- organization's stored details remain for a backfill that has no buyer.
  SELECT COALESCE(p_buyer, pg_catalog.jsonb_build_object(
           'name', COALESCE(details.legal_name, organization.name),
           'address', COALESCE(details.address, ''), 'city', COALESCE(details.city, ''),
           'country', COALESCE(details.country, ''), 'fiscalNumber', COALESCE(details.fiscal_number, '')))
    INTO buyer
    FROM public.organizations AS organization
    LEFT JOIN public.organization_billing_details AS details ON details.organization_id = organization.id
   WHERE organization.id = payment_order.organization_id;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'description', item->'product'->>'name',
           'quantity', (item->>'quantity')::integer,
           'unitPriceCents', (item->'unit_totals'->>'subtotal')::integer,
           'totalCents', (item->'totals'->>'subtotal')::integer))
    INTO lines
    FROM pg_catalog.jsonb_array_elements(tx->'details'->'line_items') AS item;

  -- Paddle's subtotal is before discount; the discount becomes its own line so
  -- the lines still add up to the net amount that was taxed.
  discount := COALESCE((tx->'details'->'totals'->>'discount')::integer, 0);
  IF discount <> 0 THEN
    lines := COALESCE(lines, '[]'::jsonb) || pg_catalog.jsonb_build_object(
      'description', 'Discount', 'quantity', 1,
      'unitPriceCents', -discount, 'totalCents', -discount);
  END IF;
  subtotal := (tx->'details'->'totals'->>'subtotal')::integer - discount;
  vat := (tx->'details'->'totals'->>'tax')::integer;
  issued := COALESCE((tx->>'billed_at')::timestamptz, payment_order.paid_at, pg_catalog.now());
  year := pg_catalog.date_part('year', issued AT TIME ZONE 'UTC')::integer;
  seq := app.next_invoice_sequence(year);

  INSERT INTO public.invoices
    (organization_id, number, year, sequence, kind, issued_at, seller, buyer, lines,
     subtotal_cents, vat_rate_basis_points, vat_cents, total_cents, source_type, source_reference)
  VALUES (
    payment_order.organization_id,
    settings.number_prefix || '-' || year::text || '-' || pg_catalog.lpad(seq::text, 6, '0'),
    year, seq, 'invoice', issued,
    pg_catalog.jsonb_build_object(
      'name', settings.seller_name,
      'address', settings.seller_address,
      'fiscalNumber', settings.seller_fiscal_number
    ),
    buyer, COALESCE(lines, '[]'::jsonb),
    subtotal,
    COALESCE(pg_catalog.round((tx->'details'->'line_items'->0->>'tax_rate')::numeric * 10000)::integer, 0),
    vat, (tx->'details'->'totals'->>'grand_total')::integer,
    invoice_source, p_transaction_id
  )
  RETURNING id, currency INTO new_id, stored_currency;

  -- The invoice currency is the platform currency (set by trigger); amounts
  -- are Paddle's. If the two disagree the record would be wrong, so refuse.
  IF stored_currency <> tx->>'currency_code' THEN
    RAISE EXCEPTION 'Paddle charged % but invoices are kept in %', tx->>'currency_code', stored_currency;
  END IF;

  -- Paddle already collected it: the invoice opens paid, never overdue.
  UPDATE public.invoice_payments
     SET status = 'paid',
         paid_at = COALESCE((tx->'payments'->0->>'captured_at')::timestamptz, issued),
         method = CASE WHEN tx->'payments'->0->'method_details'->>'type' = 'card' THEN 'card' ELSE 'other' END,
         note = 'Paddle ' || COALESCE(tx->>'invoice_number', '') || ' · ' || p_transaction_id,
         updated_at = pg_catalog.now()
   WHERE invoice_id = new_id;

  RETURN new_id;
END
$function$;
REVOKE ALL ON FUNCTION app.issue_paddle_invoice(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.issue_paddle_invoice(text, jsonb) TO app_runtime;
