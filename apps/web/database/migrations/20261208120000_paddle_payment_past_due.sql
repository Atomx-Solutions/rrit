-- When Paddle cannot take a monthly charge, the subscription turns
-- 'past_due' and Paddle retries for a while. The customer is told so in
-- billing and can update their card, instead of finding out when the package
-- ends. No credits are granted until a charge is paid, as before.

ALTER TABLE public.custom_packages
  ADD COLUMN IF NOT EXISTS payment_past_due boolean NOT NULL DEFAULT false;

-- What Paddle last said about the subscription's payments. Ended packages
-- keep the value they ended with.
CREATE OR REPLACE FUNCTION app.set_paddle_payment_past_due(p_subscription_id text, p_past_due boolean)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
  UPDATE public.custom_packages
     SET payment_past_due = p_past_due, updated_at = pg_catalog.now()
   WHERE paddle_subscription_id = p_subscription_id AND status IN ('active', 'draft')
     AND payment_past_due IS DISTINCT FROM p_past_due;
$function$;
REVOKE ALL ON FUNCTION app.set_paddle_payment_past_due(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_paddle_payment_past_due(text, boolean) TO app_runtime;
