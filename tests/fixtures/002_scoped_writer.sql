-- Prepared only. Apply exclusively to AutoGID-Leads after review, not the main CRM.
BEGIN;
CREATE TABLE public.lead_inbox_writer (
  role_name name PRIMARY KEY,
  landing_id text NOT NULL UNIQUE,
  landing_url text NOT NULL,
  product_id text NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
REVOKE ALL ON public.lead_inbox_writer FROM PUBLIC;

CREATE FUNCTION public.submit_landing_lead(
  p_id uuid, p_landing_id text, p_landing_url text, p_product_id text,
  p_name text, p_phone text, p_quantity integer
) RETURNS TABLE(lead_id uuid, landing_number bigint)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $function$
DECLARE
  writer public.lead_inbox_writer%ROWTYPE;
  existing public.lead_inbox%ROWTYPE;
  allocated bigint;
BEGIN
  SELECT * INTO writer FROM public.lead_inbox_writer w WHERE w.role_name = session_user AND w.enabled;
  IF NOT FOUND OR p_landing_id IS DISTINCT FROM writer.landing_id
    OR p_landing_url IS DISTINCT FROM writer.landing_url OR p_product_id IS DISTINCT FROM writer.product_id
  THEN RAISE EXCEPTION USING ERRCODE='42501', MESSAGE='LANDING_SCOPE_DENIED'; END IF;
  IF p_id IS NULL OR p_name IS NULL OR length(btrim(p_name)) NOT BETWEEN 2 AND 200
    OR p_phone IS NULL OR length(p_phone) > 32 OR p_phone !~ '^\+?[0-9]{10,15}$'
    OR p_quantity IS NULL OR p_quantity NOT BETWEEN 1 AND 1000
  THEN RAISE EXCEPTION USING ERRCODE='22023', MESSAGE='INVALID_LEAD'; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended(p_id::text, 0));
  SELECT * INTO existing FROM public.lead_inbox l WHERE l.id = p_id;
  IF FOUND THEN
    IF existing.landing_id IS DISTINCT FROM writer.landing_id OR existing.landing_url IS DISTINCT FROM writer.landing_url
      OR existing.product_id IS DISTINCT FROM writer.product_id OR existing.customer_name IS DISTINCT FROM btrim(p_name)
      OR existing.customer_phone IS DISTINCT FROM p_phone OR existing.quantity IS DISTINCT FROM p_quantity
    THEN RAISE EXCEPTION USING ERRCODE='23505', MESSAGE='LEAD_ID_CONFLICT'; END IF;
    RETURN QUERY SELECT existing.id, existing.landing_number;
    RETURN;
  END IF;
  INSERT INTO public.lead_inbox_counter AS counter (landing_id,last_number)
    VALUES (writer.landing_id,1) ON CONFLICT (landing_id)
    DO UPDATE SET last_number = counter.last_number+1 RETURNING last_number INTO allocated;
  INSERT INTO public.lead_inbox(id,landing_number,landing_id,landing_url,product_id,customer_name,customer_phone,quantity)
    VALUES(p_id,allocated,writer.landing_id,writer.landing_url,writer.product_id,btrim(p_name),p_phone,p_quantity);
  RETURN QUERY SELECT p_id, allocated;
END;
$function$;
-- SECURITY DEFINER functions otherwise get EXECUTE for PUBLIC by default.
REVOKE ALL ON FUNCTION public.submit_landing_lead(uuid,text,text,text,text,text,integer) FROM PUBLIC;
COMMIT;
