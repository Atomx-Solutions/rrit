-- Where a business came from (the ad's utm_* values on its first visit) and
-- the admin funnel that follows it from signup to the second payment, read
-- from what the platform already records.
CREATE TABLE organization_acquisition (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
  source text CHECK (length(source) <= 100),
  medium text CHECK (length(medium) <= 100),
  campaign text CHECK (length(campaign) <= 150),
  landing_path text CHECK (length(landing_path) <= 300),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE organization_acquisition ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON organization_acquisition FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_runtime') THEN
    GRANT SELECT, INSERT ON TABLE public.organization_acquisition TO app_runtime;
  END IF;
END
$$;

CREATE POLICY organization_acquisition_runtime_org
  ON public.organization_acquisition
  FOR ALL TO app_runtime
  USING (organization_id = app.current_organization_id())
  WITH CHECK (organization_id = app.current_organization_id());

-- Businesses created in the period, and how many of them reached each step.
-- A checkout counts once Paddle was opened (an order exists); a payment once
-- Paddle confirmed it; the second payment is a business's second paid order.
CREATE OR REPLACE FUNCTION public.admin_funnel(p_from timestamptz, p_to timestamptz)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog
AS $function$
  WITH cohort AS (
    SELECT o.id,
           COALESCE(NULLIF(a.source, ''), 'direct') AS source,
           COALESCE(NULLIF(a.campaign, ''), '') AS campaign
      FROM public.organizations o
      LEFT JOIN public.organization_acquisition a ON a.organization_id = o.id
     WHERE o.created_at >= p_from AND o.created_at < p_to
  ),
  steps AS (
    SELECT c.source,
           c.campaign,
           EXISTS (SELECT 1 FROM public.paddle_payment_orders p WHERE p.organization_id = c.id) AS checkout,
           paid.n >= 1 AS first_payment,
           (EXISTS (SELECT 1 FROM public.audit_events e
                     WHERE e.organization_id = c.id AND e.action = 'post.downloaded')
            OR EXISTS (SELECT 1 FROM public.publication_attempts t
                        WHERE t.business_id = c.id AND t.event_type = 'published')) AS exported,
           paid.n >= 2 AS second_payment
      FROM cohort c
      CROSS JOIN LATERAL (
        SELECT count(*) AS n FROM public.paddle_payment_orders p
         WHERE p.organization_id = c.id AND p.status = 'paid'
      ) paid
  )
  SELECT jsonb_build_object(
    'total', (SELECT jsonb_build_object(
        'signups', count(*),
        'checkout', count(*) FILTER (WHERE checkout),
        'first_payment', count(*) FILTER (WHERE first_payment),
        'exported', count(*) FILTER (WHERE exported),
        'second_payment', count(*) FILTER (WHERE second_payment)) FROM steps),
    'sources', COALESCE((SELECT jsonb_agg(row ORDER BY (row->>'signups')::int DESC) FROM (
        SELECT jsonb_build_object(
          'source', source,
          'campaign', campaign,
          'signups', count(*),
          'checkout', count(*) FILTER (WHERE checkout),
          'first_payment', count(*) FILTER (WHERE first_payment),
          'exported', count(*) FILTER (WHERE exported),
          'second_payment', count(*) FILTER (WHERE second_payment)) AS row
          FROM steps GROUP BY source, campaign) grouped), '[]'::jsonb)
  );
$function$;

REVOKE ALL ON FUNCTION public.admin_funnel(timestamptz, timestamptz) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    GRANT EXECUTE ON FUNCTION public.admin_funnel(timestamptz, timestamptz) TO service_role;
  END IF;
END
$$;
