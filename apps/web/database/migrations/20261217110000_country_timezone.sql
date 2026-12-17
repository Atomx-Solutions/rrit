-- A country's time zone: a business registering in it starts there, whatever
-- zone its browser reports (Windows in Kosovo reports Belgrade, while
-- Admin wants Tirana).
ALTER TABLE public.country_prices
  ADD COLUMN IF NOT EXISTS timezone text CHECK (timezone IS NULL OR length(timezone) BETWEEN 3 AND 64);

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
      (country_code, language, currency, timezone, post_price_cents, video_price_cents, credit_price_cents,
       discount_percent, active)
    VALUES
      (code, p_price->>'language', p_price->>'currency', NULLIF(p_price->>'timezone', ''),
       (p_price->>'post_price_cents')::integer,
       (p_price->>'video_price_cents')::integer, (p_price->>'credit_price_cents')::integer,
       (p_price->>'discount_percent')::integer, COALESCE((p_price->>'active')::boolean, true))
    ON CONFLICT (country_code) DO UPDATE SET
      language = EXCLUDED.language, currency = EXCLUDED.currency, timezone = EXCLUDED.timezone,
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

-- The time zone and currency a business in this country starts with, when
-- Admin set the country. Read by onboarding, so it takes the code only.
CREATE OR REPLACE FUNCTION public.country_defaults(p_country_code text)
RETURNS TABLE (timezone text, currency text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  SELECT timezone, currency FROM public.country_prices WHERE country_code = p_country_code AND active
$function$;
REVOKE ALL ON FUNCTION public.country_defaults(text) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT EXECUTE ON FUNCTION public.country_defaults(text) TO app_runtime;
  END IF;
END
$$;