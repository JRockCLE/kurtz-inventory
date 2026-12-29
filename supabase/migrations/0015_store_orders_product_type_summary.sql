-- ══════════════════════════════════════════════════════════════════════
--  store_orders.product_type_summary
--
--  The mobile Pick Lists screen renders a "dry / cooler / freezer /
--  mixed" badge per order. Previously computed by fetching every line
--  item and aggregating client-side — even with the schema speed-up in
--  migration 0014 that was still ~5000 rows for 500 orders and took
--  several seconds.
--
--  This migration moves the aggregation onto store_orders itself:
--    • product_type_summary column stores "dry" | "cooler" | "freezer"
--      | "mixed" | NULL (no items / no type).
--    • A trigger on store_order_items recomputes it on insert/update/
--      delete so it always reflects the current line items.
--    • Existing rows are backfilled.
--
--  After this, rendering badges needs zero extra queries — they come
--  along with the main store_orders fetch.
--
--  Idempotent: safe to re-run.
-- ══════════════════════════════════════════════════════════════════════

ALTER TABLE public.store_orders
  ADD COLUMN IF NOT EXISTS product_type_summary text;

-- Trigger function: for a given order_id, look at the current set of
-- distinct product_types on its line items and write the summary back
-- to store_orders.product_type_summary.
CREATE OR REPLACE FUNCTION public.recompute_order_type_summary(oid int)
RETURNS void
LANGUAGE plpgsql
AS $$
DECLARE
  distinct_count int;
  single_type text;
BEGIN
  SELECT COUNT(DISTINCT product_type), MIN(product_type)
    INTO distinct_count, single_type
  FROM public.store_order_items
  WHERE order_id = oid AND product_type IS NOT NULL;

  UPDATE public.store_orders
  SET product_type_summary = CASE
    WHEN distinct_count = 0 THEN NULL
    WHEN distinct_count = 1 THEN single_type
    ELSE 'mixed'
  END
  WHERE id = oid;
END;
$$;

-- Trigger glue: fire whenever store_order_items changes in a way that
-- could affect the parent's summary.
CREATE OR REPLACE FUNCTION public.trg_sync_order_type_summary()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM public.recompute_order_type_summary(OLD.order_id);
    RETURN OLD;
  END IF;

  PERFORM public.recompute_order_type_summary(NEW.order_id);
  -- If the order_id itself changed (unusual), re-sync the old parent too.
  IF TG_OP = 'UPDATE' AND OLD.order_id IS DISTINCT FROM NEW.order_id THEN
    PERFORM public.recompute_order_type_summary(OLD.order_id);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS store_order_items_sync_type_summary ON public.store_order_items;
CREATE TRIGGER store_order_items_sync_type_summary
AFTER INSERT OR UPDATE OF product_type, order_id OR DELETE
ON public.store_order_items
FOR EACH ROW
EXECUTE FUNCTION public.trg_sync_order_type_summary();

-- Backfill every existing order in one shot.
UPDATE public.store_orders so
SET product_type_summary = subq.summary
FROM (
  SELECT order_id,
    CASE
      WHEN COUNT(DISTINCT product_type) = 0 THEN NULL
      WHEN COUNT(DISTINCT product_type) = 1 THEN MIN(product_type)
      ELSE 'mixed'
    END AS summary
  FROM public.store_order_items
  WHERE product_type IS NOT NULL
  GROUP BY order_id
) subq
WHERE so.id = subq.order_id
  AND so.product_type_summary IS DISTINCT FROM subq.summary;
