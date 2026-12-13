-- Boufet jurisdiction-pay and runtime-safety migration.
-- REVIEW BEFORE USE. This file is never executed automatically by server startup.
-- Run only against a database whose identity and backup have been independently verified.
-- No approved pay rule is seeded: qualified professional review is a separate approval action.

BEGIN;

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE IF NOT EXISTS boufet_runtime_identity (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton = TRUE),
  environment TEXT NOT NULL CHECK (environment IN ('production', 'staging', 'development', 'test')),
  database_id UUID NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- Deliberately no INSERT. Provision one unique database_id per isolated database manually.

CREATE TABLE IF NOT EXISTS pay_rule_versions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  country CHAR(2) NOT NULL,
  region VARCHAR(3) NOT NULL,
  version INTEGER NOT NULL CHECK (version > 0),
  effective_from TIMESTAMPTZ NOT NULL,
  effective_to TIMESTAMPTZ,
  currency VARCHAR(3) NOT NULL CHECK (currency IN ('CAD', 'USD')),
  distance_unit VARCHAR(4) NOT NULL CHECK (distance_unit IN ('km', 'mile')),
  hourly_minimum NUMERIC(10,2) NOT NULL CHECK (hourly_minimum > 0),
  distance_allowance NUMERIC(10,2) CHECK (distance_allowance IS NULL OR distance_allowance >= 0),
  minimum_wage_assessment TEXT NOT NULL CHECK (minimum_wage_assessment IN ('pay_period', 'work_assignment')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved')),
  review_status TEXT NOT NULL DEFAULT 'pending' CHECK (review_status IN ('pending', 'approved')),
  reviewer_name TEXT,
  reviewer_role TEXT,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID,
  review_reference TEXT,
  source_urls TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (country, region, effective_from, version),
  CHECK (effective_to IS NULL OR effective_to > effective_from),
  CHECK ((currency = 'CAD' AND distance_unit = 'km') OR (currency = 'USD' AND distance_unit = 'mile'))
);

CREATE INDEX IF NOT EXISTS pay_rule_versions_effective_idx
  ON pay_rule_versions (country, region, effective_from DESC);

CREATE OR REPLACE FUNCTION protect_approved_pay_rule() RETURNS TRIGGER AS $$
BEGIN
  IF (TG_OP = 'DELETE' AND OLD.status = 'approved') OR
     (TG_OP IN ('UPDATE', 'DELETE') AND OLD.status = 'approved') THEN
    RAISE EXCEPTION 'Approved pay-rule versions are immutable';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  IF NEW.status = 'approved' AND (
    NEW.review_status <> 'approved' OR
    NULLIF(BTRIM(NEW.reviewer_name), '') IS NULL OR
    NULLIF(BTRIM(NEW.reviewer_role), '') IS NULL OR
    NEW.reviewed_at IS NULL OR
    NEW.reviewed_by IS NULL OR
    NULLIF(BTRIM(NEW.review_reference), '') IS NULL OR
    COALESCE(array_length(NEW.source_urls, 1), 0) = 0
  ) THEN
    RAISE EXCEPTION 'Professional review metadata and sources are required for approval';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS pay_rule_versions_immutable ON pay_rule_versions;
CREATE TRIGGER pay_rule_versions_immutable
  BEFORE UPDATE OR DELETE ON pay_rule_versions
  FOR EACH ROW EXECUTE FUNCTION protect_approved_pay_rule();

CREATE TABLE IF NOT EXISTS pay_rule_approval_audit (
  id BIGSERIAL PRIMARY KEY,
  pay_rule_version_id UUID NOT NULL REFERENCES pay_rule_versions(id),
  approved_by UUID NOT NULL,
  reviewer_name TEXT NOT NULL,
  reviewer_role TEXT NOT NULL,
  review_reference TEXT NOT NULL,
  source_urls TEXT[] NOT NULL,
  approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS country CHAR(2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS country CHAR(2);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS currency VARCHAR(3);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS distance_unit VARCHAR(4);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_rule_version_id UUID REFERENCES pay_rule_versions(id);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_accepted_at TIMESTAMPTZ;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS engaged_distance NUMERIC(12,4);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS transport_mode TEXT;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_peak_bonus NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_incentive_bonus NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_legal_top_up NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS driver_policy_top_up NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS pay_calculation JSONB;

CREATE TABLE IF NOT EXISTS driver_pay_assignments (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id UUID NOT NULL UNIQUE REFERENCES orders(id),
  driver_id UUID NOT NULL REFERENCES users(id),
  pay_rule_version_id UUID NOT NULL REFERENCES pay_rule_versions(id),
  country CHAR(2) NOT NULL,
  region VARCHAR(3) NOT NULL,
  currency VARCHAR(3) NOT NULL CHECK (currency IN ('CAD', 'USD')),
  distance_unit VARCHAR(4) NOT NULL CHECK (distance_unit IN ('km', 'mile')),
  accepted_at TIMESTAMPTZ NOT NULL,
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  engaged_distance NUMERIC(12,4),
  transport_mode TEXT,
  base_pay NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (base_pay >= 0),
  peak_bonus NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (peak_bonus >= 0),
  incentive_bonus NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (incentive_bonus >= 0),
  tip NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tip >= 0),
  calculation JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK ((completed_at IS NULL) <> (cancelled_at IS NULL)),
  CHECK ((currency = 'CAD' AND distance_unit = 'km') OR (currency = 'USD' AND distance_unit = 'mile'))
);

CREATE INDEX IF NOT EXISTS driver_pay_assignments_driver_period_idx
  ON driver_pay_assignments (driver_id, accepted_at);

CREATE TABLE IF NOT EXISTS driver_pay_statements (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  driver_id UUID NOT NULL REFERENCES users(id),
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  time_zone TEXT NOT NULL,
  currency VARCHAR(3) NOT NULL CHECK (currency IN ('CAD', 'USD')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'closed', 'paid', 'locked')),
  calculation JSONB NOT NULL,
  engaged_seconds BIGINT NOT NULL DEFAULT 0 CHECK (engaged_seconds >= 0),
  offer_earnings NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (offer_earnings >= 0),
  legal_top_up NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (legal_top_up >= 0),
  policy_top_up NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (policy_top_up >= 0),
  distance_allowance NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (distance_allowance >= 0),
  tips NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (tips >= 0),
  total_pay NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (total_pay >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  UNIQUE (driver_id, period_start, period_end),
  CHECK (period_end > period_start)
);

CREATE OR REPLACE FUNCTION protect_closed_pay_statement() RETURNS TRIGGER AS $$
BEGIN
  IF OLD.status IN ('closed', 'paid', 'locked') THEN
    RAISE EXCEPTION 'Closed or paid driver-pay statements are immutable';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS driver_pay_statements_closed_immutable ON driver_pay_statements;
CREATE TRIGGER driver_pay_statements_closed_immutable
  BEFORE UPDATE OR DELETE ON driver_pay_statements
  FOR EACH ROW EXECUTE FUNCTION protect_closed_pay_statement();

-- Draft legal references for professional review only. Approval does not happen here.
INSERT INTO pay_rule_versions (
  country, region, version, effective_from, effective_to, currency, distance_unit,
  hourly_minimum, distance_allowance, minimum_wage_assessment, source_urls
)
VALUES
  ('CA', 'BC', 1, '2024-09-03T00:00:00-07:00', '2025-06-01T00:00:00-07:00', 'CAD', 'km', 20.88, 0.35, 'pay_period',
   ARRAY['https://www2.gov.bc.ca/gov/content/employment-business/employment-standards-advice/employment-standards/wages/minimum-wage']),
  ('CA', 'BC', 1, '2025-06-01T00:00:00-07:00', '2026-06-01T00:00:00-07:00', 'CAD', 'km', 21.43, 0.35, 'pay_period',
   ARRAY['https://www2.gov.bc.ca/gov/content/employment-business/employment-standards-advice/employment-standards/wages/minimum-wage']),
  ('CA', 'BC', 1, '2026-06-01T00:00:00-07:00', NULL, 'CAD', 'km', 21.89, 0.35, 'pay_period',
   ARRAY['https://www2.gov.bc.ca/gov/content/employment-business/employment-standards-advice/employment-standards/wages/minimum-wage']),
  ('CA', 'ON', 1, '2025-07-01T00:00:00-04:00', '2025-10-01T00:00:00-04:00', 'CAD', 'km', 17.20, NULL, 'work_assignment',
   ARRAY['https://www.ontario.ca/page/rights-and-protections-digital-platform-workers', 'https://www.ontario.ca/document/your-guide-employment-standards-act-0/minimum-wage']),
  ('CA', 'ON', 1, '2025-10-01T00:00:00-04:00', '2026-10-01T00:00:00-04:00', 'CAD', 'km', 17.60, NULL, 'work_assignment',
   ARRAY['https://www.ontario.ca/page/rights-and-protections-digital-platform-workers', 'https://www.ontario.ca/document/your-guide-employment-standards-act-0/minimum-wage']),
  ('CA', 'ON', 1, '2026-10-01T00:00:00-04:00', NULL, 'CAD', 'km', 17.95, NULL, 'work_assignment',
   ARRAY['https://www.ontario.ca/page/rights-and-protections-digital-platform-workers', 'https://www.ontario.ca/document/your-guide-employment-standards-act-0/minimum-wage'])
ON CONFLICT (country, region, effective_from, version) DO NOTHING;

COMMIT;
