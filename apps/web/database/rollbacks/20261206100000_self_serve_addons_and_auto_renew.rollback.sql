-- Rollback for 20261206100000_self_serve_addons_and_auto_renew.sql.
--
-- NOT a migration: it lives outside database/migrations so the migrator never
-- runs it. Run it by hand, in one transaction, only AFTER the application
-- code that uses these columns has been reverted and redeployed.
--
-- It refuses to run once a Paddle subscription or a renewal has been
-- recorded: dropping those columns would lose which customer pays monthly.
-- Cancel those subscriptions in Paddle first, then decide by hand.
--
-- Packages already bought self-serve stay as they are: ordinary paid packages.

BEGIN;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.paddle_payment_orders
              WHERE purpose = 'renewal' OR paddle_subscription_id IS NOT NULL)
     OR EXISTS (SELECT 1 FROM public.custom_packages WHERE paddle_subscription_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Paddle subscriptions are recorded; rollback would lose them. Cancel them in Paddle and resolve by hand.';
  END IF;
END
$$;

-- Unpaid self-serve drafts would otherwise show up as offers from the team.
UPDATE public.paddle_payment_orders AS payment
   SET status = 'canceled', updated_at = pg_catalog.now()
  FROM public.custom_packages AS draft
 WHERE draft.id = payment.package_id AND draft.self_serve
   AND draft.status = 'draft' AND payment.status = 'pending';
UPDATE public.custom_packages
   SET status = 'cancelled', updated_at = pg_catalog.now()
 WHERE self_serve AND status = 'draft';

DROP FUNCTION IF EXISTS app.create_self_serve_addon(uuid, integer, integer, integer);
DROP FUNCTION IF EXISTS app.create_self_serve_package(uuid, integer, integer);
DROP FUNCTION IF EXISTS app.process_paddle_renewal(text, text, text, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS app.prepare_paddle_renewal(text, text, timestamptz, timestamptz);
DROP FUNCTION IF EXISTS app.link_paddle_subscription(uuid, text, timestamptz);
DROP FUNCTION IF EXISTS app.set_paddle_auto_renew(text, boolean);

-- The previous versions, exactly as the earlier migrations defined them.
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
     AND package.ends_at > pg_catalog.now()
     AND package.ends_at <= pg_catalog.now() + make_interval(days => settings.package_expiry_reminder_days)
     AND (
       reminder.package_id IS NULL
       OR (reminder.status = 'failed' AND reminder.updated_at < pg_catalog.now() - interval '6 hours')
     )
   ORDER BY package.ends_at, package.id
   LIMIT 100;
$function$;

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
   WHERE id = (tx->'custom_data'->>'orderId')::uuid;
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

ALTER TABLE public.paddle_payment_orders DROP CONSTRAINT IF EXISTS paddle_payment_orders_purpose_check;
ALTER TABLE public.paddle_payment_orders
  ADD CONSTRAINT paddle_payment_orders_purpose_check CHECK (purpose IN ('parent_package', 'add_on'));
DROP INDEX IF EXISTS public.paddle_payment_orders_subscription;
ALTER TABLE public.paddle_payment_orders
  DROP COLUMN IF EXISTS paddle_subscription_id,
  DROP COLUMN IF EXISTS auto_renew;

DROP INDEX IF EXISTS public.custom_packages_paddle_subscription;
ALTER TABLE public.custom_packages
  DROP COLUMN IF EXISTS paddle_subscription_id,
  DROP COLUMN IF EXISTS auto_renew,
  DROP COLUMN IF EXISTS self_serve;

-- Lets the migration run again later.
DELETE FROM public.schema_migrations WHERE name = '20261206100000_self_serve_addons_and_auto_renew.sql';

COMMIT;
