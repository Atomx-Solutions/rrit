-- Rollback for 20261208120000_paddle_payment_past_due.sql.
--
-- NOT a migration: run it by hand, in one transaction, only AFTER the
-- application code that reads payment_past_due has been reverted.

BEGIN;

DROP FUNCTION IF EXISTS app.set_paddle_payment_past_due(text, boolean);
ALTER TABLE public.custom_packages DROP COLUMN IF EXISTS payment_past_due;

COMMIT;
