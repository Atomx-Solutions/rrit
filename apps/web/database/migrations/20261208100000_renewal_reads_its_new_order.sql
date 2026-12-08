-- A monthly renewal failed on its first delivery with "Paddle payment order
-- not found: <NULL>". app.process_paddle_renewal looked its order up with
--   SELECT ... WHERE id = app.prepare_paddle_renewal(...)
-- and that SELECT runs on a snapshot taken before prepare_paddle_renewal
-- inserts the order, so a renewal it had just created was never found; only
-- a repeated delivery, whose order already existed, would have passed.
--
-- The order is now prepared first and read in a statement of its own.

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
  renewal_ends_at timestamptz;
BEGIN
  renewal_order_id := app.prepare_paddle_renewal(
    p_subscription_id, p_transaction_id, p_period_starts_at, p_period_ends_at);
  SELECT * INTO renewal_order FROM public.paddle_payment_orders WHERE id = renewal_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Paddle renewal order not found for transaction %', p_transaction_id;
  END IF;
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
