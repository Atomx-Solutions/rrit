-- Prices by the country a business is registered in. The business chooses its
-- country once, in onboarding; only the superadmin changes it later, so a VPN
-- never changes what a business pays. A country with an active row here has
-- its own currency and rates; every other country pays the platform rates.

-- Country prices and a business's country are platform-level changes, kept
-- in the audit like the other Admin settings.
ALTER TABLE public.audit_events DROP CONSTRAINT IF EXISTS audit_events_scope_check;
ALTER TABLE public.audit_events
  ADD CONSTRAINT audit_events_scope_check CHECK (
    (organization_id IS NOT NULL AND business_id IS NOT NULL)
    OR (organization_id IS NULL AND business_id IS NULL
        AND resource_type IN ('plan', 'credit_pricing', 'invoice_settings', 'platform_settings',
          'package_request', 'custom_package', 'organization_invitation', 'invoice_payment',
          'client_feedback', 'music_track', 'music_mood', 'platform_admin', 'organization',
          'country_price', 'organization_country'))
  ) NOT VALID;
ALTER TABLE public.audit_events VALIDATE CONSTRAINT audit_events_scope_check;

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS country_code text
  CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$');

CREATE TABLE IF NOT EXISTS public.country_prices (
  country_code text PRIMARY KEY CHECK (country_code ~ '^[A-Z]{2}$'),
  language text NOT NULL CHECK (language IN ('sq', 'en', 'de', 'fr', 'it', 'tr')),
  currency text NOT NULL CHECK (currency IN ('CHF', 'EUR')),
  post_price_cents integer NOT NULL CHECK (post_price_cents BETWEEN 1 AND 1000000),
  video_price_cents integer NOT NULL CHECK (video_price_cents BETWEEN 1 AND 1000000),
  credit_price_cents integer NOT NULL CHECK (credit_price_cents BETWEEN 1 AND 100000),
  -- When the prices were set as a discount on the standard ones, the percent
  -- it was; the prices themselves are what a business pays.
  discount_percent integer CHECK (discount_percent IS NULL OR discount_percent BETWEEN 1 AND 99),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Read and written only by the service role (Admin) and the functions below.
ALTER TABLE public.country_prices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.country_prices FROM PUBLIC;

-- The rates a business buys at: its country's, when that country has an
-- active row, otherwise the platform's.
CREATE OR REPLACE FUNCTION public.organization_package_rates(p_organization_id uuid)
RETURNS TABLE (post_price_cents integer, video_price_cents integer, credit_price_cents integer,
               currency text, country_code text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT COALESCE(country.post_price_cents, settings.custom_package_post_price_cents),
         COALESCE(country.video_price_cents, settings.custom_package_video_price_cents),
         COALESCE(country.credit_price_cents, credit.credit_price_cents),
         COALESCE(country.currency, CASE WHEN settings.package_currency = 'EUR' THEN 'EUR' ELSE 'CHF' END),
         country.country_code
    FROM public.platform_settings AS settings
    CROSS JOIN public.credit_pricing AS credit
    LEFT JOIN public.organizations AS organization ON organization.id = p_organization_id
    LEFT JOIN public.country_prices AS country
      ON country.country_code = organization.country_code AND country.active
   WHERE settings.singleton AND credit.singleton
$function$;
REVOKE ALL ON FUNCTION public.organization_package_rates(uuid) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.organization_package_rates(uuid) TO app_runtime;
  END IF;
END
$$;

-- The self-serve functions price at the business's own rates from now on.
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
  rates record;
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

  SELECT * INTO rates FROM public.organization_package_rates(p_organization_id);
  IF (p_posts > 0 AND COALESCE(rates.post_price_cents, 0) <= 0)
     OR (p_videos > 0 AND COALESCE(rates.video_price_cents, 0) <= 0)
     OR (p_credits > 0 AND COALESCE(rates.credit_price_cents, 0) <= 0) THEN
    RAISE EXCEPTION 'ADDON_PRICE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  -- An add-on is paid with its package, so it must be in the package's
  -- currency; a country row added after the package was bought waits for the
  -- next package.
  IF rates.currency <> parent.currency THEN
    RAISE EXCEPTION 'ADDON_PRICE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  total := p_posts * COALESCE(rates.post_price_cents, 0) + p_videos * COALESCE(rates.video_price_cents, 0)
    + p_credits * COALESCE(rates.credit_price_cents, 0);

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
     COALESCE(rates.post_price_cents, 0), COALESCE(rates.video_price_cents, 0), total, total,
     rates.currency, pg_catalog.now(), parent.ends_at, 'draft', true)
  RETURNING id INTO created_id;
  RETURN created_id;
END
$function$;
REVOKE ALL ON FUNCTION app.create_self_serve_addon(uuid, integer, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_self_serve_addon(uuid, integer, integer, integer) TO app_runtime;

CREATE OR REPLACE FUNCTION app.create_self_serve_package(
  p_organization_id uuid, p_posts integer, p_videos integer
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  rates record;
  total integer;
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

  SELECT * INTO rates FROM public.organization_package_rates(p_organization_id);
  IF COALESCE(rates.post_price_cents, 0) <= 0 OR (p_videos > 0 AND COALESCE(rates.video_price_cents, 0) <= 0) THEN
    RAISE EXCEPTION 'ADDON_PRICE_UNAVAILABLE' USING ERRCODE = 'P0001';
  END IF;
  total := p_posts * rates.post_price_cents + p_videos * COALESCE(rates.video_price_cents, 0);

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
     rates.post_price_cents, COALESCE(rates.video_price_cents, 0), total, total,
     rates.currency, pg_catalog.now(), pg_catalog.now() + interval '1 month', 'draft', true)
  RETURNING id INTO created_id;
  RETURN created_id;
END
$function$;
REVOKE ALL ON FUNCTION app.create_self_serve_package(uuid, integer, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.create_self_serve_package(uuid, integer, integer) TO app_runtime;

-- Admin: save or remove a country's prices and set a business's country.
-- Every change is recorded with the platform changes, before and after.
CREATE OR REPLACE FUNCTION public.admin_save_country_price(
  p_actor_id uuid, p_actor_email text, p_price jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  code text := p_price->>'country_code';
  before_row public.country_prices%ROWTYPE;
  after_row public.country_prices%ROWTYPE;
BEGIN
  SELECT * INTO before_row FROM public.country_prices WHERE country_code = code FOR UPDATE;
  BEGIN
    INSERT INTO public.country_prices
      (country_code, language, currency, post_price_cents, video_price_cents, credit_price_cents,
       discount_percent, active)
    VALUES
      (code, p_price->>'language', p_price->>'currency', (p_price->>'post_price_cents')::integer,
       (p_price->>'video_price_cents')::integer, (p_price->>'credit_price_cents')::integer,
       (p_price->>'discount_percent')::integer, COALESCE((p_price->>'active')::boolean, true))
    ON CONFLICT (country_code) DO UPDATE SET
      language = EXCLUDED.language, currency = EXCLUDED.currency,
      post_price_cents = EXCLUDED.post_price_cents, video_price_cents = EXCLUDED.video_price_cents,
      credit_price_cents = EXCLUDED.credit_price_cents, discount_percent = EXCLUDED.discount_percent,
      active = EXCLUDED.active,
      updated_at = pg_catalog.now()
    RETURNING * INTO after_row;
  EXCEPTION
    WHEN check_violation OR not_null_violation OR invalid_text_representation THEN
      RAISE EXCEPTION 'SETTINGS_INVALID' USING ERRCODE = 'P0001';
  END;
  PERFORM public.admin_record_platform_change(
    p_actor_id, p_actor_email, 'country_price', code,
    CASE WHEN before_row.country_code IS NULL THEN NULL ELSE pg_catalog.to_jsonb(before_row) END,
    pg_catalog.to_jsonb(after_row), p_price
  );
  RETURN pg_catalog.to_jsonb(after_row);
END
$function$;
REVOKE ALL ON FUNCTION public.admin_save_country_price(uuid, text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_save_country_price(uuid, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_delete_country_price(
  p_actor_id uuid, p_actor_email text, p_country_code text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  before_row public.country_prices%ROWTYPE;
BEGIN
  DELETE FROM public.country_prices WHERE country_code = p_country_code RETURNING * INTO before_row;
  IF before_row.country_code IS NULL THEN RETURN; END IF;
  PERFORM public.admin_record_platform_change(
    p_actor_id, p_actor_email, 'country_price', p_country_code,
    pg_catalog.to_jsonb(before_row), NULL, '{"deleted": true}'::jsonb
  );
END
$function$;
REVOKE ALL ON FUNCTION public.admin_delete_country_price(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_delete_country_price(uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.admin_set_organization_country(
  p_actor_id uuid, p_actor_email text, p_organization_id uuid, p_country_code text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
DECLARE
  before_code text;
BEGIN
  SELECT country_code INTO before_code FROM public.organizations WHERE id = p_organization_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'SETTINGS_INVALID' USING ERRCODE = 'P0001';
  END IF;
  BEGIN
    -- Saving the country is the superadmin's answer to a mismatch, so it clears it.
    UPDATE public.organizations
       SET country_code = p_country_code, billing_country_mismatch = NULL, updated_at = pg_catalog.now()
     WHERE id = p_organization_id;
  EXCEPTION
    WHEN check_violation THEN
      RAISE EXCEPTION 'SETTINGS_INVALID' USING ERRCODE = 'P0001';
  END;
  PERFORM public.admin_record_platform_change(
    p_actor_id, p_actor_email, 'organization_country', p_organization_id::text,
    pg_catalog.jsonb_build_object('country_code', before_code),
    pg_catalog.jsonb_build_object('country_code', p_country_code),
    pg_catalog.jsonb_build_object('country_code', p_country_code)
  );
END
$function$;
REVOKE ALL ON FUNCTION public.admin_set_organization_country(uuid, text, uuid, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_set_organization_country(uuid, text, uuid, text) TO service_role;

-- Once set, the country is the superadmin's to change: the app itself may
-- only fill it in while it is still empty.
CREATE OR REPLACE FUNCTION app.organization_country_is_locked()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $function$
BEGIN
  IF OLD.country_code IS NOT NULL AND NEW.country_code IS DISTINCT FROM OLD.country_code
     AND current_user = 'app_runtime' THEN
    RAISE EXCEPTION 'COUNTRY_LOCKED' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER IF EXISTS organizations_country_locked ON public.organizations;
CREATE TRIGGER organizations_country_locked
  BEFORE UPDATE OF country_code ON public.organizations
  FOR EACH ROW EXECUTE FUNCTION app.organization_country_is_locked();
-- A payment whose billing country differs from the country the business
-- registered in is marked for the superadmin to look at. Nothing is blocked:
-- a real business may pay with a card from abroad.
ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS billing_country_mismatch jsonb;

CREATE OR REPLACE FUNCTION app.note_billing_country(p_transaction_id text, p_billing_country text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  organization_id uuid;
  registered text;
BEGIN
  IF p_transaction_id IS NULL OR p_billing_country IS NULL OR p_billing_country !~ '^[A-Z]{2}$' THEN
    RETURN;
  END IF;
  SELECT payment.organization_id INTO organization_id
    FROM public.paddle_payment_orders AS payment
   WHERE payment.paddle_transaction_id = p_transaction_id;
  IF organization_id IS NULL THEN RETURN; END IF;
  SELECT country_code INTO registered FROM public.organizations WHERE id = organization_id;
  -- Only a country with prices of its own is worth a look.
  IF registered IS NULL OR registered = p_billing_country
     OR NOT EXISTS (SELECT 1 FROM public.country_prices WHERE country_code = registered AND active) THEN
    RETURN;
  END IF;
  UPDATE public.organizations
     SET billing_country_mismatch = pg_catalog.jsonb_build_object(
           'registered', registered, 'billing', p_billing_country,
           'transaction_id', p_transaction_id, 'noted_at', pg_catalog.now())
   WHERE id = organization_id;
END
$function$;
REVOKE ALL ON FUNCTION app.note_billing_country(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.note_billing_country(text, text) TO app_runtime;