-- Who buys: a private person or a business. A business gives its legal name,
-- address and tax number before paying, so the invoice names it as the buyer
-- and Paddle can apply the right VAT (for example the EU reverse charge).
-- One row per organization; it is filled in once and reused at every payment.
CREATE TABLE public.organization_billing_profiles (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  is_business boolean NOT NULL,
  legal_name text CHECK (legal_name IS NULL OR length(trim(legal_name)) BETWEEN 2 AND 200),
  address_line text CHECK (address_line IS NULL OR length(trim(address_line)) BETWEEN 2 AND 300),
  postal_code text CHECK (postal_code IS NULL OR length(trim(postal_code)) BETWEEN 2 AND 20),
  city text CHECK (city IS NULL OR length(trim(city)) BETWEEN 2 AND 120),
  country_code text CHECK (country_code IS NULL OR country_code ~ '^[A-Z]{2}$'),
  tax_id text CHECK (tax_id IS NULL OR length(trim(tax_id)) BETWEEN 3 AND 40),
  -- The matching Paddle records, so later payments update them instead of
  -- creating new ones.
  paddle_customer_id text,
  paddle_address_id text,
  paddle_business_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A business is complete or it is not saved.
  CHECK (NOT is_business OR (legal_name IS NOT NULL AND address_line IS NOT NULL AND postal_code IS NOT NULL
    AND city IS NOT NULL AND country_code IS NOT NULL AND tax_id IS NOT NULL))
);

ALTER TABLE public.organization_billing_profiles ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.organization_billing_profiles FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON public.organization_billing_profiles TO app_runtime;
CREATE POLICY organization_billing_profiles_runtime_org
  ON public.organization_billing_profiles
  FOR ALL TO app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());
