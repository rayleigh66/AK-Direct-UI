-- AOKING Direct V1.0 · 015_security_hardening.sql
-- Scope: RC security hardening (task-31). Additive only; migrations 001–014 are
-- never edited. Idempotent on re-run (CREATE OR REPLACE FUNCTION + DROP/CREATE
-- TRIGGER + ON CONFLICT metadata upsert).
--
-- Purpose: the runtime API role keeps column-level UPDATE on the approval /
-- step-up binding columns of `refund_requests`, `finance_reversals` and
-- `order_delete_requests` (the legitimate finance/admin flows write those
-- columns in the same transaction that consumed the one-time challenge). This
-- migration adds a DB-level guard so the columns can only be populated from a
-- genuinely CONSUMED step-up challenge whose canonical action and actor match:
--
--   * NULL -> non-NULL is allowed only when the referenced `step_up_challenges`
--     row has status = 'CONSUMED', consumed_at IS NOT NULL, purpose =
--     consumed_action = the expected canonical action (REFUND_APPROVE /
--     REVERSAL_APPROVE / ORDER_DELETE), and internal_user_id = the decided-by
--     actor (for order delete, executed_by must match too when present).
--   * Once non-NULL the binding is immutable: it cannot be reset to NULL,
--     swapped to another challenge, or have its approver/executor identity
--     rewritten. `NEW IS NOT DISTINCT FROM OLD` passes so state/execution
--     updates in the existing flows keep working (refund/reversal execution
--     may set executed_by/executed_at; reject flows leave the binding NULL).
--   * order_delete_requests direct execution (admin) INSERTs a row that is
--     already bound; the INSERT branch validates that consumed ORDER_DELETE
--     challenge and that decided_by = executed_by = challenge actor.
--   * audit_logs and step_up_challenges themselves are untouched here; runtime
--     still only has INSERT/SELECT on audit_logs and the existing column-
--     limited grants.
--
-- Residual (documented in docs/v1/SECURITY_REVIEW.md): the binding column
-- UPDATE grant is retained by design (application SQL is unchanged); the
-- trigger blocks reset/forge/invalid binding, and application-level state and
-- step-up checks remain authoritative. A compromised runtime role could still
-- fabricate a CONSUMED challenge row or alter status columns directly; the
-- trigger is defense-in-depth for approval/step-up evidence integrity, not a
-- substitute for runtime least privilege or SQL-injection prevention.

CREATE OR REPLACE FUNCTION public.aoking_guard_step_up_binding()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_binding_col text;
  v_action text;
  v_new_binding uuid;
  v_old_binding uuid;
  v_decided uuid;
  v_executed uuid;
  v_old_decided uuid;
  v_old_executed uuid;
  v_challenge record;
BEGIN
  IF TG_TABLE_NAME = 'refund_requests' THEN
    v_binding_col := 'approval_step_up_challenge_id';
    v_action := 'REFUND_APPROVE';
  ELSIF TG_TABLE_NAME = 'finance_reversals' THEN
    v_binding_col := 'approval_step_up_challenge_id';
    v_action := 'REVERSAL_APPROVE';
  ELSIF TG_TABLE_NAME = 'order_delete_requests' THEN
    v_binding_col := 'step_up_challenge_id';
    v_action := 'ORDER_DELETE';
  ELSE
    RAISE EXCEPTION 'unexpected table for step-up binding guard' USING ERRCODE = '55000';
  END IF;

  v_new_binding := NULLIF(to_jsonb(NEW) ->> v_binding_col, '')::uuid;
  v_decided := NULLIF(to_jsonb(NEW) ->> 'decided_by_user_id', '')::uuid;
  v_executed := NULLIF(to_jsonb(NEW) ->> 'executed_by_user_id', '')::uuid;

  IF TG_OP = 'UPDATE' THEN
    v_old_binding := NULLIF(to_jsonb(OLD) ->> v_binding_col, '')::uuid;
    v_old_decided := NULLIF(to_jsonb(OLD) ->> 'decided_by_user_id', '')::uuid;
    v_old_executed := NULLIF(to_jsonb(OLD) ->> 'executed_by_user_id', '')::uuid;

    IF v_old_binding IS NOT NULL THEN
      -- Already bound: immutable challenge and immutable approver identity.
      IF v_new_binding IS DISTINCT FROM v_old_binding THEN
        RAISE EXCEPTION 'step_up_binding_immutable' USING ERRCODE = '23514';
      END IF;
      IF v_decided IS DISTINCT FROM v_old_decided THEN
        RAISE EXCEPTION 'step_up_binding_actor_immutable' USING ERRCODE = '23514';
      END IF;
      IF TG_TABLE_NAME = 'order_delete_requests'
         AND v_executed IS DISTINCT FROM v_old_executed THEN
        RAISE EXCEPTION 'step_up_binding_actor_immutable' USING ERRCODE = '23514';
      END IF;
      -- Execution updates (refund/reversal execute) may set executed_by from
      -- NULL to the executing actor; the challenge/approver binding stays put.
      RETURN NEW;
    END IF;

    -- Not previously bound: NULL stays NULL (e.g. reject path), otherwise the
    -- NULL -> non-NULL transition is validated below.
    IF v_new_binding IS NULL THEN
      RETURN NEW;
    END IF;
  ELSE
    -- INSERT: normal requests start unbound; direct admin execution inserts an
    -- already-bound row which must be validated below.
    IF v_new_binding IS NULL THEN
      RETURN NEW;
    END IF;
  END IF;

  -- Validate a newly bound challenge.
  IF v_decided IS NULL THEN
    RAISE EXCEPTION 'step_up_binding_actor_required' USING ERRCODE = '23514';
  END IF;

  SELECT c.id, c.status, c.purpose, c.consumed_action, c.consumed_at, c.internal_user_id
    INTO v_challenge
    FROM public.step_up_challenges c
   WHERE c.id = v_new_binding;

  IF NOT FOUND
     OR v_challenge.status <> 'CONSUMED'
     OR v_challenge.consumed_at IS NULL
     OR v_challenge.purpose IS DISTINCT FROM v_action
     OR v_challenge.consumed_action IS DISTINCT FROM v_action
     OR v_challenge.internal_user_id IS DISTINCT FROM v_decided THEN
    RAISE EXCEPTION 'step_up_binding_invalid' USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'order_delete_requests'
     AND v_executed IS NOT NULL
     AND v_executed IS DISTINCT FROM v_challenge.internal_user_id THEN
    RAISE EXCEPTION 'step_up_binding_actor_mismatch' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.aoking_guard_step_up_binding() FROM PUBLIC;

DROP TRIGGER IF EXISTS aoking_refund_requests_step_up_binding ON public.refund_requests;
CREATE TRIGGER aoking_refund_requests_step_up_binding
  BEFORE INSERT OR UPDATE ON public.refund_requests
  FOR EACH ROW EXECUTE FUNCTION public.aoking_guard_step_up_binding();

DROP TRIGGER IF EXISTS aoking_finance_reversals_step_up_binding ON public.finance_reversals;
CREATE TRIGGER aoking_finance_reversals_step_up_binding
  BEFORE INSERT OR UPDATE ON public.finance_reversals
  FOR EACH ROW EXECUTE FUNCTION public.aoking_guard_step_up_binding();

DROP TRIGGER IF EXISTS aoking_order_delete_requests_step_up_binding ON public.order_delete_requests;
CREATE TRIGGER aoking_order_delete_requests_step_up_binding
  BEFORE INSERT OR UPDATE ON public.order_delete_requests
  FOR EACH ROW EXECUTE FUNCTION public.aoking_guard_step_up_binding();

INSERT INTO system_metadata (key, value)
VALUES ('schema_version', 'v1.0')
ON CONFLICT (key)
DO UPDATE SET value = EXCLUDED.value, updated_at = now();
