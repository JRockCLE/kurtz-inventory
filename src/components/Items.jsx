import { useState, useEffect, useMemo, useCallback, useRef, Fragment } from "react";
import {
  useLocalItems, qry, fetchItemsForNeeds, countItemOrderRefs,
  addItemLocation, removeItemLocation, setPrimaryLocation,
  addItemStoreLocation, removeItemStoreLocation, setPrimaryStoreLocation,
  searchLocations, searchStockRoomLocations,
} from "../lib/hooks";
import { fmt$, fmtDate, compareLocation, prefixColorClass } from "../lib/helpers";
import SearchSelect from "./SearchSelect";

// Measure text width using an offscreen canvas
const _canvas = typeof document !== "undefined" ? document.createElement("canvas") : null;
function measureText(text, font = "500 14px ui-sans-serif, system-ui, sans-serif") {
  if (!_canvas) return text.length * 8;
  const ctx = _canvas.getContext("2d");
  ctx.font = font;
  return ctx.measureText(text).width;
}

// ─── Column visibility config ─────────────────────────────────────────
// Each entry: id (matches sort col / data key), label (shown in picker +
// header), group (for the big group header), visible (default state).
// `required: true` locks the column on so it can't be hidden.
const COLUMNS_META = [
  { id: "upc",                  label: "UPC",           group: "info",  visible: true  },
  { id: "mfg_id",               label: "Mfg",           group: "info",  visible: true  },
  { id: "name",                 label: "Name",          group: "info",  visible: true, required: true },
  { id: "size",                 label: "Size",          group: "info",  visible: true  },
  { id: "ref_unit_cd",          label: "Unit",          group: "info",  visible: true  },
  { id: "dept_id",              label: "Dept",          group: "cat",   visible: true  },
  { id: "category_id",          label: "Category",      group: "cat",   visible: true  },
  { id: "warehouse_location",   label: "WH Locations",  group: "loc",   visible: true  },
  { id: "store_location",       label: "SR Locations",  group: "loc",   visible: true  },
  { id: "retail_price",         label: "Price",         group: "stock", visible: true  },
  { id: "wholesale_case_price", label: "Whlsl Case",    group: "stock", visible: true  },
  { id: "cases_on_hand",        label: "Cases",         group: "stock", visible: true  },
  { id: "expiration_date",      label: "Exp",           group: "stock", visible: true  },
  { id: "created_at",           label: "Date Created",  group: "stock", visible: false },
  { id: "updated_at",           label: "Date Modified", group: "stock", visible: false },
];
const DEFAULT_VISIBLE = new Set(COLUMNS_META.filter(c => c.visible).map(c => c.id));
const GROUP_LABELS = { info: "Item Info", cat: "Categorization", loc: "Location", stock: "Pricing & Stock" };

// Shorter date format for the opt-in Date Created / Modified columns.
const fmtShortDate = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)}`;
};

function loadVisibleCols() {
  try {
    const raw = localStorage.getItem("items.visibleCols");
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        // Ensure required cols are always included.
        const s = new Set(arr);
        COLUMNS_META.filter(c => c.required).forEach(c => s.add(c.id));
        return s;
      }
    }
  } catch {}
  return new Set(DEFAULT_VISIBLE);
}

const DEFAULT_ORDER = COLUMNS_META.map(c => c.id);
function loadColOrder() {
  try {
    const raw = localStorage.getItem("items.colOrder");
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        // Merge: keep saved order but append any new columns the user
        // hasn't seen yet (e.g. after a code update adds a new column).
        const seen = new Set(arr);
        const known = new Set(DEFAULT_ORDER);
        return [
          ...arr.filter(id => known.has(id)),
          ...DEFAULT_ORDER.filter(id => !seen.has(id)),
        ];
      }
    }
  } catch {}
  return [...DEFAULT_ORDER];
}

export default function Items({ data, onEdit, onAdd, refreshTick = 0 }) {
  const [search, setSearch] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [searchTimer, setSearchTimer] = useState(null);
  const [sortBy, setSortBy] = useState("name");
  const [sortDir, setSortDir] = useState("asc");
  const [page, setPage] = useState(0);
  const [productType, setProductType] = useState(null); // null = All
  const [localTick, setLocalTick] = useState(0);
  const [visibleCols, setVisibleCols] = useState(loadVisibleCols);
  const [colOrder, setColOrder] = useState(loadColOrder);
  const [colMenuOpen, setColMenuOpen] = useState(false);
  const [dragCol, setDragCol] = useState(null);  // id currently being dragged
  useEffect(() => {
    try { localStorage.setItem("items.visibleCols", JSON.stringify([...visibleCols])); } catch {}
  }, [visibleCols]);
  useEffect(() => {
    try { localStorage.setItem("items.colOrder", JSON.stringify(colOrder)); } catch {}
  }, [colOrder]);
  const v = (col) => visibleCols.has(col);
  const toggleCol = (col) => setVisibleCols(s => {
    const n = new Set(s);
    if (n.has(col)) n.delete(col); else n.add(col);
    COLUMNS_META.filter(c => c.required).forEach(c => n.add(c.id));
    return n;
  });
  const reorderCol = (fromId, toId) => {
    if (fromId === toId) return;
    setColOrder(prev => {
      const next = [...prev];
      const fromIdx = next.indexOf(fromId);
      const toIdx = next.indexOf(toId);
      if (fromIdx < 0 || toIdx < 0) return prev;
      next.splice(fromIdx, 1);
      next.splice(toIdx, 0, fromId);
      return next;
    });
  };
  // Ordered list of currently-visible column ids — used to drive both
  // the thead and each row's tds so they stay in sync.
  const orderedVisibleIds = colOrder.filter(id => visibleCols.has(id));
  const metaById = Object.fromEntries(COLUMNS_META.map(c => [c.id, c]));
  // Add a right-side border when the NEXT visible column is in a
  // different group so group boundaries remain visible even after the
  // user reorders things.
  const borderRight = (id) => {
    const idx = orderedVisibleIds.indexOf(id);
    const next = orderedVisibleIds[idx + 1];
    if (!next) return true;  // last visible cell → always get the right-edge border
    return metaById[id]?.group !== metaById[next]?.group;
  };
  const [locMap, setLocMap] = useState({});   // { itemId: [{ location, is_primary }] } — warehouse
  const [srLocMap, setSrLocMap] = useState({}); // { itemId: [{ location, is_primary }] } — stock room
  const [showPrintMenu, setShowPrintMenu] = useState(false);
  const [printItems, setPrintItems] = useState(null); // { items, sortLabel }
  const [printLoading, setPrintLoading] = useState(false);

  const handleSearch = (val) => {
    setSearchInput(val);
    if (searchTimer) clearTimeout(searchTimer);
    setSearchTimer(setTimeout(() => { setSearch(val); setPage(0); }, 300));
  };

  const { items, total, loading, pageSize } = useLocalItems({
    search, sortBy, sortDir, page, productType, refreshTick: refreshTick + localTick,
  });

  const totalPages = Math.ceil(total / pageSize);

  // Calculate dynamic Name column width: 110% of average of top 25% widest names
  const nameColWidth = useMemo(() => {
    if (!items.length) return undefined;
    const widths = items.map(i => measureText(i.name || "", "500 14px ui-sans-serif, system-ui, sans-serif"));
    widths.sort((a, b) => b - a);
    const top25 = widths.slice(0, Math.max(1, Math.ceil(widths.length * 0.25)));
    const avg = top25.reduce((s, w) => s + w, 0) / top25.length;
    return Math.round(avg * 1.1) + 24; // +24 for cell padding
  }, [items]);

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir(d => d === "asc" ? "desc" : "asc");
    else { setSortBy(col); setSortDir("asc"); }
    setPage(0);
  };

  const arrow = (col) => sortBy === col ? (sortDir === "asc" ? " ↑" : " ↓") : "";
  const ColHead = ({ col, children, className = "" }) => (
    <th className={`px-3 py-2 text-[10px] font-bold text-stone-500 uppercase tracking-wider cursor-pointer hover:text-stone-700 select-none whitespace-nowrap ${className}`}
      onClick={() => toggleSort(col)}>{children}{arrow(col)}</th>
  );
  const StaticHead = ({ children, className = "" }) => (
    <th className={`px-3 py-2 text-[10px] font-bold text-stone-500 uppercase tracking-wider whitespace-nowrap ${className}`}>{children}</th>
  );

  // Smart delete: if the item has never appeared on any store list or
  // wholesale order, remove it permanently (assumes it was a data-entry
  // mistake and no history is worth keeping). If it has any order history,
  // archive it so past orders keep their linkage.
  const handleDelete = async (e, item) => {
    e.stopPropagation();
    let refs;
    try { refs = await countItemOrderRefs(item.id); }
    catch { refs = { store_order_items: 0, wholesale_order_items: 0 }; }
    const total = (refs.store_order_items || 0) + (refs.wholesale_order_items || 0);

    if (total === 0) {
      if (!confirm(`Delete "${item.name}"?\n\nThis item has never been on any store list or wholesale order, so it will be permanently deleted.`)) return;
      try {
        await qry("local_item_locations", { del: true, match: { local_item_id: item.id } });
        await qry("local_items",          { del: true, match: { id: item.id } });
      } catch (err) { alert(`Delete failed: ${err.message}`); return; }
    } else {
      const parts = [];
      if (refs.store_order_items)     parts.push(`${refs.store_order_items} store list line(s)`);
      if (refs.wholesale_order_items) parts.push(`${refs.wholesale_order_items} wholesale order line(s)`);
      if (!confirm(
        `Archive "${item.name}"?\n\n` +
        `This item is on ${parts.join(" + ")}, so it will be moved to Archive rather than deleted (keeps history intact). You can restore or hard-delete it from the Archive page later.`
      )) return;
      try {
        await qry("local_items", {
          update: { active_yn: "N", archived_at: new Date().toISOString(), updated_at: new Date().toISOString() },
          match: { id: item.id },
        });
      } catch (err) { alert(`Archive failed: ${err.message}`); return; }
    }
    setLocalTick(t => t + 1);
  };

  const deptMap = Object.fromEntries((data.depts || []).map(d => [d.Dept_ID, d.Name_TX]));
  const catMap = Object.fromEntries((data.categories || []).map(c => [c.Category_ID, c.Name_TX]));
  const unitMap = Object.fromEntries((data.units || []).map(u => [String(u.Unit_ID), u.Unit_Name_TX]));

  const preparePrint = useCallback(async (sortOption) => {
    setPrintLoading(true);
    setShowPrintMenu(false);
    try {
      let allItems = await fetchItemsForNeeds();
      if (productType) allItems = allItems.filter(i => i.product_type === productType);

      // Sort based on option
      const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
      switch (sortOption) {
        case "dept":
          allItems.sort((a, b) => {
            const da = (a.dept_id ? deptMap[a.dept_id] : null) || "zzz";
            const db = (b.dept_id ? deptMap[b.dept_id] : null) || "zzz";
            return da.localeCompare(db)
              || (a._mfg_name || "zzz").localeCompare(b._mfg_name || "zzz")
              || (a.name || "").localeCompare(b.name || "");
          });
          break;
        case "mfg":
          allItems.sort((a, b) => {
            const ma = (a._mfg_name || "zzz").toLowerCase();
            const mb = (b._mfg_name || "zzz").toLowerCase();
            return ma.localeCompare(mb) || (a.name || "").localeCompare(b.name || "");
          });
          break;
        case "wh_loc":
          allItems.sort((a, b) => compareLocation(a.warehouse_location, b.warehouse_location)
            || (a.name || "").localeCompare(b.name || ""));
          break;
        case "store_loc":
          allItems.sort((a, b) => {
            if (!a.store_location && !b.store_location) return 0;
            if (!a.store_location) return 1;
            if (!b.store_location) return -1;
            return collator.compare(a.store_location, b.store_location) || (a.name || "").localeCompare(b.name || "");
          });
          break;
        case "wholesale": {
          // Three-tier grouping: product_type (Dry → Cooler → Freezer) →
          // Department → then sorted within each dept by Mfg then Description.
          const typeOrder = { dry: 1, cooler: 2, freezer: 3 };
          allItems.sort((a, b) => {
            const ta = typeOrder[a.product_type] ?? 99;
            const tb = typeOrder[b.product_type] ?? 99;
            if (ta !== tb) return ta - tb;
            const da = (a.dept_id ? deptMap[a.dept_id] : null) || "zzz";
            const db = (b.dept_id ? deptMap[b.dept_id] : null) || "zzz";
            if (da !== db) return da.localeCompare(db);
            const ma = (a._mfg_name || "zzz").toLowerCase();
            const mb = (b._mfg_name || "zzz").toLowerCase();
            if (ma !== mb) return ma.localeCompare(mb);
            return (a.name || "").localeCompare(b.name || "");
          });
          break;
        }
      }

      const labels = { dept: "Department", mfg: "Manufacturer", wh_loc: "Warehouse Location", store_loc: "SR Location", wholesale: "Wholesale List" };
      setPrintItems({ items: allItems, sortOption, sortLabel: labels[sortOption] });
      setTimeout(() => { window.print(); }, 300);
    } catch (err) { alert("Error loading items: " + err.message); }
    setPrintLoading(false);
  }, [deptMap, productType]);

  // Fetch locations (warehouse + stock room) for displayed items
  useEffect(() => {
    if (!items.length) { setLocMap({}); setSrLocMap({}); return; }
    const ids = items.map(i => i.id).join(",");
    qry("local_item_locations", {
      select: "id,local_item_id,location,is_primary,sort_order",
      filters: `local_item_id=in.(${ids})`,
      order: "sort_order.asc,is_primary.desc,location.asc",
    }).then(locs => {
      const m = {};
      locs.forEach(l => {
        if (!m[l.local_item_id]) m[l.local_item_id] = [];
        m[l.local_item_id].push(l);
      });
      setLocMap(m);
    }).catch(() => setLocMap({}));

    qry("local_item_store_locations", {
      select: "id,local_item_id,location,is_primary,sort_order",
      filters: `local_item_id=in.(${ids})`,
      order: "sort_order.asc,is_primary.desc,location.asc",
    }).then(locs => {
      const m = {};
      locs.forEach(l => {
        if (!m[l.local_item_id]) m[l.local_item_id] = [];
        m[l.local_item_id].push(l);
      });
      setSrLocMap(m);
    }).catch(() => setSrLocMap({}));
  }, [items]);

  const vendorMap = Object.fromEntries((data.vendors || []).map(v => [v.Vendor_ID, v.Vendor_Name_TX]));

  return (
    <div className="flex flex-col h-full">
      <div className="bg-white border-b border-stone-200 px-3 py-1.5 md:px-4 md:py-3 print:hidden">
        <div className="flex flex-wrap items-center justify-between gap-1.5 md:gap-2 mb-1.5 md:mb-2">
          <div className="flex items-baseline gap-2 md:gap-3 min-w-0">
            <h2 className="text-base md:text-lg font-bold text-stone-800">Items</h2>
            <span className="text-[11px] md:text-xs text-stone-400 whitespace-nowrap">
              {total.toLocaleString()} items{totalPages > 1 && ` • Page ${page + 1} of ${totalPages.toLocaleString()}`}
            </span>
          </div>
          <div className="flex items-center gap-1.5 md:gap-2 flex-wrap">
            {onAdd && (
              <button onClick={onAdd}
                className="px-2.5 py-1 md:px-3 md:py-1.5 bg-amber-600 text-white rounded-lg text-xs md:text-sm font-bold hover:bg-amber-700">
                + Add Item
              </button>
            )}
            {/* Columns visibility picker */}
            <div className="relative">
              <button onClick={() => setColMenuOpen(!colMenuOpen)}
                className="px-2.5 py-1 md:px-3 md:py-1.5 bg-stone-100 text-stone-700 rounded-lg text-xs md:text-sm hover:bg-stone-200">
                Columns
              </button>
              {colMenuOpen && (
                <>
                  <div className="fixed inset-0 z-40" onClick={() => setColMenuOpen(false)} />
                  <div className="fixed inset-x-2 top-[72px] md:absolute md:inset-x-auto md:top-full md:right-0 md:mt-1 bg-white border border-stone-200 rounded-xl shadow-xl z-50 py-1 md:w-[260px] max-h-[70vh] overflow-auto">
                    <div className="px-3 py-1.5 text-[10px] font-bold text-stone-400 uppercase flex items-center justify-between">
                      <span>Columns</span>
                      <span className="text-[9px] font-normal normal-case text-stone-300">drag ⋮⋮ to reorder</span>
                    </div>
                    {colOrder.map(id => {
                      const c = metaById[id];
                      if (!c) return null;
                      const isDragTarget = dragCol && dragCol !== id;
                      return (
                        <div key={id}
                          draggable
                          onDragStart={(e) => { setDragCol(id); e.dataTransfer.effectAllowed = "move"; }}
                          onDragEnd={() => setDragCol(null)}
                          onDragOver={(e) => { if (isDragTarget) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
                          onDrop={(e) => { if (isDragTarget) { e.preventDefault(); reorderCol(dragCol, id); } setDragCol(null); }}
                          className={`flex items-center gap-2 px-2 py-1.5 text-sm border-t border-transparent ${
                            dragCol === id ? "opacity-40" :
                            isDragTarget ? "border-t-amber-400 bg-amber-50/50" :
                            "hover:bg-amber-50"
                          }`}>
                          <span className="text-stone-300 cursor-grab active:cursor-grabbing select-none px-1" title="Drag to reorder">⋮⋮</span>
                          <input type="checkbox"
                            checked={v(c.id)}
                            disabled={c.required}
                            onChange={() => toggleCol(c.id)}
                            className="accent-amber-600 cursor-pointer" />
                          <span className={`flex-1 ${c.required ? "text-stone-400" : "text-stone-700"}`}>{c.label}</span>
                          {c.required && <span className="text-[10px] uppercase text-stone-400">locked</span>}
                        </div>
                      );
                    })}
                    <div className="border-t border-stone-100 my-1" />
                    <button
                      onClick={() => { setVisibleCols(new Set(DEFAULT_VISIBLE)); setColOrder([...DEFAULT_ORDER]); }}
                      className="w-full text-left px-3 py-1.5 text-xs text-stone-500 hover:bg-amber-50 hover:text-amber-800">
                      Reset to default
                    </button>
                  </div>
                </>
              )}
            </div>
            <div className="relative">
              <button onClick={() => setShowPrintMenu(!showPrintMenu)} disabled={printLoading}
                className="px-2.5 py-1 md:px-3 md:py-1.5 bg-stone-100 text-stone-700 rounded-lg text-xs md:text-sm hover:bg-stone-200 disabled:opacity-50">
                {printLoading ? "Loading..." : "Print Item List"}
              </button>
              {showPrintMenu && (
                <>
                <div className="fixed inset-0 z-40" onClick={() => setShowPrintMenu(false)} />
                <div className="absolute right-0 top-full mt-1 bg-white border border-stone-200 rounded-lg shadow-lg z-50 py-1 min-w-[200px]">
                  <div className="px-3 py-1.5 text-[10px] font-bold text-stone-400 uppercase">Sort by...</div>
                  {[
                    { id: "dept", label: "Department" },
                    { id: "mfg", label: "Manufacturer (A-Z)" },
                    { id: "wh_loc", label: "Warehouse Location" },
                    { id: "store_loc", label: "SR Location" },
                  ].map(opt => (
                    <button key={opt.id} onClick={() => preparePrint(opt.id)}
                      className="w-full text-left px-3 py-2 text-sm text-stone-700 hover:bg-amber-50 hover:text-amber-800">
                      {opt.label}
                    </button>
                  ))}
                  <div className="border-t border-stone-100 my-1" />
                  <button onClick={() => preparePrint("wholesale")}
                    className="w-full text-left px-3 py-2 text-sm text-stone-700 hover:bg-amber-50 hover:text-amber-800">
                    Wholesale List
                  </button>
                </div>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 md:gap-3 flex-wrap">
          <div className="relative w-full md:max-w-md md:flex-1">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">🔍</span>
            <input type="text" placeholder="Search by name, UPC, or manufacturer…" value={searchInput}
              onChange={e => handleSearch(e.target.value)}
              className="w-full pl-9 pr-3 py-1.5 md:py-2 border border-stone-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-500" />
          </div>
          <div className="flex items-center gap-1 md:gap-1.5 flex-wrap">
            {[
              { v: null, label: "All", active: "bg-stone-700 text-white" },
              { v: "dry", label: "Dry", active: "bg-amber-600 text-white" },
              { v: "cooler", label: "Cooler", active: "bg-blue-600 text-white" },
              { v: "freezer", label: "Freezer", active: "bg-green-600 text-white" },
            ].map(c => (
              <button key={c.label} onClick={() => { setProductType(c.v); setPage(0); }}
                className={`px-2.5 py-1 md:px-3 md:py-1.5 rounded-full text-[11px] md:text-xs font-bold uppercase tracking-wide transition-colors ${productType === c.v ? c.active : "bg-stone-100 text-stone-600 hover:bg-stone-200"}`}>
                {c.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="flex-1 overflow-auto print:hidden">
        <table className="w-full text-sm border-collapse">
          <thead className="sticky top-0 z-10">
            <tr className="bg-stone-700 text-white text-[10px] font-bold uppercase tracking-wider">
              {(() => {
                // Compute runs of consecutive columns that belong to the
                // same group. Reordering can produce multiple runs of
                // the same group (e.g. two separate "Item Info" bands),
                // which is fine — label each run independently.
                const runs = [];
                for (const id of orderedVisibleIds) {
                  const g = metaById[id]?.group;
                  const last = runs[runs.length - 1];
                  if (last && last.group === g) last.span++;
                  else runs.push({ group: g, span: 1 });
                }
                return runs.map((r, i) => (
                  <th key={i} colSpan={r.span} className="px-2 py-1 text-left border-r border-stone-500/50">
                    {GROUP_LABELS[r.group] || ""}
                  </th>
                ));
              })()}
              <th className="px-2 py-1 text-center w-[35px]"></th>
              <th className="bg-stone-700"></th>
            </tr>
            <tr className="bg-stone-100 border-b border-stone-300">
              {orderedVisibleIds.map(id => {
                const br = borderRight(id) ? "border-r border-stone-200" : "";
                switch (id) {
                  case "upc":                  return <ColHead key={id} col="upc"                  className={`text-left w-[130px] ${br}`}>UPC</ColHead>;
                  case "mfg_id":               return <ColHead key={id} col="mfg_id"               className={`text-left w-[120px] ${br}`}>Mfg</ColHead>;
                  case "name":                 return (
                    <th key={id}
                      className={`px-3 py-2 text-[10px] font-bold text-stone-500 uppercase tracking-wider cursor-pointer hover:text-stone-700 select-none whitespace-nowrap text-left ${br}`}
                      style={nameColWidth ? { width: nameColWidth } : undefined}
                      onClick={() => toggleSort("name")}>Name{arrow("name")}</th>
                  );
                  case "size":                 return <ColHead key={id} col="size"                 className={`text-left w-[60px] ${br}`}>Size</ColHead>;
                  case "ref_unit_cd":          return <ColHead key={id} col="ref_unit_cd"          className={`text-left w-[50px] ${br}`}>Unit</ColHead>;
                  case "dept_id":              return <ColHead key={id} col="dept_id"              className={`text-left w-[90px] ${br}`}>Dept</ColHead>;
                  case "category_id":          return <ColHead key={id} col="category_id"          className={`text-left w-[100px] ${br}`}>Category</ColHead>;
                  case "warehouse_location":   return <ColHead key={id} col="warehouse_location"   className={`text-left w-[100px] ${br}`}>WH Locations</ColHead>;
                  case "store_location":       return <ColHead key={id} col="store_location"       className={`text-left w-[100px] ${br}`}>SR Locations</ColHead>;
                  case "retail_price":         return <ColHead key={id} col="retail_price"         className={`text-center w-[65px] ${br}`}>Price</ColHead>;
                  case "wholesale_case_price": return <ColHead key={id} col="wholesale_case_price" className={`text-center w-[80px] ${br}`}>Whlsl Case</ColHead>;
                  case "cases_on_hand":        return <ColHead key={id} col="cases_on_hand"        className={`text-center w-[55px] ${br}`}>Cases</ColHead>;
                  case "expiration_date":      return <ColHead key={id} col="expiration_date"      className={`text-center w-[70px] ${br}`}>Exp</ColHead>;
                  case "created_at":           return <ColHead key={id} col="created_at"           className={`text-center w-[90px] ${br}`}>Created</ColHead>;
                  case "updated_at":           return <ColHead key={id} col="updated_at"           className={`text-center w-[90px] ${br}`}>Modified</ColHead>;
                  default: return null;
                }
              })}
              <StaticHead className="text-center w-[35px]"></StaticHead>
              <th className="bg-stone-100"></th>
            </tr>
          </thead>
          <tbody>
            {loading && items.length === 0 ? (
              <tr><td colSpan={visibleCols.size + 2} className="px-4 py-8 text-center text-stone-400">Loading...</td></tr>
            ) : items.length === 0 ? (
              <tr><td colSpan={visibleCols.size + 2} className="px-4 py-12 text-center text-stone-400">
                {search ? "No items match your search" : "No items in the system yet. Use the Receiving tab to add items."}
              </td></tr>
            ) : (
              items.map((item, i) => {
                const qty = item.cases_on_hand || 0;
                const isLow = qty > 0 && qty <= 5;
                const units = qty > 0 && item.case_size ? qty * item.case_size : null;
                const isExpired = item.expiration_date && new Date(item.expiration_date) < new Date();
                const mfgRaw = item._mfg_name || vendorMap[item.mfg_id] || "—";
                const mfgShort = mfgRaw.length > 16 ? mfgRaw.slice(0, 14) + "…" : mfgRaw;

                return (
                  <tr key={item.id} onClick={() => onEdit?.(item, i, items)}
                    className={`border-b border-stone-100 hover:bg-amber-50/70 transition-colors cursor-pointer ${i % 2 ? "bg-stone-50/40" : "bg-white"}`}>
                    {orderedVisibleIds.map(id => {
                      const br = borderRight(id) ? "border-r border-stone-100" : "";
                      switch (id) {
                        case "upc":
                          return (
                            <td key={id} className={`px-3 py-1.5 ${br}`}>
                              <div className="text-[11px] text-stone-500 font-mono truncate max-w-[110px]" title={item.upc || ""}>{item.upc || "—"}</div>
                            </td>
                          );
                        case "mfg_id":
                          return <td key={id} className={`px-3 py-1.5 text-xs text-stone-500 truncate ${br}`} title={mfgRaw}>{mfgShort}</td>;
                        case "name":
                          return (
                            <td key={id} className={`px-3 py-1.5 ${br}`}>
                              <div className="font-medium text-stone-800 truncate max-w-[300px]" title={item.name}>{item.name}</div>
                            </td>
                          );
                        case "size":
                          return <td key={id} className={`px-3 py-1.5 text-xs text-stone-500 ${br}`}>{item.size || "—"}</td>;
                        case "ref_unit_cd":
                          return <td key={id} className={`px-3 py-1.5 text-xs text-stone-500 ${br}`}>{(item.ref_unit_cd && unitMap[item.ref_unit_cd]) || "—"}</td>;
                        case "dept_id":
                          return <td key={id} className={`px-3 py-1.5 text-xs text-stone-500 truncate ${br}`}>{(item.dept_id && deptMap[item.dept_id]) || "—"}</td>;
                        case "category_id":
                          return <td key={id} className={`px-3 py-1.5 text-xs text-stone-500 truncate ${br}`}>{(item.category_id && catMap[item.category_id]) || "—"}</td>;
                        case "warehouse_location":
                          return (
                            <td key={id} className={`px-3 py-1.5 ${br}`} onClick={e => e.stopPropagation()}>
                              <LocationsCell item={item} scope="warehouse"
                                locs={locMap[item.id]}
                                onChange={() => setLocalTick(t => t + 1)} />
                            </td>
                          );
                        case "store_location":
                          return (
                            <td key={id} className={`px-3 py-1.5 ${br}`} onClick={e => e.stopPropagation()}>
                              <LocationsCell item={item} scope="store"
                                locs={srLocMap[item.id]}
                                onChange={() => setLocalTick(t => t + 1)} />
                            </td>
                          );
                        case "retail_price":
                          return (
                            <td key={id} className={`px-3 py-1.5 text-center text-stone-600 tabular-nums text-xs ${br}`} onClick={e => e.stopPropagation()}>
                              <InlinePrice value={item.retail_price}
                                onSave={async (val) => {
                                  await qry("local_items", { update: { retail_price: val }, match: { id: item.id } });
                                  setLocalTick(t => t + 1);
                                }} />
                            </td>
                          );
                        case "wholesale_case_price":
                          return (
                            <td key={id} className={`px-3 py-1.5 text-center text-stone-600 tabular-nums text-xs ${br}`} onClick={e => e.stopPropagation()}>
                              <InlinePrice value={item.wholesale_case_price}
                                onSave={async (val) => {
                                  await qry("local_items", { update: { wholesale_case_price: val }, match: { id: item.id } });
                                  setLocalTick(t => t + 1);
                                }} />
                            </td>
                          );
                        case "cases_on_hand":
                          return (
                            <td key={id} className={`px-3 py-1.5 text-center font-bold tabular-nums ${br} ${isLow ? "text-red-600" : qty > 0 ? "text-stone-700" : "text-stone-300"}`}>
                              <div className="leading-tight">{qty || "—"}</div>
                              {units != null && (
                                <div className="text-[10px] font-normal text-stone-400 leading-tight">{units} un</div>
                              )}
                            </td>
                          );
                        case "expiration_date":
                          return (
                            <td key={id} className={`px-3 py-1.5 text-center text-[11px] tabular-nums ${br} ${isExpired ? "text-red-600 font-bold" : "text-stone-500"}`} onClick={e => e.stopPropagation()}>
                              <InlineDate value={item.expiration_date}
                                onSave={async (val) => {
                                  await qry("local_items", { update: { expiration_date: val || null }, match: { id: item.id } });
                                  setLocalTick(t => t + 1);
                                }} />
                            </td>
                          );
                        case "created_at":
                          return <td key={id} className={`px-3 py-1.5 text-center text-[11px] text-stone-500 tabular-nums ${br}`}>{fmtShortDate(item.created_at)}</td>;
                        case "updated_at":
                          return <td key={id} className={`px-3 py-1.5 text-center text-[11px] text-stone-500 tabular-nums ${br}`}>{fmtShortDate(item.updated_at)}</td>;
                        default: return null;
                      }
                    })}
                    <td className="px-2 py-1.5 text-center">
                      <button onClick={(e) => handleDelete(e, item)} className="text-stone-300 hover:text-red-500 transition-colors text-xs" title="Remove">✕</button>
                    </td>
                    <td></td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {totalPages > 1 && (
        <div className="bg-white border-t border-stone-200 px-4 py-2 flex items-center justify-between print:hidden">
          <div className="flex items-center gap-1">
            <button onClick={() => setPage(0)} disabled={page === 0} className="px-2 py-1.5 text-sm rounded-lg border border-stone-300 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed">⟨⟨ First</button>
            <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0} className="px-3 py-1.5 text-sm rounded-lg border border-stone-300 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed">← Prev</button>
          </div>
          <div className="flex items-center gap-1">
            {Array.from({ length: Math.min(totalPages, 7) }, (_, idx) => {
              let p; if (totalPages <= 7) p = idx; else if (page < 3) p = idx; else if (page > totalPages - 4) p = totalPages - 7 + idx; else p = page - 3 + idx;
              return <button key={p} onClick={() => setPage(p)} className={`w-8 h-8 text-xs rounded-lg font-medium ${p === page ? "bg-amber-600 text-white" : "text-stone-600 hover:bg-stone-100"}`}>{p + 1}</button>;
            })}
          </div>
          <div className="flex items-center gap-1">
            <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1} className="px-3 py-1.5 text-sm rounded-lg border border-stone-300 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed">Next →</button>
            <button onClick={() => setPage(totalPages - 1)} disabled={page >= totalPages - 1} className="px-2 py-1.5 text-sm rounded-lg border border-stone-300 hover:bg-stone-50 disabled:opacity-40 disabled:cursor-not-allowed">Last ⟩⟩</button>
          </div>
        </div>
      )}

      {/* ─── Print-only item list ─── */}
      {printItems && printItems.sortOption !== "wholesale" && (
        <div className="hidden print:block">
          <style>{`@page { margin: 0.2in; }`}</style>
          <div className="px-6 pt-6 pb-2">
            <div className="flex justify-between items-end border-b-2 border-stone-800 pb-2 mb-1">
              <div>
                <h1 className="text-xl font-black">KURTZ DISCOUNT GROCERIES</h1>
                <p className="text-sm font-bold">ITEM LIST — Sorted by {printItems.sortLabel}</p>
              </div>
              <div className="text-right text-sm">
                <p className="font-bold">{new Date().toLocaleDateString()}</p>
                <p className="text-xs text-stone-500">{printItems.items.length} items</p>
              </div>
            </div>
          </div>
          <table className="w-full text-xs border-collapse">
            <thead style={{ display: "table-header-group" }}>
              <tr className="border-b-2 border-stone-400 text-[10px] font-bold text-stone-600 uppercase">
                {printItems.sortOption === "wh_loc" && <th className="px-2 py-1.5 text-left whitespace-nowrap">WH Loc</th>}
                {printItems.sortOption === "store_loc" && <th className="px-2 py-1.5 text-left whitespace-nowrap">SR Loc</th>}
                <th className="px-2 py-1.5 text-left">Mfg</th>
                <th className="px-2 py-1.5 text-left">Description</th>
                <th className="px-2 py-1.5 text-center whitespace-nowrap">Size/Unit</th>
                <th className="px-2 py-1.5 text-center whitespace-nowrap">U/Case</th>
                <th className="px-2 py-1.5 text-center whitespace-nowrap">Price</th>
                <th className="px-2 py-1.5 text-center whitespace-nowrap">Cases</th>
                {printItems.sortOption !== "wh_loc" && <th className="px-2 py-1.5 text-left whitespace-nowrap">WH Loc</th>}
                {printItems.sortOption !== "store_loc" && <th className="px-2 py-1.5 text-left whitespace-nowrap">SR Loc</th>}
              </tr>
            </thead>
            <tbody>
              {(() => {
                let lastGroup = null;
                const useGroups = printItems.sortOption === "dept" || printItems.sortOption === "mfg";
                return printItems.items.map((item, ii) => {
                  const sizeUnit = [item.size, item.ref_unit_cd ? unitMap[String(item.ref_unit_cd)] : null].filter(Boolean).join(" ");
                  let groupHeader = null;

                  if (useGroups) {
                    const currentGroup = printItems.sortOption === "dept"
                      ? ((item.dept_id ? deptMap[item.dept_id] : null) || "Other")
                      : (item._mfg_name || "Unknown");

                    if (currentGroup !== lastGroup) {
                      lastGroup = currentGroup;
                      groupHeader = (
                        <tr key={`g-${ii}`}>
                          <td colSpan={9} className="pt-3 pb-1 px-2 font-bold text-xs uppercase text-stone-800 border-b border-stone-300">
                            {currentGroup}
                          </td>
                        </tr>
                      );
                    }
                  }

                  return [
                    groupHeader,
                    <tr key={`r-${item.id}`} className={ii % 2 ? "bg-stone-50" : ""}>
                      {printItems.sortOption === "wh_loc" && <td className="px-2 py-1 text-stone-800 font-bold border-b border-stone-100 whitespace-nowrap">{item.warehouse_location || "—"}</td>}
                      {printItems.sortOption === "store_loc" && <td className="px-2 py-1 text-stone-800 font-bold border-b border-stone-100 whitespace-nowrap">{item.store_location || "—"}</td>}
                      <td className="px-2 py-1 text-stone-500 border-b border-stone-100">{item._mfg_name || "—"}</td>
                      <td className="px-2 py-1 font-medium text-stone-800 border-b border-stone-100">{item.name}</td>
                      <td className="px-2 py-1 text-center text-stone-500 border-b border-stone-100 whitespace-nowrap">{sizeUnit || "—"}</td>
                      <td className="px-2 py-1 text-center text-stone-500 border-b border-stone-100">{item.case_size || "—"}</td>
                      <td className="px-2 py-1 text-center text-stone-600 border-b border-stone-100">{item.retail_price ? fmt$(item.retail_price) : "—"}</td>
                      <td className="px-2 py-1 text-center font-bold text-stone-700 border-b border-stone-100">{item.cases_on_hand || "—"}</td>
                      {printItems.sortOption !== "wh_loc" && <td className="px-2 py-1 text-amber-700 font-medium border-b border-stone-100 whitespace-nowrap">{item.warehouse_location || "—"}</td>}
                      {printItems.sortOption !== "store_loc" && <td className="px-2 py-1 text-stone-500 border-b border-stone-100 whitespace-nowrap">{item.store_location || "—"}</td>}
                    </tr>,
                  ];
                });
              })()}
            </tbody>
          </table>
        </div>
      )}

      {/* ─── Wholesale List (Dry/Cooler/Freezer → Dept → Mfg+Name) ─── */}
      {printItems && printItems.sortOption === "wholesale" && (
        <div className="hidden print:block">
          <style>{`@page { margin: 0.2in; }`}</style>
          <div className="px-6 pt-6 pb-2">
            <div className="flex justify-between items-end border-b-2 border-stone-800 pb-2 mb-1">
              <div>
                <h1 className="text-xl font-black">KURTZ DISCOUNT GROCERIES</h1>
                <p className="text-sm font-bold">WHOLESALE LIST</p>
              </div>
              <div className="text-right text-sm">
                <p className="font-bold">{new Date().toLocaleDateString()}</p>
                <p className="text-xs text-stone-500">{printItems.items.length} items</p>
              </div>
            </div>
          </div>

          {(() => {
            // Bucket items into product_type → dept → [items]. Order is preserved
            // from the sort above (Dry → Cooler → Freezer, dept alpha, mfg+name).
            const buckets = {};
            for (const item of printItems.items) {
              const pt   = item.product_type || "other";
              const dept = (item.dept_id ? deptMap[item.dept_id] : null) || "Other";
              if (!buckets[pt]) buckets[pt] = {};
              if (!buckets[pt][dept]) buckets[pt][dept] = [];
              buckets[pt][dept].push(item);
            }
            const typeOrder  = ["dry", "cooler", "freezer", "other"];
            const typeLabels = { dry: "DRY", cooler: "COOLER", freezer: "FREEZER", other: "OTHER" };

            return typeOrder.filter(pt => buckets[pt]).map((pt, ptIdx) => (
              <div key={pt} className="mb-4" style={ptIdx > 0 ? { pageBreakBefore: "always" } : undefined}>
                <div
                  className="bg-stone-800 text-white px-4 py-1.5 text-sm font-black uppercase tracking-wider"
                  style={{
                    WebkitPrintColorAdjust: "exact",
                    printColorAdjust: "exact",
                    pageBreakAfter: "avoid",
                  }}
                >
                  {typeLabels[pt]}
                </div>
                <table className="w-full text-xs border-collapse">
                  <thead style={{ display: "table-header-group" }}>
                    <tr className="border-b-2 border-stone-400 text-[10px] font-bold text-stone-600 uppercase">
                      <th className="px-2 py-1.5 text-left">Mfg</th>
                      <th className="px-2 py-1.5 text-left">Description</th>
                      <th className="px-2 py-1.5 text-center whitespace-nowrap">U/Case</th>
                      <th className="px-2 py-1.5 text-center whitespace-nowrap">Size</th>
                      <th className="px-2 py-1.5 text-center whitespace-nowrap">Exp</th>
                      <th className="px-2 py-1.5 text-left whitespace-nowrap">WH Loc</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.keys(buckets[pt]).sort().map(dept => (
                      <Fragment key={dept}>
                        <tr>
                          <td
                            colSpan={6}
                            className="pt-2 pb-1 px-2 font-bold text-xs uppercase text-stone-800 border-b border-stone-300 bg-stone-100"
                            style={{
                              WebkitPrintColorAdjust: "exact",
                              printColorAdjust: "exact",
                              pageBreakAfter: "avoid",
                            }}
                          >
                            {dept}
                          </td>
                        </tr>
                        {buckets[pt][dept].map((item, ii) => {
                          const sizeUnit = [item.size, item.ref_unit_cd ? unitMap[String(item.ref_unit_cd)] : null]
                            .filter(Boolean).join(" ");
                          return (
                            <tr key={item.id} className={ii % 2 ? "bg-stone-50" : ""}>
                              <td className="px-2 py-1 text-stone-500 border-b border-stone-100">{item._mfg_name || "—"}</td>
                              <td className="px-2 py-1 font-medium text-stone-800 border-b border-stone-100">{item.name}</td>
                              <td className="px-2 py-1 text-center text-stone-500 border-b border-stone-100">{item.case_size || "—"}</td>
                              <td className="px-2 py-1 text-center text-stone-500 border-b border-stone-100 whitespace-nowrap">{sizeUnit || "—"}</td>
                              <td className="px-2 py-1 text-center text-stone-500 border-b border-stone-100 whitespace-nowrap">{fmtDate(item.expiration_date)}</td>
                              <td className="px-2 py-1 text-amber-700 font-medium border-b border-stone-100 whitespace-nowrap">{item.warehouse_location || "—"}</td>
                            </tr>
                          );
                        })}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              </div>
            ));
          })()}
        </div>
      )}
    </div>
  );
}

// ─── Inline cell editors ──────────────────────────────────────────────
// All three editors share the pattern: click → edit → Enter/blur saves,
// Esc cancels, parent gets notified so the row can re-fetch. Clicks inside
// these are stop-propagated by the wrapping <td> so they don't open the
// full row modal.

function InlinePrice({ value, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => { if (editing) setTimeout(() => inputRef.current?.focus(), 0); }, [editing]);

  const commit = async () => {
    const trimmed = draft.trim();
    const num = trimmed === "" ? null : parseFloat(trimmed);
    const prev = value ?? null;
    if (num !== prev && !(trimmed === "" && prev == null)) {
      setSaving(true);
      try { await onSave(num); } catch { /* keep editing on failure */ setSaving(false); return; }
      setSaving(false);
    }
    setEditing(false);
  };

  if (!editing) {
    return (
      <button type="button"
        onClick={() => {
          setDraft(value != null && Number.isFinite(Number(value)) ? Number(value).toFixed(2) : "");
          setEditing(true);
        }}
        className="w-full px-1 py-0.5 rounded hover:bg-amber-50 text-stone-600 tabular-nums">
        {value ? fmt$(value) : <span className="text-stone-300">—</span>}
      </button>
    );
  }
  const formatDraft = () => {
    if (draft === "" || draft == null) return;
    const n = Number(draft);
    if (Number.isFinite(n)) setDraft(n.toFixed(2));
  };
  return (
    <input ref={inputRef} type="number" step="0.01" inputMode="decimal"
      value={draft} onChange={e => setDraft(e.target.value)}
      onFocus={e => e.target.select()}
      onKeyDown={e => {
        if (e.key === "Enter") { e.preventDefault(); formatDraft(); commit(); }
        else if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
      }}
      onBlur={() => { formatDraft(); commit(); }}
      disabled={saving}
      className="w-20 px-1 py-0.5 border border-amber-400 rounded text-xs tabular-nums text-center focus:outline-none focus:ring-1 focus:ring-amber-500" />
  );
}

function InlineDate({ value, onSave }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const inputRef = useRef(null);

  useEffect(() => { if (editing) setTimeout(() => inputRef.current?.focus(), 0); }, [editing]);

  const commit = async (next = draft) => {
    const normalized = next ? next : null;
    const prev = value ? new Date(value).toISOString().slice(0, 10) : null;
    if (normalized !== prev) {
      setSaving(true);
      try { await onSave(normalized); } catch { setSaving(false); return; }
      setSaving(false);
    }
    setEditing(false);
  };

  if (!editing) {
    return (
      <button type="button" onClick={() => {
        setDraft(value ? new Date(value).toISOString().slice(0, 10) : "");
        setEditing(true);
      }}
        className="w-full px-1 py-0.5 rounded hover:bg-amber-50 tabular-nums">
        {value ? fmtDate(value) : <span className="text-stone-300">—</span>}
      </button>
    );
  }
  return (
    <input ref={inputRef} type="date"
      value={draft}
      onChange={e => { setDraft(e.target.value); }}
      onKeyDown={e => {
        if (e.key === "Enter") { e.preventDefault(); commit(); }
        else if (e.key === "Escape") { e.preventDefault(); setEditing(false); }
      }}
      onBlur={() => commit()}
      disabled={saving}
      className="w-28 px-1 py-0.5 border border-amber-400 rounded text-[11px] tabular-nums focus:outline-none focus:ring-1 focus:ring-amber-500" />
  );
}

function LocationsCell({ item, scope, locs, onChange }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const popRef = useRef(null);

  const isWh = scope === "warehouse";
  const search = isWh ? searchLocations : (typed => searchStockRoomLocations(typed));
  const add = isWh ? addItemLocation : addItemStoreLocation;
  const remove = isWh ? removeItemLocation : removeItemStoreLocation;
  const setPrimary = isWh ? setPrimaryLocation : setPrimaryStoreLocation;
  const cachedField = isWh ? "warehouse_location" : "store_location";
  const cachedValue = item[cachedField];

  // Normalize — prefer per-item rows, fall back to the cached single string
  // on local_items (so items that predate the chip table still display).
  const list = locs?.length
    ? locs
    : (cachedValue ? [{ id: null, location: cachedValue, is_primary: true }] : []);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (!popRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const refreshCached = async () => {
    // Keep local_items.{warehouse,store}_location in sync with the primary
    // row — a bunch of existing views (printouts, search dropdowns) read
    // the cached string directly.
    const rows = await qry(isWh ? "local_item_locations" : "local_item_store_locations", {
      select: "location,is_primary",
      filters: `local_item_id=eq.${item.id}`,
      order: "is_primary.desc,sort_order.asc",
      limit: 1,
    });
    const primary = rows?.[0]?.location || null;
    await qry("local_items", { update: { [cachedField]: primary }, match: { id: item.id } });
  };

  const handleAdd = async (loc) => {
    if (!loc) return;
    setBusy(true);
    try {
      const hadAny = list.length > 0;
      await add(item.id, loc, !hadAny);
      await refreshCached();
      onChange?.();
    } catch { /* duplicate — ignore */ }
    setBusy(false);
  };

  const handleRemove = async (rowId) => {
    if (rowId == null) return;
    setBusy(true);
    try {
      await remove(rowId);
      await refreshCached();
      onChange?.();
    } catch {}
    setBusy(false);
  };

  const handleSetPrimary = async (rowId) => {
    if (rowId == null) return;
    setBusy(true);
    try {
      await setPrimary(rowId);
      await refreshCached();
      onChange?.();
    } catch {}
    setBusy(false);
  };

  return (
    <div className="relative" ref={popRef}>
      <button type="button" onClick={() => setOpen(o => !o)}
        className="w-full text-left px-1 py-0.5 rounded hover:bg-amber-50"
        title={list.map(l => l.location).join(" ")}>
        <div className="text-xs font-medium truncate max-w-[88px]">
          {list.length === 0 ? <span className="text-stone-300">—</span> : (
            <span className="inline-flex gap-2">
              {list.map((l, k) => (
                <span key={k} className={isWh ? prefixColorClass(l.location) : "text-stone-600"}>
                  {l.location}
                </span>
              ))}
            </span>
          )}
        </div>
      </button>

      {open && (
        <div className="absolute left-0 top-full mt-1 z-50 w-64 bg-white border border-stone-200 rounded-lg shadow-xl p-2 space-y-2">
          <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider px-1">
            {isWh ? "Warehouse Locations" : "Stock Room Locations"}
          </div>

          {list.length > 0 ? (
            <div className="flex flex-wrap gap-1">
              {list.map((l) => (
                <div key={l.id ?? l.location}
                  className={`group flex items-center gap-1 pl-2 pr-1 py-0.5 rounded-full border text-xs ${
                    l.is_primary ? "bg-amber-100 border-amber-300 text-amber-900 font-bold" : "bg-stone-100 border-stone-200 text-stone-700"
                  }`}>
                  <button type="button" disabled={busy || l.id == null || l.is_primary}
                    onClick={() => handleSetPrimary(l.id)}
                    title={l.is_primary ? "Primary" : "Set as primary"}
                    className="disabled:cursor-default">
                    {l.location}
                  </button>
                  <button type="button" disabled={busy || l.id == null}
                    onClick={() => handleRemove(l.id)}
                    title="Remove"
                    className="w-4 h-4 flex items-center justify-center rounded-full text-stone-400 hover:text-red-600 hover:bg-white disabled:opacity-30">
                    ×
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-[11px] text-stone-400 px-1">No locations assigned.</div>
          )}

          <div>
            <SearchSelect value="" displayValue=""
              fetchOptions={search}
              onSelect={(v) => handleAdd(v)}
              placeholder={isWh ? "Add warehouse location…" : "Add stock room location…"} />
          </div>
          <div className="text-[10px] text-stone-400 px-1">
            Tap a chip to set as primary. × to remove.
          </div>
        </div>
      )}
    </div>
  );
}
