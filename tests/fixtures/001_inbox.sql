-- Run ONLY in AutoGID-Leads / production / neondb / public after project verification.
-- Separate from prisma/migrations: NEVER apply with the main DATABASE_URL.
BEGIN;
CREATE TABLE public.lead_inbox_counter (
  landing_id text PRIMARY KEY,
  last_number bigint NOT NULL CHECK (last_number > 0)
);
CREATE TABLE public.lead_inbox (
  id uuid PRIMARY KEY,
  landing_number bigint NOT NULL CHECK (landing_number > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  landing_id text NOT NULL,
  landing_url text NOT NULL,
  product_id text NOT NULL,
  customer_name text NOT NULL,
  customer_phone text NOT NULL,
  quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 1000),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','PROCESSING','DELIVERED','ERROR')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  last_attempt_at timestamptz,
  delivered_at timestamptz,
  crm_order_id text,
  error_code text,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  UNIQUE (landing_id, landing_number),
  CHECK (status <> 'DELIVERED' OR (delivered_at IS NOT NULL AND crm_order_id IS NOT NULL))
);
CREATE INDEX lead_inbox_ready ON public.lead_inbox (next_attempt_at, created_at) WHERE status IN ('PENDING','ERROR');
CREATE INDEX lead_inbox_stale ON public.lead_inbox (lease_until) WHERE status = 'PROCESSING';
-- No grants to public, anon or browser roles. Connections use private server credentials.
REVOKE ALL ON public.lead_inbox, public.lead_inbox_counter FROM PUBLIC;
COMMIT;
