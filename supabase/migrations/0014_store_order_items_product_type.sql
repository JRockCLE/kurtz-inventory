-- ══════════════════════════════════════════════════════════════════════
--  store_order_items.product_type
--
--  Snapshot the item's product_type on each line item at insert time,
--  same denormalization pattern we already use for item_name / item_size
--  / mfg_name. This replaces a slow N+1 lookup pattern: the "Dept"
--  badges on the mobile Pick Lists list used to need
--    store_order_items × local_items join
--  across every order on the screen, taking multiple seconds for a few
--  hundred orders. With this column, resolving dept badges is a single
--  tiny query:
--    SELECT order_id, product_type FROM store_order_items WHERE order_id IN (...)
--
--  Also backfills existing rows from local_items.product_type so the
--  speed-up applies retroactively.
--
--  Idempotent: safe to re-run.
-- ══════════════════════════════════════════════════════════════════════

ALTER TABLE public.store_order_items
  ADD COLUMN IF NOT EXISTS product_type text;

-- Backfill from local_items where possible (nullable item_id is fine —
-- custom lines stay NULL and are just ignored by the badge logic).
UPDATE public.store_order_items soi
SET product_type = li.product_type
FROM public.local_items li
WHERE soi.item_id = li.id
  AND soi.product_type IS NULL
  AND li.product_type IS NOT NULL;

CREATE INDEX IF NOT EXISTS store_order_items_order_type_idx
  ON public.store_order_items (order_id, product_type);
