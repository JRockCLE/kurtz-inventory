import { useState, useEffect, useCallback } from "react";
import { qry } from "../../lib/hooks";
import { fmt$, fmtDate } from "../../lib/helpers";
import { downloadWholesaleInvoice } from "../../lib/wholesaleInvoicePdf";

// ─── Mobile — View Wholesale Orders ───────────────────────────────────
// Read-only list + detail view. Edits stay on desktop for now; this
// screen is for checking on orders in the field + downloading invoice
// PDFs.

const STATUS_STYLES = {
  draft:    { label: "Draft",    cls: "bg-stone-100 text-stone-700" },
  saved:    { label: "Saved",    cls: "bg-amber-100 text-amber-800" },
  invoiced: { label: "Invoiced", cls: "bg-green-100 text-green-800" },
};

export default function MobileWholesaleList() {
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState("all");  // all | draft | saved | invoiced
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState(null);

  const load = useCallback(() => {
    setLoading(true);
    qry("wholesale_orders", {
      select: "id,status,customer_id,customer_name,total_amount,created_at,invoiced_at",
      order: "created_at.desc",
      limit: 500,
    }).then(rows => setOrders(rows || [])).catch(() => setOrders([])).finally(() => setLoading(false));
  }, []);
  useEffect(() => { load(); }, [load]);

  const q = query.trim().toLowerCase();
  const filtered = orders
    .filter(o => statusFilter === "all" || o.status === statusFilter)
    .filter(o => !q || (o.customer_name || "").toLowerCase().includes(q) || String(o.id).includes(q));

  if (selectedId) {
    return <WholesaleDetail orderId={selectedId} onBack={() => setSelectedId(null)} />;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="sticky top-0 bg-white border-b border-stone-200 px-3 py-2 z-10 space-y-2">
        <input type="text" value={query} onChange={e => setQuery(e.target.value)}
          placeholder="Search customer or order #…"
          className="w-full px-4 py-2.5 border border-stone-300 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500" />
        <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
          {[
            { v: "all",      label: "All" },
            { v: "draft",    label: "Draft" },
            { v: "saved",    label: "Saved" },
            { v: "invoiced", label: "Invoiced" },
          ].map(c => (
            <button key={c.v} onClick={() => setStatusFilter(c.v)}
              className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wide transition-colors ${
                statusFilter === c.v ? "bg-stone-800 text-white" : "bg-stone-100 text-stone-600 active:bg-stone-200"
              }`}>
              {c.label}
            </button>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="p-6 text-center text-stone-400 text-sm">Loading…</div>
        ) : filtered.length === 0 ? (
          <div className="p-6 text-center text-stone-400 text-sm">
            {orders.length === 0 ? "No wholesale orders yet." : "No orders match this filter."}
          </div>
        ) : (
          <div className="divide-y divide-stone-100">
            {filtered.map(o => {
              const style = STATUS_STYLES[o.status] || STATUS_STYLES.draft;
              return (
                <button key={o.id} onClick={() => setSelectedId(o.id)}
                  className="w-full text-left px-3 py-3 active:bg-amber-50 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <div className="text-sm font-bold text-stone-800 truncate">{o.customer_name || "—"}</div>
                      <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${style.cls}`}>
                        {style.label}
                      </span>
                    </div>
                    <div className="text-xs text-stone-500 mt-0.5">#{o.id} · {fmtDate(o.created_at)}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-sm font-bold text-stone-800 tabular-nums">{fmt$(o.total_amount || 0)}</div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Detail view ─────────────────────────────────────────────────────

function WholesaleDetail({ orderId, onBack }) {
  const [order, setOrder] = useState(null);
  const [lines, setLines] = useState([]);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [unitByItemId, setUnitByItemId] = useState({});

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [o] = await qry("wholesale_orders", {
          select: "*", filters: `id=eq.${orderId}`, limit: 1,
        });
        const l = await qry("wholesale_order_items", {
          select: "*", filters: `order_id=eq.${orderId}`, order: "mfg_name.asc,item_name.asc",
        });
        if (!cancelled) { setOrder(o); setLines(l || []); }
      } catch {}
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, [orderId]);

  // Resolve unit abbreviations for backing items. item_size on
  // wholesale_order_items is stored as just the number ("9.5"); the unit
  // lives on local_items.ref_unit_cd → posbe.Ref_Units. Resolving here
  // keeps historical rows correct without a data migration.
  useEffect(() => {
    let cancelled = false;
    const itemIds = [...new Set(lines.map(l => l.item_id).filter(Boolean))];
    if (!itemIds.length) { setUnitByItemId({}); return; }
    (async () => {
      try {
        const items = await qry("local_items", {
          select: "id,ref_unit_cd",
          filters: `id=in.(${itemIds.join(",")})`,
        });
        const unitIds = [...new Set(items.map(i => i.ref_unit_cd).filter(Boolean))];
        if (!unitIds.length) return;
        const units = await qry("Ref_Units", {
          schema: "posbe",
          select: "Unit_ID,Unit_Name_TX",
          filters: `Unit_ID=in.(${unitIds.join(",")})`,
        });
        const nameById = Object.fromEntries(units.map(u => [String(u.Unit_ID), u.Unit_Name_TX]));
        const map = {};
        items.forEach(i => {
          const name = nameById[String(i.ref_unit_cd)];
          if (name) map[i.id] = name;
        });
        if (!cancelled) setUnitByItemId(map);
      } catch {}
    })();
    return () => { cancelled = true; };
  }, [lines]);

  const handleShare = async () => {
    if (downloading) return;
    setDownloading(true);
    try { await downloadWholesaleInvoice(orderId); } catch (err) { alert("Could not generate invoice: " + err.message); }
    setDownloading(false);
  };

  const total = lines.reduce((s, l) => s + (Number(l.line_total) || 0), 0);
  const style = order ? (STATUS_STYLES[order.status] || STATUS_STYLES.draft) : null;

  return (
    <div className="flex flex-col h-full relative">
      <div className="bg-white border-b border-stone-200 px-3 py-2 flex items-center gap-2 shrink-0">
        <button onClick={onBack}
          className="px-2.5 py-2 text-sm font-semibold text-stone-600 hover:text-stone-900 active:bg-stone-100 rounded-lg">
          ← List
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold text-stone-800 truncate">{order?.customer_name || "…"}</div>
          <div className="text-[11px] text-stone-400">
            {order ? `#${order.id} · ${fmtDate(order.created_at)}` : ""}
          </div>
        </div>
        {style && (
          <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded ${style.cls}`}>
            {style.label}
          </span>
        )}
      </div>

      <div className="flex-1 overflow-auto pb-24">
        {loading ? (
          <div className="p-6 text-center text-stone-400 text-sm">Loading…</div>
        ) : (
          <>
            {order?.customer_address && (
              <div className="px-3 pt-3 text-xs text-stone-500 whitespace-pre-line">
                {order.customer_address}
              </div>
            )}
            <div className="px-3 pt-3 text-[10px] font-bold text-stone-400 uppercase tracking-wider">
              Lines ({lines.length})
            </div>
            <div className="px-3 pt-1 space-y-1.5">
              {lines.length === 0 ? (
                <div className="text-center text-stone-400 text-sm py-6">No lines on this order.</div>
              ) : lines.map(l => (
                <div key={l.id} className="bg-white border border-stone-200 rounded-lg px-3 py-2 flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <div className="text-[10px] font-semibold text-stone-400 uppercase tracking-wider truncate">
                      {l.mfg_name || (l.is_custom ? "Custom" : "—")}
                    </div>
                    <div className="text-sm font-semibold text-stone-800 truncate">
                      {l.item_name}
                      {l.is_custom && <span className="ml-1 text-[10px] font-bold text-amber-700 uppercase">custom</span>}
                    </div>
                    {l.item_size && (
                      <div className="text-xs text-stone-500 truncate">
                        {l.item_size}{unitByItemId[l.item_id] ? ` ${unitByItemId[l.item_id]}` : ""}
                      </div>
                    )}
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-xs text-stone-500 tabular-nums whitespace-nowrap">
                      <span className="font-bold text-stone-700">{l.cases_ordered}</span>
                      {l.case_price != null && (
                        <>
                          <span className="text-stone-400"> × </span>
                          <span>{fmt$(l.case_price)}</span>
                        </>
                      )}
                    </div>
                    <div className="text-sm font-bold text-green-700 tabular-nums whitespace-nowrap">
                      = {fmt$(l.line_total || 0)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="absolute bottom-0 inset-x-0 bg-white border-t border-stone-200 px-3 py-3 flex items-center gap-3">
        <div className="min-w-0">
          <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider">Total</div>
          <div className="text-xl font-bold text-stone-800 tabular-nums">{fmt$(total)}</div>
        </div>
        <button onClick={handleShare} disabled={downloading || !order}
          className="flex-1 py-3 bg-stone-800 text-white rounded-xl text-base font-bold active:bg-stone-900 disabled:opacity-50">
          {downloading ? "Generating…" : "Download Invoice"}
        </button>
      </div>
    </div>
  );
}
