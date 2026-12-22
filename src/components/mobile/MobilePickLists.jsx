import { useState, useEffect, useCallback, useMemo } from "react";
import { qry, SB_URL, SB_KEY, fetchOrderTypes } from "../../lib/hooks";
import { fmtDate, compareLocation } from "../../lib/helpers";

// ─── Mobile — View Pick Lists ─────────────────────────────────────────
// List of store_orders that need picking (submitted/picking/completed).
// Detail view lets the picker bump cases_picked per line and finalize.

const STATUS_STYLES = {
  submitted: { label: "Needs Picked", cls: "bg-yellow-100 text-yellow-800" },
  picking:   { label: "In Progress",  cls: "bg-blue-100 text-blue-800" },
  completed: { label: "Completed",    cls: "bg-green-100 text-green-800" },
};

const TYPE_BADGE = {
  dry:     { label: "Dry",     cls: "bg-amber-100 text-amber-800" },
  cooler:  { label: "Cooler",  cls: "bg-blue-100 text-blue-800" },
  freezer: { label: "Freezer", cls: "bg-green-100 text-green-800" },
  mixed:   { label: "Mixed",   cls: "bg-stone-200 text-stone-700" },
};

export default function MobilePickLists() {
  const [orders, setOrders] = useState([]);
  const [typeMap, setTypeMap] = useState({});
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [refreshTick, setRefreshTick] = useState(0);

  const load = useCallback(() => {
    setLoading(true);
    qry("store_orders", {
      select: "id,status,created_at,picked_at,notes",
      filters: "status=neq.draft",
      order: "created_at.desc",
      limit: 500,
    }).then(rows => {
      const list = rows || [];
      setOrders(list);
      if (list.length) {
        fetchOrderTypes(list.map(o => o.id))
          .then(setTypeMap)
          .catch(() => setTypeMap({}));
      } else {
        setTypeMap({});
      }
    }).catch(() => setOrders([])).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load, refreshTick]);

  if (selectedId) {
    return <PickDetail orderId={selectedId}
      onBack={() => { setSelectedId(null); setRefreshTick(t => t + 1); }} />;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="p-6 text-center text-stone-400 text-sm">Loading…</div>
        ) : orders.length === 0 ? (
          <div className="p-6 text-center text-stone-400 text-sm">No pick lists yet.</div>
        ) : (
          <div className="divide-y divide-stone-100">
            {orders.map(o => {
              const style = STATUS_STYLES[o.status] || STATUS_STYLES.submitted;
              const tb = typeMap[o.id] ? TYPE_BADGE[typeMap[o.id]] : null;
              return (
                <button key={o.id} onClick={() => setSelectedId(o.id)}
                  className="w-full text-left px-3 py-3 active:bg-amber-50 flex items-center gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <div className="text-sm font-bold text-stone-800">Pick List #{o.id}</div>
                      {tb && (
                        <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${tb.cls}`}>
                          {tb.label}
                        </span>
                      )}
                      <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${style.cls}`}>
                        {style.label}
                      </span>
                    </div>
                    <div className="text-xs text-stone-500 mt-0.5 truncate">
                      {fmtDate(o.created_at)}{o.notes ? ` — ${o.notes}` : ""}
                    </div>
                  </div>
                  <div className="shrink-0 text-stone-300 text-xl">›</div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Detail / picker ─────────────────────────────────────────────────

function PickDetail({ orderId, onBack }) {
  const [order, setOrder] = useState(null);
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState(null);

  const showToast = (message, tone = "green") => {
    setToast({ message, tone });
    setTimeout(() => setToast(null), 1500);
  };

  const load = useCallback(() => {
    setLoading(true);
    (async () => {
      try {
        const [o, rows] = await Promise.all([
          qry("store_orders", { select: "*", filters: `id=eq.${orderId}`, limit: 1 }),
          qry("store_order_items", {
            select: "*", filters: `order_id=eq.${orderId}`, order: "item_name.asc",
          }),
        ]);
        const base = rows || [];

        // Enrich with mfg, unit, size, and additional locations from local_items.
        const itemIds = [...new Set(base.map(r => r.item_id).filter(Boolean))];
        if (itemIds.length) {
          const li = await qry("local_items", {
            select: "id,mfg_id,ref_unit_cd,size,warehouse_location",
            filters: `id=in.(${itemIds.join(",")})`,
          });
          const liById = Object.fromEntries(li.map(x => [x.id, x]));

          const mfgIds = [...new Set(li.map(x => x.mfg_id).filter(Boolean))];
          let mfgMap = {};
          if (mfgIds.length) {
            try {
              const mfgs = await fetch(
                `${SB_URL}/rest/v1/Vendor?Vendor_ID=in.(${mfgIds.join(",")})&select=Vendor_ID,Vendor_Name_TX`,
                { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Accept-Profile": "posbe" } }
              ).then(r => r.json());
              mfgMap = Object.fromEntries(mfgs.map(m => [String(m.Vendor_ID), m.Vendor_Name_TX]));
            } catch {}
          }

          const unitIds = [...new Set(li.map(x => x.ref_unit_cd).filter(Boolean))];
          let unitMap = {};
          if (unitIds.length) {
            try {
              const units = await qry("Ref_Units", {
                schema: "posbe",
                select: "Unit_ID,Unit_Name_TX",
                filters: `Unit_ID=in.(${unitIds.join(",")})`,
              });
              unitMap = Object.fromEntries(units.map(u => [String(u.Unit_ID), u.Unit_Name_TX]));
            } catch {}
          }

          let locByItem = {};
          try {
            const locRows = await qry("local_item_locations", {
              select: "local_item_id,location,is_primary",
              filters: `local_item_id=in.(${itemIds.join(",")})`,
              order: "is_primary.desc,location.asc",
            });
            locRows.forEach(l => {
              if (!locByItem[l.local_item_id]) locByItem[l.local_item_id] = [];
              locByItem[l.local_item_id].push(l);
            });
          } catch {}

          base.forEach(r => {
            const li = liById[r.item_id];
            if (!li) return;
            r._mfg_name = mfgMap[String(li.mfg_id)] || "";
            r._unit_name = unitMap[String(li.ref_unit_cd)] || "";
            r._size = li.size || "";
            const locs = locByItem[r.item_id] || [];
            const primary = locs.find(l => l.is_primary)?.location || locs[0]?.location || li.warehouse_location;
            if (!r.warehouse_location) r.warehouse_location = primary;
            r._additional_locations = locs
              .map(l => l.location)
              .filter(loc => loc && loc !== r.warehouse_location);
          });
        }

        const sorted = base.slice().sort((a, b) =>
          compareLocation(a.warehouse_location, b.warehouse_location) ||
          (a.item_name || "").localeCompare(b.item_name || ""));
        setOrder(o[0]);
        setItems(sorted);
      } catch {}
      setLoading(false);
    })();
  }, [orderId]);
  useEffect(() => { load(); }, [load]);

  // +/- just updates the qty. picked_yn stays whatever it was so the row
  // doesn't get marked "processed" until the user explicitly taps ✓.
  // (Adjusting after a confirmation also un-marks it so the picker can
  // re-confirm the new number.)
  const setCasesPicked = (itemId, qty) => {
    setItems(prev => prev.map(it => it.id === itemId
      ? { ...it, cases_picked: qty, picked_yn: false, _touched: true }
      : it));
    qry("store_order_items", {
      update: { cases_picked: qty, picked_yn: false },
      match: { id: itemId },
    }).catch(() => showToast("Save failed", "red"));
  };

  // ✓ — commit the currently-shown qty as cases_picked and mark the line
  // as processed. Tapping ✓ again on a processed line un-marks it.
  const confirmPicked = (itemId, qty) => {
    setItems(prev => prev.map(it => {
      if (it.id !== itemId) return it;
      const toggling = it.picked_yn;
      return {
        ...it,
        cases_picked: toggling ? it.cases_picked : qty,
        picked_yn: !toggling,
      };
    }));
    const prev = items.find(it => it.id === itemId);
    const nextYn = !(prev?.picked_yn);
    qry("store_order_items", {
      update: nextYn ? { cases_picked: qty, picked_yn: true } : { picked_yn: false },
      match: { id: itemId },
    }).catch(() => showToast("Save failed", "red"));
  };

  const updateStatus = async (status) => {
    setBusy(true);
    try {
      const u = { status, updated_at: new Date().toISOString() };
      if (status === "completed") u.picked_at = u.updated_at;
      await qry("store_orders", { update: u, match: { id: orderId } });
      setOrder(prev => ({ ...prev, ...u }));
      showToast(status === "picking" ? "Picking started" : status === "completed" ? "Pick list finalized" : "Reopened");
    } catch { showToast("Save failed", "red"); }
    setBusy(false);
  };

  const totals = useMemo(() => {
    let requested = 0, picked = 0, pickedCount = 0;
    items.forEach(it => {
      requested += it.cases_requested || 0;
      picked += it.cases_picked || 0;
      if (it.picked_yn) pickedCount++;
    });
    return { requested, picked, pickedCount, total: items.length };
  }, [items]);

  const style = order ? (STATUS_STYLES[order.status] || STATUS_STYLES.submitted) : null;
  const isEditable = order?.status === "picking";

  return (
    <div className="flex flex-col h-full relative">
      {toast && (
        <div className={`fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl shadow-lg text-sm font-bold text-white ${
          toast.tone === "red" ? "bg-red-600" : "bg-green-600"
        }`}>
          {toast.message}
        </div>
      )}

      <div className="bg-white border-b border-stone-200 px-3 py-2 flex items-center gap-2 shrink-0">
        <button onClick={onBack}
          className="px-2.5 py-2 text-sm font-semibold text-stone-600 hover:text-stone-900 active:bg-stone-100 rounded-lg">
          ← List
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold text-stone-800">Order #{orderId}</div>
          <div className="text-[11px] text-stone-400">
            {order ? fmtDate(order.created_at) : ""}
            {" · "}{totals.pickedCount}/{totals.total} items · {totals.picked}/{totals.requested} cases
          </div>
        </div>
        {style && (
          <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${style.cls}`}>
            {style.label}
          </span>
        )}
      </div>

      {order?.status === "submitted" && (
        <div className="bg-yellow-50 border-b border-yellow-200 px-3 py-1.5 text-[11px] text-yellow-800">
          Start picking to enable editing.
        </div>
      )}

      <div className="flex-1 overflow-auto pb-24">
        {loading ? (
          <div className="p-6 text-center text-stone-400 text-sm">Loading…</div>
        ) : items.length === 0 ? (
          <div className="p-6 text-center text-stone-400 text-sm">No items on this order.</div>
        ) : (
          <div className="divide-y divide-stone-100">
            {items.map(it => (
              <PickRow key={it.id} item={it}
                editable={isEditable}
                onSet={(qty) => setCasesPicked(it.id, qty)}
                onConfirm={(qty) => confirmPicked(it.id, qty)} />
            ))}
          </div>
        )}
      </div>

      <div className="absolute bottom-0 inset-x-0 bg-white border-t border-stone-200 px-3 py-3 flex gap-2">
        {order?.status === "submitted" && (
          <button onClick={() => updateStatus("picking")} disabled={busy}
            className="flex-1 py-3 bg-blue-600 text-white rounded-xl text-base font-bold active:bg-blue-700 disabled:opacity-50">
            Start Picking
          </button>
        )}
        {order?.status === "picking" && (
          <button onClick={() => updateStatus("completed")} disabled={busy}
            className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
            Finalize Pick List
          </button>
        )}
        {order?.status === "completed" && (
          <button onClick={() => updateStatus("picking")} disabled={busy}
            className="flex-1 py-3 bg-stone-200 text-stone-700 rounded-xl text-base font-bold active:bg-stone-300 disabled:opacity-50">
            Reopen
          </button>
        )}
      </div>
    </div>
  );
}

function PickRow({ item, editable, onSet, onConfirm }) {
  const requested = item.cases_requested || 0;
  const picked = item.cases_picked || 0;
  const done = !!item.picked_yn;
  // A row is "touched" once the picker interacts with +/− (so display
  // keeps showing their adjusted value even if they bump down to 0).
  // Falls back to picked > 0 or picked_yn so saved rows still render
  // their actual qty after a reload.
  const touched = item._touched || picked > 0 || done;
  const partial = touched && picked < requested;

  // Qty shown large = what will be saved as cases_picked when ✓ is
  // tapped. Starts at requested (the target) until the picker adjusts it.
  const display = touched ? picked : requested;

  const bump = (delta) => {
    if (!editable) return;
    const next = Math.max(0, display + delta);
    onSet(next);
  };
  const confirm = () => { if (editable) onConfirm(display); };

  const sizeUnit = [item._size, item._unit_name].filter(Boolean).join(" ");
  const addl = item._additional_locations || [];
  // Shown number differs from what was ordered (either adjusted and not
  // yet confirmed, or confirmed with a different qty). Flagged with a
  // tiny struck-through ordered qty under the big number.
  const changed = touched && display !== requested;

  return (
    <div className={`px-3 py-3 flex items-center gap-3 transition-colors ${
      done ? "bg-stone-50" : partial ? "bg-yellow-50" : "bg-white"
    }`}>
      {/* Left: WH loc (big) + additional locs (small) */}
      <div className="shrink-0 min-w-[64px]">
        {item.warehouse_location ? (
          <div className={`text-2xl font-black font-mono leading-none ${done ? "text-stone-300" : "text-amber-600"}`}>
            {item.warehouse_location}
          </div>
        ) : (
          <div className="text-xs italic text-stone-400">No loc</div>
        )}
        {addl.length > 0 && (
          <div className={`mt-1.5 flex flex-wrap gap-x-2 gap-y-0.5 text-[11px] font-mono ${done ? "text-stone-300" : "text-stone-400"}`}>
            {addl.map(l => <span key={l}>{l}</span>)}
          </div>
        )}
      </div>

      {/* Middle: mfg, description, size (stacked). Struck-through + muted
          when the line is complete so the picker can scan down the list
          and see at a glance what's left to grab. */}
      <div className={`min-w-0 flex-1 ${done ? "line-through text-stone-400" : ""}`}>
        {item._mfg_name && (
          <div className={`text-xs truncate ${done ? "text-stone-400" : "text-stone-500"}`}>{item._mfg_name}</div>
        )}
        <div className={`text-base font-bold leading-tight break-words ${done ? "text-stone-400" : "text-stone-800"}`}>
          {item.item_name}
        </div>
        {sizeUnit && (
          <div className={`text-xs truncate mt-0.5 ${done ? "text-stone-400" : "text-stone-500"}`}>{sizeUnit}</div>
        )}
      </div>

      {/* Right: big qty with mini +/− and the big ✓ */}
      <div className="shrink-0 flex flex-col items-end gap-0.5">
        <div className="flex items-center gap-2">
          <div className="flex flex-col items-center">
            <div className={`text-3xl font-black tabular-nums leading-none ${done ? "text-stone-400" : "text-amber-600"}`}>
              {display}
            </div>
            {/* Always-reserved strike row so the card layout doesn't jump
                when a mismatch indicator appears/disappears. */}
            <div className={`text-[10px] font-mono text-stone-400 line-through tabular-nums leading-none mt-0.5 ${
              changed ? "" : "invisible"
            }`}>
              {requested}
            </div>
          </div>
          {editable && (
            <div className="flex flex-col justify-between h-10 py-0.5 ml-1">
              <button onClick={() => bump(1)}
                className="text-amber-600 active:text-amber-800 text-xl font-bold leading-none w-7 h-5 flex items-center justify-center rounded active:bg-amber-100"
                aria-label="Increase picked">
                +
              </button>
              <button onClick={() => bump(-1)} disabled={display <= 0}
                className="text-amber-600 active:text-amber-800 text-xl font-bold leading-none w-7 h-5 flex items-center justify-center rounded active:bg-amber-100 disabled:opacity-30"
                aria-label="Decrease picked">
                −
              </button>
            </div>
          )}
          {editable ? (
            <button onClick={confirm}
              aria-label={done ? "Un-mark as picked" : "Mark as picked"}
              className={`w-10 h-10 rounded-lg flex items-center justify-center text-xl font-bold transition-colors shrink-0 ${
                done ? "bg-green-500 text-white" : "bg-stone-100 text-stone-400 border border-stone-200 active:bg-green-100"
              }`}>
              ✓
            </button>
          ) : (
            <div className={`w-10 h-10 rounded-lg flex items-center justify-center text-xl font-bold shrink-0 ${
              done ? "bg-green-500 text-white" : "bg-stone-100 text-stone-300"
            }`}>
              ✓
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
