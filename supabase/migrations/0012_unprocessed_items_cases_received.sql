-- ══════════════════════════════════════════════════════════════════════
--  unprocessed_items.cases_received
--
--  Mobile Receive now captures a Qty (cases received) at the dock even
--  for unknown items. Storing it on the unprocessed row lets the later
--  processing step (desktop UnprocessedItems screen) prefill
--  cases_on_hand without the receiver having to remember.
--
--  Idempotent: safe to re-run.
-- ══════════════════════════════════════════════════════════════════════

ALTER TABLE public.unprocessed_items
  ADD COLUMN IF NOT EXISTS cases_received int;
