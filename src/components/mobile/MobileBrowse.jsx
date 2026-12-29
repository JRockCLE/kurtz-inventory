import { useState, useCallback, useEffect } from "react";
import { useLocalItems, checkBarcodeInSystem } from "../../lib/hooks";
import { fmt$ } from "../../lib/helpers";
import MobileItemEdit from "./MobileItemEdit";

// ─── Mobile — Browse Items ────────────────────────────────────────────
// Paginated list of local_items with search + type filter. Tapping a row
// re-fetches the full enriched record via checkBarcodeInSystem and opens
// MobileItemEdit, so edits round-trip through the same path as Lookup.

const SORT_OPTIONS = [
  { id: "name-asc",        label: "Item Name (A–Z)",     sortBy: "name",         sortDir: "asc"  },
  { id: "mfg-asc",         label: "Manufacturer",        sortBy: "mfg_id",       sortDir: "asc"  },
  { id: "created-desc",    label: "Most Recently Added", sortBy: "created_at",   sortDir: "desc" },
  { id: "updated-desc",    label: "Most Recently Edited",sortBy: "updated_at",   sortDir: "desc" },
];

export default function MobileBrowse() {
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [productType, setProductType] = useState(null);
  const [sortId, setSortId] = useState("name-asc");
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [selected, setSelected] = useState(null);
  const [opening, setOpening] = useState(false);

  const sort = SORT_OPTIONS.find(s => s.id === sortId) || SORT_OPTIONS[0];

  // Debounce search typing.
  useEffect(() => {
    const t = setTimeout(() => { setSearch(searchInput); setPage(0); }, 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const { items, total, loading, pageSize } = useLocalItems({
    search, page, productType, sortBy: sort.sortBy, sortDir: sort.sortDir,
  });
  const totalPages = Math.ceil(total / pageSize);

  const openItem = useCallback(async (row) => {
    if (opening) return;
    setOpening(true);
    try {
      // Re-fetch enriched record so locations, mfg name etc. are populated.
      const rows = row.upc ? await checkBarcodeInSystem(row.upc) : [row];
      const full = rows?.find(r => r.id === row.id) || rows?.[0] || row;
      setSelected(full);
    } catch { setSelected(row); }
    setOpening(false);
  }, [opening]);

  if (selected) {
    return (
      <MobileItemEdit
        item={selected}
        onBack={() => setSelected(null)}
        onReloaded={(fresh) => setSelected(fresh)}
      />
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Sticky controls */}
      <div className="sticky top-0 bg-white border-b border-stone-200 px-3 py-2 z-10 space-y-2">
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">🔍</span>
          <input type="text" value={searchInput}
            onChange={e => setSearchInput(e.target.value)}
            placeholder="Search name, UPC, or manufacturer…"
            className="w-full pl-9 pr-3 py-2.5 border border-stone-300 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500" />
        </div>

        <div className="flex items-center gap-2">
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar flex-1">
            {[
              { v: null,      label: "All",     active: "bg-stone-700 text-white" },
              { v: "dry",     label: "Dry",     active: "bg-amber-600 text-white" },
              { v: "cooler",  label: "Cooler",  active: "bg-blue-600 text-white" },
              { v: "freezer", label: "Freezer", active: "bg-green-600 text-white" },
            ].map(c => (
              <button key={c.label}
                onClick={() => { setProductType(c.v); setPage(0); }}
                className={`shrink-0 px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wide transition-colors ${
                  productType === c.v ? c.active : "bg-stone-100 text-stone-600 active:bg-stone-200"
                }`}>
                {c.label}
              </button>
            ))}
          </div>
          <div className="relative shrink-0">
            <button type="button"
              onClick={() => setSortMenuOpen(o => !o)}
              className="px-3 py-1.5 rounded-full text-xs font-bold bg-stone-100 text-stone-700 active:bg-stone-200 flex items-center gap-1 whitespace-nowrap">
              <span>Sort</span>
              <span className="text-stone-400">▾</span>
            </button>
            {sortMenuOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setSortMenuOpen(false)} />
                <div className="absolute right-0 top-full mt-1 bg-white border border-stone-200 rounded-xl shadow-lg z-40 min-w-[220px] py-1">
                  <div className="px-3 py-1.5 text-[10px] font-bold text-stone-400 uppercase tracking-wider">Sort by</div>
                  {SORT_OPTIONS.map(opt => (
                    <button key={opt.id}
                      onClick={() => { setSortId(opt.id); setPage(0); setSortMenuOpen(false); }}
                      className={`w-full text-left px-3 py-2 text-sm flex items-center justify-between gap-2 ${
                        sortId === opt.id ? "bg-amber-50 text-amber-800 font-bold" : "text-stone-700 active:bg-stone-50"
                      }`}>
                      <span>{opt.label}</span>
                      {sortId === opt.id && <span className="text-amber-600">✓</span>}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-auto">
        {loading && items.length === 0 ? (
          <div className="p-6 text-center text-stone-400 text-sm">Loading…</div>
        ) : items.length === 0 ? (
          <div className="p-6 text-center text-stone-400 text-sm">
            {search ? "No matches." : "No items yet."}
          </div>
        ) : (
          <div className="divide-y divide-stone-100">
            {items.map(it => (
              <button key={it.id} onClick={() => openItem(it)}
                className="w-full text-left px-3 py-2.5 active:bg-amber-50 flex items-center gap-3">
                {it.default_photo ? (
                  <img src={it.default_photo} alt="" className="w-11 h-11 object-cover rounded-lg shrink-0" />
                ) : (
                  <div className="w-11 h-11 rounded-lg bg-stone-100 shrink-0" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-stone-800 truncate">{it.name}</div>
                  <div className="text-[11px] text-stone-500 truncate">
                    {[it._mfg_name, it.size, it.upc].filter(Boolean).join(" · ")}
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  {it.retail_price != null && (
                    <div className="text-sm font-bold text-stone-700 tabular-nums">{fmt$(it.retail_price)}</div>
                  )}
                  {it.warehouse_location && (
                    <div className="text-[11px] font-mono font-bold text-amber-700">{it.warehouse_location}</div>
                  )}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Pagination footer */}
      {totalPages > 1 && (
        <div className="shrink-0 bg-white border-t border-stone-200 px-3 py-2 flex items-center justify-between gap-2">
          <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
            className="px-3 py-2 text-sm font-semibold bg-stone-100 text-stone-700 rounded-lg active:bg-stone-200 disabled:opacity-40">
            ‹ Prev
          </button>
          <div className="text-xs text-stone-500 tabular-nums">
            {total.toLocaleString()} items · Page {page + 1} of {totalPages}
          </div>
          <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page >= totalPages - 1}
            className="px-3 py-2 text-sm font-semibold bg-stone-100 text-stone-700 rounded-lg active:bg-stone-200 disabled:opacity-40">
            Next ›
          </button>
        </div>
      )}
    </div>
  );
}
