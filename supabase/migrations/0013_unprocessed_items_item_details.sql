-- ══════════════════════════════════════════════════════════════════════
--  unprocessed_items.item_details
--
--  Mobile Receive now lets the dock worker optionally type product info
--  (name, mfg, size, etc.) at scan time for unknown items. Those typed
--  fields land in this JSONB blob and later pre-fill the desktop
--  UnprocessedItems form so the processor doesn't retype what the
--  receiver already knew.
--
--  Shape is loose on purpose — mobile may add fields over time without
--  requiring a new migration each time.
--
--  Idempotent: safe to re-run.
-- ══════════════════════════════════════════════════════════════════════

ALTER TABLE public.unprocessed_items
  ADD COLUMN IF NOT EXISTS item_details jsonb;
