-- AOKING Direct V1.0 · 016_release_risk_guard.sql
-- Scope: RC finance/inventory invariant fix (architect/backend-finance F1).
-- Additive; 001–015 are never edited. Idempotent (CREATE OR REPLACE + DROP/CREATE
-- TRIGGER + ON CONFLICT metadata upsert).
--
-- While an order is risk-frozen (orders.risk_state = 'FROZEN' or an ACTIVE
-- order_risk_freezes row exists), its reservation must not be released:
-- reservation release is mutually exclusive with active finance/risk freezes
-- (V1_ARCHITECTURE §8.4, R06-Q10) and the release path must be blocked both in
-- the API (409 order_risk_frozen) and inside the atomic release function.
-- The ledger trigger fires inside aoking_release_inventory (action='release');
-- the reservation trigger also rejects a direct status -> RELEASED update.

CREATE OR REPLACE FUNCTION public.aoking_guard_release_risk_frozen()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_order_id uuid;
BEGIN
  IF TG_TABLE_NAME = 'order_reservation_ledger' THEN
    IF NEW.action IS DISTINCT FROM 'release' THEN
      RETURN NEW;
    END IF;
    v_order_id := NEW.order_id;
  ELSIF TG_TABLE_NAME = 'order_reservations' THEN
    IF NEW.status IS DISTINCT FROM 'RELEASED' OR OLD.status = 'RELEASED' THEN
      RETURN NEW;
    END IF;
    v_order_id := NEW.order_id;
  ELSE
    RAISE EXCEPTION 'unexpected table for release risk guard' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM public.orders o WHERE o.id = v_order_id AND o.risk_state = 'FROZEN')
     OR EXISTS (SELECT 1 FROM public.order_risk_freezes f WHERE f.order_id = v_order_id AND f.status = 'ACTIVE') THEN
    RAISE EXCEPTION 'order_risk_frozen' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.aoking_guard_release_risk_frozen() FROM PUBLIC;

DROP TRIGGER IF EXISTS aoking_reservation_ledger_release_risk_guard ON public.order_reservation_ledger;
CREATE TRIGGER aoking_reservation_ledger_release_risk_guard
  BEFORE INSERT ON public.order_reservation_ledger
  FOR EACH ROW EXECUTE FUNCTION public.aoking_guard_release_risk_frozen();

DROP TRIGGER IF EXISTS aoking_reservations_release_risk_guard ON public.order_reservations;
CREATE TRIGGER aoking_reservations_release_risk_guard
  BEFORE UPDATE ON public.order_reservations
  FOR EACH ROW EXECUTE FUNCTION public.aoking_guard_release_risk_frozen();

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
