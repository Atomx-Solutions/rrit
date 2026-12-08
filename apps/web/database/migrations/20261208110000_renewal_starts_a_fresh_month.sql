-- A monthly renewal starts a fresh month instead of adding to the old one.
--
-- Until now a renewal was joined to the running package: its posts and videos
-- were added (14 became 28, then 42), the period kept its first start, and
-- credits left over from earlier months stayed on the balance. The allowance
-- the customer pays for is per month, so each paid month now ends the month
-- before it and opens a package of its own:
--
--   1. the package running on the subscription ends ('expired'); the
--      existing trigger takes back its unused credits, keeping any credits
--      reserved by work still running;
--   2. the renewal's own package, for Paddle's new billing period, becomes
--      active; the existing trigger grants its credits.
--
-- Posts, videos and credits bought on top of a month joined that month's
-- package and end with it.
--
-- A repeated or late delivery of a charge already paid changes nothing: the
-- order is found paid before anything ends.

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
  renewal_order_id uuid;
  renewal_order public.paddle_payment_orders%ROWTYPE;
BEGIN
  renewal_order_id := app.prepare_paddle_renewal(
    p_subscription_id, p_transaction_id, p_period_starts_at, p_period_ends_at);
  SELECT * INTO renewal_order FROM public.paddle_payment_orders WHERE id = renewal_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paddle renewal order not found for transaction %', p_transaction_id;
  END IF;
  IF renewal_order.status = 'paid' THEN
    RETURN renewal_order.id;
  END IF;

  -- The month that was paid before ends now, with its unused credits.
  UPDATE public.custom_packages
     SET status = 'expired', updated_at = pg_catalog.now()
   WHERE organization_id = renewal_order.organization_id
     AND paddle_subscription_id = p_subscription_id
     AND status = 'active'
     AND id <> renewal_order.package_id;

  -- With nothing running on the subscription, the payment opens the
  -- renewal's own package instead of joining it to an old one.
  PERFORM app.process_paddle_payment(renewal_order.id, p_transaction_id, p_event_id);
  RETURN renewal_order.id;
END
$function$;
REVOKE ALL ON FUNCTION app.process_paddle_renewal(text, text, text, timestamptz, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.process_paddle_renewal(text, text, text, timestamptz, timestamptz) TO app_runtime;
