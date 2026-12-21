-- Filling the sign-up brief from the business's own website. It runs before
-- the business and its credits exist, so like "Improve with AI" it is free and
-- counted per person; a reading that fails is given back.
ALTER TABLE public.onboarding_ai_usage
  ADD COLUMN IF NOT EXISTS website_imports integer NOT NULL DEFAULT 0
    CHECK (website_imports >= 0);
