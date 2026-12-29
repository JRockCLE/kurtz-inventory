import { useState, useEffect } from "react";
import { qry, removeItemLocation } from "../../lib/hooks";

// ─── LocationConflictModal ────────────────────────────────────────────
// When someone tries to assign a warehouse location that other items are
// already using, this modal pops up with:
//   • per-item toggle: Remove this item from here, or Keep it co-located
//   • bulk "Remove all" / "Keep all" quick actions
//   • Cancel abandons the whole add
//
// On confirm the chosen items have their local_item_locations row for
// that location removed (and their cached warehouse_location is nulled
// when it was their primary — the next primary, if any, takes over).
// Returns via onConfirm with { removed: [itemIds] } so the caller can
// log / continue with the add.

export default function LocationConflictModal({
  open, location, excludeItemId,
  onCancel, onConfirm,
}) {
  const [loading, setLoading] = useState(true);
  const [conflicts, setConflicts] = useState([]);  // [{ id, name, mfg_name, other_locations: [] }]
  const [removeSet, setRemoveSet] = useState(new Set());
  const [working, setWorking] = useState(false);

  useEffect(() => {
    if (!open || !location) return;
    let cancelled = false;
    (async () => {
      setLoading(true);
      setRemoveSet(new Set());
      try {
        // Find every active item currently at this location.
        const rows = await qry("local_item_locations", {
          select: "local_item_id,is_primary",
          filters: `location=eq.${encodeURIComponent(location)}`,
        });
        const ids = [...new Set((rows || []).map(r => r.local_item_id))]
          .filter(id => id !== excludeItemId);
        if (!ids.length) { if (!cancelled) { setConflicts([]); setLoading(false); } return; }

        const [items, allLocs] = await Promise.all([
          qry("local_items", {
            select: "id,name,upc,mfg_id,warehouse_location",
            filters: `id=in.(${ids.join(",")})&active_yn=eq.Y`,
          }),
          qry("local_item_locations", {
            select: "local_item_id,location,is_primary,sort_order",
            filters: `local_item_id=in.(${ids.join(",")})`,
            order: "is_primary.desc,sort_order.asc",
          }),
        ]);

        // Resolve mfg names
        const mfgIds = [...new Set((items || []).map(i => i.mfg_id).filter(Boolean))];
        let mfgMap = {};
        if (mfgIds.length) {
          try {
            const vendors = await qry("Vendor", {
              schema: "posbe",
              select: "Vendor_ID,Vendor_Name_TX",
              filters: `Vendor_ID=in.(${mfgIds.join(",")})`,
            });
            mfgMap = Object.fromEntries((vendors || []).map(v => [String(v.Vendor_ID), v.Vendor_Name_TX]));
          } catch {}
        }

        const locByItem = {};
        (allLocs || []).forEach(l => {
          if (!locByItem[l.local_item_id]) locByItem[l.local_item_id] = [];
          locByItem[l.local_item_id].push(l);
        });

        const enriched = (items || []).map(it => ({
          id: it.id,
          name: it.name || "—",
          upc: it.upc || "",
          mfg_name: mfgMap[String(it.mfg_id)] || "",
          other_locations: (locByItem[it.id] || [])
            .map(l => l.location)
            .filter(loc => loc && loc !== location),
        }));
        if (!cancelled) setConflicts(enriched);
      } catch { if (!cancelled) setConflicts([]); }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [open, location, excludeItemId]);

  if (!open) return null;

  // Nothing to resolve — auto-confirm with no removals.
  if (!loading && conflicts.length === 0) {
    onConfirm?.({ removed: [] });
    return null;
  }

  const allSelected = conflicts.length > 0 && removeSet.size === conflicts.length;
  const noneSelected = removeSet.size === 0;
  const removeAll = () => setRemoveSet(new Set(conflicts.map(c => c.id)));
  const keepAll = () => setRemoveSet(new Set());

  const handleConfirm = async () => {
    setWorking(true);
    const removedIds = [];
    try {
      // For each item marked for removal, find the row id at this location
      // and delete it. Also null the cached warehouse_location if it was
      // the primary we just removed (desktop views read the cached text).
      for (const id of removeSet) {
        try {
          const rows = await qry("local_item_locations", {
            select: "id,is_primary",
            filters: `local_item_id=eq.${id}&location=eq.${encodeURIComponent(location)}`,
          });
          const row = rows?.[0];
          if (!row) continue;
          await removeItemLocation(row.id);
          // Refresh cached primary — pick whatever's now at the top of the list
          const rest = await qry("local_item_locations", {
            select: "location,is_primary",
            filters: `local_item_id=eq.${id}`,
            order: "is_primary.desc,sort_order.asc",
            limit: 1,
          });
          const nextPrimary = rest?.[0]?.location || null;
          await qry("local_items", {
            update: { warehouse_location: nextPrimary },
            match: { id },
          });
          removedIds.push(id);
        } catch { /* skip this one */ }
      }
      onConfirm?.({ removed: removedIds });
    } catch {
      onConfirm?.({ removed: removedIds });
    }
    setWorking(false);
  };

  return (
    <div className="fixed inset-0 z-[90] bg-black/50 flex items-end sm:items-center justify-center">
      <div className="bg-white w-full max-w-md max-h-[90vh] flex flex-col rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden">
        <div className="shrink-0 px-4 py-3 border-b border-stone-200">
          <div className="text-[11px] font-bold text-amber-700 uppercase tracking-wider">
            Location Already Used
          </div>
          <div className="text-base font-bold text-stone-800 mt-0.5">
            <span className="font-mono text-amber-700">{location}</span> has {conflicts.length} other {conflicts.length === 1 ? "item" : "items"}
          </div>
        </div>

        <div className="flex-1 overflow-auto min-h-0 px-4 py-3">
          {loading ? (
            <div className="text-center text-stone-400 text-sm py-6">Checking…</div>
          ) : (
            <>
              {/* Bulk actions */}
              <div className="flex gap-2 mb-3">
                <button type="button" onClick={removeAll}
                  disabled={working || allSelected}
                  className={`flex-1 py-2 rounded-lg text-xs font-bold ${
                    allSelected ? "bg-red-600 text-white" : "bg-red-50 text-red-700 active:bg-red-100 border border-red-200"
                  } disabled:opacity-50`}>
                  Remove all from this location
                </button>
                <button type="button" onClick={keepAll}
                  disabled={working || noneSelected}
                  className={`flex-1 py-2 rounded-lg text-xs font-bold ${
                    noneSelected ? "bg-stone-700 text-white" : "bg-stone-100 text-stone-700 active:bg-stone-200 border border-stone-200"
                  } disabled:opacity-50`}>
                  Keep all at this location
                </button>
              </div>

              {/* Per-item list */}
              <div className="space-y-1.5">
                {conflicts.map(c => {
                  const marked = removeSet.has(c.id);
                  return (
                    <div key={c.id}
                      className={`w-full px-3 py-2.5 rounded-lg border flex items-center gap-2.5 transition-colors ${
                        marked ? "bg-red-50 border-red-300" : "bg-white border-stone-200"
                      }`}>
                      <div className="min-w-0 flex-1">
                        {c.mfg_name && (
                          <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider truncate">{c.mfg_name}</div>
                        )}
                        <div className="text-sm font-semibold text-stone-800 truncate">{c.name}</div>
                        {c.other_locations.length > 0 ? (
                          <div className="text-[11px] text-stone-500 mt-0.5 truncate">
                            also at: <span className="font-mono font-bold text-stone-600">{c.other_locations.join(", ")}</span>
                          </div>
                        ) : (
                          <div className="text-[11px] italic text-amber-600 mt-0.5">
                            No additional locations
                          </div>
                        )}
                      </div>
                      <div className="shrink-0 flex gap-1">
                        <button type="button"
                          onClick={() => { const n = new Set(removeSet); n.add(c.id); setRemoveSet(n); }}
                          disabled={working}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                            marked ? "bg-red-600 text-white" : "bg-red-50 text-red-700 border border-red-200 active:bg-red-100"
                          } disabled:opacity-50`}>
                          Remove
                        </button>
                        <button type="button"
                          onClick={() => { const n = new Set(removeSet); n.delete(c.id); setRemoveSet(n); }}
                          disabled={working}
                          className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors ${
                            !marked ? "bg-stone-700 text-white" : "bg-stone-100 text-stone-700 border border-stone-200 active:bg-stone-200"
                          } disabled:opacity-50`}>
                          Keep
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="shrink-0 px-4 py-3 border-t border-stone-200 flex gap-2">
          <button type="button" onClick={onCancel} disabled={working}
            className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200 disabled:opacity-40">
            Cancel
          </button>
          <button type="button" onClick={handleConfirm} disabled={working || loading}
            className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
            {working ? "Working…" : "Add Item to Location"}
          </button>
        </div>
      </div>
    </div>
  );
}
