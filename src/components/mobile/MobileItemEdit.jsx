import { useState, useRef, useCallback, useEffect, useMemo } from "react";
import {
  qry, uploadPhoto,
  searchVendors, searchDepts, searchCategories, searchSubCategories, searchUnits,
  searchLocations, searchStockRoomLocations,
  addItemLocation, removeItemLocation, setPrimaryLocation,
  addItemStoreLocation, removeItemStoreLocation, setPrimaryStoreLocation,
  checkBarcodeInSystem,
} from "../../lib/hooks";
import { imgUrl, fmt$, prefixColorClass } from "../../lib/helpers";
import SearchSelect from "../SearchSelect";
import LocationConflictModal from "./LocationConflictModal";
import PhotoLightbox from "./PhotoLightbox";
import MobilePhotoEditor from "./MobilePhotoEditor";

// ─── MobileItemEdit ───────────────────────────────────────────────────
// Tabbed mobile form for editing an existing local_items row. Tabs:
//   Info     — name, mfg, dept/cat/sub, size/unit, type, notes
//   Pricing  — retail, case cost, units/case, wholesale fields
//   Stock    — cases on hand, exp date, warehouse + stock room locations
//   Photos   — view/add/remove, pick default
//
// Edits are held in a local draft; the Save button at the bottom
// commits to local_items in one patch (locations/photos save immediately
// because they involve separate tables/storage).

const TABS = [
  { id: "info",    label: "Info",    icon: "📋" },
  { id: "pricing", label: "Pricing", icon: "💵" },
  { id: "stock",   label: "Stock",   icon: "📦" },
  { id: "photos",  label: "Photos",  icon: "🖼️" },
];

export default function MobileItemEdit({ item, onBack, onReloaded }) {
  const [view, setView] = useState("overview");  // "overview" | "details"
  const [editMode, setEditMode] = useState(false);
  const [tab, setTab] = useState("info");
  const [draft, setDraft] = useState(() => toDraft(item));
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);

  // Re-seed the draft whenever the parent passes a fresh item (e.g. after a
  // locations/photos change triggers a re-fetch).
  useEffect(() => { setDraft(toDraft(item)); }, [item]);

  const set = (k, v) => setDraft(prev => ({ ...prev, [k]: v }));

  const dirty = useMemo(() => {
    const base = toDraft(item);
    return Object.keys(base).some(k => String(base[k] ?? "") !== String(draft[k] ?? ""));
  }, [item, draft]);

  const showToast = (message, tone = "green") => {
    setToast({ message, tone });
    setTimeout(() => setToast(null), 1800);
  };

  const reload = useCallback(async () => {
    try {
      const rows = await checkBarcodeInSystem(item.upc);
      const fresh = rows?.find(r => r.id === item.id) || rows?.[0];
      if (fresh) onReloaded?.(fresh);
    } catch {}
  }, [item.id, item.upc, onReloaded]);

  const handleSave = async () => {
    if (!dirty || saving) return;
    setSaving(true);
    try {
      const update = {};
      const toNumOrNull = v => (v === "" || v == null ? null : parseFloat(v));
      const toIntOrNull = v => (v === "" || v == null ? null : parseInt(v));
      update.name = draft.name?.trim() || null;
      update.size = draft.size?.trim() || null;
      update.mfg_id = toIntOrNull(draft.mfg_id);
      update.ref_unit_cd = toIntOrNull(draft.ref_unit_cd);
      update.dept_id = toIntOrNull(draft.dept_id);
      update.category_id = toIntOrNull(draft.category_id);
      update.sub_category_id = toIntOrNull(draft.sub_category_id);
      update.product_type = draft.product_type || "dry";
      update.notes = draft.notes?.trim() || null;
      update.retail_price = toNumOrNull(draft.retail_price);
      update.cost = toNumOrNull(draft.cost);
      update.case_size = toIntOrNull(draft.case_size);
      update.wholesale_markup_pct = toNumOrNull(draft.wholesale_markup_pct);
      update.wholesale_case_price = toNumOrNull(draft.wholesale_case_price);
      update.wholesale_unit_price = toNumOrNull(draft.wholesale_unit_price);
      update.cases_on_hand = toIntOrNull(draft.cases_on_hand) || 0;
      update.expiration_date = draft.expiration_date || null;
      await qry("local_items", { update, match: { id: item.id } });
      await reload();
      showToast("Saved");
    } catch (err) {
      showToast(`Save failed: ${err.message}`, "red");
    }
    setSaving(false);
  };

  return (
    <div className="flex flex-col h-full relative">
      {/* Toast */}
      {toast && (
        <div className={`fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl shadow-lg text-sm font-bold text-white ${
          toast.tone === "red" ? "bg-red-600" : "bg-green-600"
        }`}>
          {toast.message}
        </div>
      )}

      {/* Sticky header */}
      <div className="bg-white border-b border-stone-200 px-3 py-2 shrink-0 flex items-center gap-3">
        <button onClick={onBack}
          className="shrink-0 px-2.5 py-2 text-sm font-semibold text-stone-600 hover:text-stone-900 active:bg-stone-100 rounded-lg">
          ← New Lookup
        </button>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-bold text-stone-800 truncate">{draft.name || "Untitled item"}</div>
          <div className="text-[11px] text-stone-400 font-mono truncate">UPC {item.upc || "—"}</div>
        </div>
        {view === "details" && (
          <button onClick={() => setView("overview")}
            className="shrink-0 px-2.5 py-2 text-xs font-semibold text-amber-700 hover:text-amber-900 active:bg-amber-50 rounded-lg">
            Overview
          </button>
        )}
        {view === "overview" && !editMode && (
          <button onClick={() => setEditMode(true)}
            className="shrink-0 px-2.5 py-2 text-xs font-semibold text-amber-700 hover:text-amber-900 active:bg-amber-50 rounded-lg">
            Edit Item
          </button>
        )}
      </div>

      {view === "overview" ? (
        <OverviewView
          item={item}
          onSeeDetails={() => setView("details")}
          reload={reload}
          editMode={editMode}
          setEditMode={setEditMode}
          draft={draft}
          set={set}
          resetDraft={() => setDraft(toDraft(item))}
          handleSave={handleSave}
          saving={saving}
          dirty={dirty} />
      ) : (
        <>
          {/* Tab bar */}
          <div className="bg-white border-b border-stone-200 shrink-0 flex">
            {TABS.map(t => (
              <button key={t.id} onClick={() => setTab(t.id)}
                className={`flex-1 py-2.5 text-xs font-semibold border-b-2 transition-colors ${
                  tab === t.id ? "border-amber-500 text-amber-700 bg-amber-50" : "border-transparent text-stone-500 active:bg-stone-50"
                }`}>
                <div className="text-base leading-none">{t.icon}</div>
                <div className="mt-0.5">{t.label}</div>
              </button>
            ))}
          </div>

          {/* Body */}
          <div className="flex-1 overflow-auto pb-24">
            {tab === "info"    && <InfoTab draft={draft} set={set} />}
            {tab === "pricing" && <PricingTab draft={draft} set={set} />}
            {tab === "stock"   && <StockTab item={item} draft={draft} set={set} reload={reload} />}
            {tab === "photos"  && <PhotosTab item={item} reload={reload} />}
          </div>

          {/* Sticky save */}
          <div className="absolute bottom-0 left-0 right-0 bg-white border-t border-stone-200 px-3 py-3 flex gap-2 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
            <button onClick={() => setDraft(toDraft(item))} disabled={!dirty || saving}
              className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200 disabled:opacity-40">
              Revert
            </button>
            <button onClick={handleSave} disabled={!dirty || saving}
              className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
              {saving ? "Saving…" : dirty ? "Save Changes" : "No changes"}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Draft helpers ────────────────────────────────────────────────────

function toDraft(item) {
  if (!item) return {};
  const money = (v) => v != null && v !== "" && Number.isFinite(Number(v)) ? Number(v).toFixed(2) : "";
  return {
    name: item.name || "",
    size: item.size || "",
    mfg_id: item.mfg_id || "",
    mfg_name: item._mfg_name || "",
    ref_unit_cd: item.ref_unit_cd || "",
    ref_unit_name: "",
    dept_id: item.dept_id || "",
    dept_name: item._dept_name || "",
    category_id: item.category_id || "",
    category_name: item._category_name || "",
    sub_category_id: item.sub_category_id || "",
    sub_category_name: item._sub_category_name || "",
    product_type: item.product_type || "dry",
    notes: item.notes || "",
    retail_price: money(item.retail_price),
    cost: money(item.cost),
    case_size: item.case_size || "",
    wholesale_markup_pct: item.wholesale_markup_pct != null ? String(item.wholesale_markup_pct) : "",
    wholesale_case_price: money(item.wholesale_case_price),
    wholesale_unit_price: money(item.wholesale_unit_price),
    cases_on_hand: item.cases_on_hand != null ? String(item.cases_on_hand) : "",
    expiration_date: item.expiration_date ? new Date(item.expiration_date).toISOString().slice(0, 10) : "",
  };
}

// ─── Overview (simplified view, read-only by default) ─────────────────

function OverviewView({
  item, onSeeDetails, reload,
  editMode, setEditMode, draft, set, resetDraft, handleSave, saving, dirty,
}) {
  const [srLocs, setSrLocs] = useState([]);
  const [unitName, setUnitName] = useState("");
  const [uploading, setUploading] = useState(false);
  const [lightbox, setLightbox] = useState(null); // { index } | null
  const [editor, setEditor] = useState(null);     // { index, url } | null
  const fileRef = useRef(null);

  // Store locations aren't loaded by checkBarcodeInSystem, so fetch
  // them here. Unit code → name resolves from posbe.Ref_Units.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await qry("local_item_store_locations", {
          select: "location,is_primary,sort_order",
          filters: `local_item_id=eq.${item.id}`,
          order: "is_primary.desc,sort_order.asc,location.asc",
        });
        if (!cancelled) setSrLocs(rows || []);
      } catch { if (!cancelled) setSrLocs([]); }
    })();
    return () => { cancelled = true; };
  }, [item.id]);

  useEffect(() => {
    let cancelled = false;
    if (!item.ref_unit_cd) { setUnitName(""); return; }
    (async () => {
      try {
        const rows = await qry("Ref_Units", {
          schema: "posbe",
          select: "Unit_Name_TX",
          filters: `Unit_ID=eq.${item.ref_unit_cd}`,
          limit: 1,
        });
        if (!cancelled) setUnitName(rows?.[0]?.Unit_Name_TX || "");
      } catch { if (!cancelled) setUnitName(""); }
    })();
    return () => { cancelled = true; };
  }, [item.ref_unit_cd]);

  const whLocs = item._locations || [];
  const sizeUnit = [item.size, unitName].filter(Boolean).join(" ");
  const photos = item.photos || [];
  const defaultPhoto = item.default_photo || photos[0] || null;
  // Default photo first, then the rest. Cap at 4 so the row doesn't
  // overflow on narrow phones; the full gallery lives in the Photos tab.
  const thumbs = (defaultPhoto ? [defaultPhoto, ...photos.filter(p => p !== defaultPhoto)] : [])
    .slice(0, 4);

  const handleAddPhotos = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setUploading(true);
    try {
      const urls = [];
      for (const f of files) {
        const u = await uploadPhoto(f, item.upc);
        urls.push(u);
      }
      const next = [...photos, ...urls];
      await qry("local_items", {
        update: { photos: next, default_photo: defaultPhoto || next[0] },
        match: { id: item.id },
      });
      reload?.();
    } catch {}
    setUploading(false);
    e.target.value = "";
  };

  // Replace the edited photo in-place in the photos array. If the edited
  // one was the default, update default_photo to the new URL too.
  const handleSaveEdit = async (blob) => {
    if (!editor) return;
    const file = new File([blob], `edit-${Date.now()}.jpg`, { type: "image/jpeg" });
    const newUrl = await uploadPhoto(file, item.upc);
    const oldUrl = editor.url;
    const nextPhotos = photos.map(u => u === oldUrl ? newUrl : u);
    const nextDefault = defaultPhoto === oldUrl ? newUrl : defaultPhoto;
    await qry("local_items", {
      update: { photos: nextPhotos, default_photo: nextDefault },
      match: { id: item.id },
    });
    setEditor(null);
    setLightbox(null);
    reload?.();
  };

  return (
    <div className="flex-1 flex flex-col min-h-0">
      {/* Scrollable content — flex-1 so it takes the space, min-h-0 so
          flex actually respects overflow instead of blowing the layout. */}
      <div className="flex-1 overflow-auto min-h-0">
        <div className="p-3 space-y-3">
          {/* Identity block — mfg, name, size (big, prominent) */}
          {editMode ? (
            <div className="bg-white border border-amber-300 rounded-xl p-4 space-y-3 ring-2 ring-amber-100">
              <Field label="Manufacturer">
                <SearchSelect value={draft.mfg_id} displayValue={draft.mfg_name}
                  fetchOptions={searchVendors}
                  onSelect={(val, label) => { set("mfg_id", val || ""); set("mfg_name", label || ""); }}
                  placeholder="Search vendors…" />
              </Field>
              <Field label="Name">
                <input className={inputCls} value={draft.name}
                  onChange={e => set("name", e.target.value)}
                  onFocus={e => e.target.select()} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Size">
                  <input className={inputCls} value={draft.size}
                    onChange={e => set("size", e.target.value)}
                    onFocus={e => e.target.select()} />
                </Field>
                <Field label="Unit">
                  <SearchSelect value={draft.ref_unit_cd} displayValue={draft.ref_unit_name || unitName}
                    fetchOptions={searchUnits}
                    onSelect={(val, label) => { set("ref_unit_cd", val || ""); set("ref_unit_name", label || ""); }}
                    placeholder="oz, lb…" />
                </Field>
              </div>
            </div>
          ) : (
            <div className="bg-white border border-stone-200 rounded-xl p-5">
              <div className="text-sm font-bold text-stone-500 uppercase tracking-wider">
                {item._mfg_name || "—"}
              </div>
              <div className="text-3xl font-black text-stone-800 leading-tight mt-1.5 break-words">
                {item.name || "Untitled item"}
              </div>
              {sizeUnit && (
                <div className="text-xl font-semibold text-stone-500 mt-1.5">{sizeUnit}</div>
              )}
            </div>
          )}

          {/* Photos — actual thumbs only (no ghost placeholders) + add button */}
          <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple
            className="hidden" onChange={handleAddPhotos} />
          {thumbs.length > 0 ? (
            <div className="bg-white border border-stone-200 rounded-xl p-3 flex items-center gap-2 overflow-x-auto no-scrollbar">
              {thumbs.map((url, i) => (
                <button key={url} type="button"
                  onClick={() => setLightbox({ index: i })}
                  className="w-20 h-20 rounded-lg overflow-hidden border border-stone-200 shrink-0 active:opacity-80">
                  <img src={imgUrl(url, { width: 200 })} alt="" className="w-full h-full object-cover" />
                </button>
              ))}
              <button type="button" onClick={() => fileRef.current?.click()}
                disabled={uploading}
                className="w-20 h-20 rounded-lg border-2 border-dashed border-stone-300 flex flex-col items-center justify-center text-stone-400 active:bg-stone-50 disabled:opacity-50 shrink-0">
                <span className="text-2xl leading-none">+</span>
                <span className="text-[10px] mt-0.5">{uploading ? "…" : "Photo"}</span>
              </button>
            </div>
          ) : (
            <button type="button" onClick={() => fileRef.current?.click()}
              disabled={uploading}
              className="w-full py-2 bg-white border border-dashed border-stone-300 rounded-xl text-xs font-semibold text-stone-500 active:bg-stone-50 disabled:opacity-50">
              {uploading ? "Uploading…" : "+ Add Photo"}
            </button>
          )}

          {/* Cases on hand */}
          <CasesCard cases={item.cases_on_hand} caseSize={item.case_size} />

          {/* Locations */}
          {editMode ? (
            <div className="space-y-3">
              <LocationList title="Warehouse Locations" items={item._locations}
                scope="warehouse" itemId={item.id} reload={reload} />
              <LocationList title="Stock Room Locations" items={null}
                scope="store" itemId={item.id} reload={reload} />
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <LocationCard title="Warehouse" locs={whLocs} colorByPrefix />
              <LocationCard title="Stock Room" locs={srLocs} />
            </div>
          )}

          {/* Prices */}
          {editMode ? (
            <div className="bg-white border border-amber-300 rounded-xl p-4 space-y-3 ring-2 ring-amber-100">
              <Field label="Retail Price">
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
                  <input type="number" step="0.01" inputMode="decimal"
                    className={`${inputCls} pl-7`}
                    value={draft.retail_price}
                    onChange={e => set("retail_price", e.target.value)}
                    onBlur={fmtMoneyBlur(set, "retail_price")}
                    onFocus={e => e.target.select()} placeholder="0.00" />
                </div>
              </Field>
              <Field label="Wholesale Case Price">
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
                  <input type="number" step="0.01" inputMode="decimal"
                    className={`${inputCls} pl-7`}
                    value={draft.wholesale_case_price}
                    onChange={e => set("wholesale_case_price", e.target.value)}
                    onBlur={fmtMoneyBlur(set, "wholesale_case_price")}
                    onFocus={e => e.target.select()} placeholder="0.00" />
                </div>
              </Field>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <PriceCard label="Retail Price" value={item.retail_price} tone="amber" />
              <PriceCard label="Wholesale Case" value={item.wholesale_case_price} tone="stone" />
            </div>
          )}
        </div>
      </div>

      {/* Footer — See More / Edit when browsing, Cancel+Save when editing.
          Always visible as a flex sibling (no scrolling needed to reach). */}
      <div className="shrink-0 bg-white border-t border-stone-200 px-3 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
        {editMode ? (
          <div className="flex gap-2">
            <button onClick={() => { resetDraft(); setEditMode(false); }} disabled={saving}
              className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200 disabled:opacity-40">
              Cancel
            </button>
            <button onClick={async () => { await handleSave(); setEditMode(false); }} disabled={!dirty || saving}
              className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
              {saving ? "Saving…" : dirty ? "Save Changes" : "No changes"}
            </button>
          </div>
        ) : (
          <button onClick={onSeeDetails}
            className="w-full py-3 bg-stone-800 text-white rounded-xl text-base font-bold active:bg-stone-900">
            See More / Edit →
          </button>
        )}
      </div>

      <PhotoLightbox
        open={!!lightbox}
        photos={photos}
        initialIndex={lightbox?.index ?? 0}
        onClose={() => setLightbox(null)}
        onEdit={(index, url) => setEditor({ index, url })} />
      <MobilePhotoEditor
        open={!!editor}
        src={editor?.url}
        onCancel={() => setEditor(null)}
        onSave={handleSaveEdit} />
    </div>
  );
}

function LocationCard({ title, locs, colorByPrefix }) {
  // Sort primary first, then the rest. Matches the pick-list row style —
  // one big bold location on top, smaller additional ones underneath.
  const ordered = [...locs].sort((a, b) => Number(!!b.is_primary) - Number(!!a.is_primary));
  const primary = ordered[0];
  const rest = ordered.slice(1);
  // Warehouse locations carry a dry/cooler/freezer dept via the prefix
  // (none / C- / F-). Stock room locations don't follow that convention,
  // so they stay neutral stone.
  const colorFor = (label) => colorByPrefix ? prefixColorClass(label) : "text-stone-700";

  return (
    <div className="bg-white border border-stone-200 rounded-xl p-3">
      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider mb-2">{title}</div>
      {!primary ? (
        <div className="text-3xl font-black text-stone-300">—</div>
      ) : (
        <>
          <div className={`text-3xl font-black font-mono leading-none tracking-tight ${colorFor(primary.location)}`}>
            {primary.location}
          </div>
          {rest.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-x-2 gap-y-0.5">
              {rest.map((l, i) => (
                <span key={l.location + i}
                  className={`text-base font-mono font-bold ${colorFor(l.location)} opacity-80`}>
                  {l.location}
                </span>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function CasesCard({ cases, caseSize }) {
  const n = cases != null ? Number(cases) : null;
  const cs = caseSize ? parseInt(caseSize) : null;
  const units = n > 0 && cs ? n * cs : null;
  return (
    <div className="bg-white border border-stone-200 rounded-xl p-3 flex items-center gap-4">
      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider shrink-0">
        Cases<br />Available
      </div>
      <div className="flex-1 flex items-baseline gap-2">
        <div className={`text-3xl font-black tabular-nums ${n > 0 ? "text-stone-800" : "text-stone-300"}`}>
          {n != null ? n : "—"}
        </div>
        {units != null && (
          <div className="text-sm text-stone-500 tabular-nums">
            ({units.toLocaleString()} units)
          </div>
        )}
      </div>
    </div>
  );
}

function PriceCard({ label, value, tone }) {
  const text = tone === "amber" ? "text-amber-700" : "text-stone-800";
  return (
    <div className="bg-white border border-stone-200 rounded-xl p-3">
      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider mb-1">{label}</div>
      <div className={`text-2xl font-black tabular-nums ${value != null ? text : "text-stone-300"}`}>
        {value != null ? fmt$(value) : "—"}
      </div>
    </div>
  );
}

// ─── Primitives ───────────────────────────────────────────────────────

const inputCls = "w-full px-3 py-2.5 border border-stone-300 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500";

// Pads a currency field to two decimals on blur. Empty stays empty so
// clearing a price doesn't resurrect it as "0.00".
function fmtMoneyBlur(set, key) {
  return (e) => {
    const raw = e.target.value;
    if (raw === "" || raw == null) return;
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    set(key, n.toFixed(2));
  };
}

function Field({ label, children }) {
  return (
    <div>
      <label className="block text-[11px] font-bold text-stone-500 uppercase tracking-wide mb-1.5">{label}</label>
      {children}
    </div>
  );
}

// ─── Info tab ─────────────────────────────────────────────────────────

function InfoTab({ draft, set }) {
  return (
    <div className="px-3 pt-3 space-y-4">
      <Field label="Name">
        <input className={inputCls} value={draft.name}
          onChange={e => set("name", e.target.value)}
          onFocus={e => e.target.select()} />
      </Field>

      <Field label="Manufacturer">
        <SearchSelect value={draft.mfg_id} displayValue={draft.mfg_name}
          fetchOptions={searchVendors}
          onSelect={(val, label) => { set("mfg_id", val || ""); set("mfg_name", label || ""); }}
          placeholder="Search vendors…" />
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Size">
          <input className={inputCls} value={draft.size}
            onChange={e => set("size", e.target.value)}
            onFocus={e => e.target.select()} />
        </Field>
        <Field label="Unit">
          <SearchSelect value={draft.ref_unit_cd} displayValue={draft.ref_unit_name}
            fetchOptions={searchUnits}
            onSelect={(val, label) => { set("ref_unit_cd", val || ""); set("ref_unit_name", label || ""); }}
            placeholder="oz, lb, ea…" />
        </Field>
      </div>

      <Field label="Type">
        <div className="grid grid-cols-3 gap-2">
          {[
            { v: "dry",     label: "Dry",     active: "bg-amber-600" },
            { v: "cooler",  label: "Cooler",  active: "bg-blue-600" },
            { v: "freezer", label: "Freezer", active: "bg-green-600" },
          ].map(o => (
            <button key={o.v} type="button" onClick={() => set("product_type", o.v)}
              className={`py-3 rounded-xl text-sm font-bold transition-colors ${
                draft.product_type === o.v ? `${o.active} text-white` : "bg-stone-100 text-stone-700 active:bg-stone-200"
              }`}>
              {o.label}
            </button>
          ))}
        </div>
      </Field>

      <Field label="Department">
        <SearchSelect value={draft.dept_id} displayValue={draft.dept_name}
          fetchOptions={searchDepts}
          onSelect={(val, label) => {
            set("dept_id", val || ""); set("dept_name", label || "");
            set("category_id", ""); set("category_name", "");
            set("sub_category_id", ""); set("sub_category_name", "");
          }}
          placeholder="Search departments…" />
      </Field>

      <Field label="Category">
        <SearchSelect key={`cat-${draft.dept_id}`}
          value={draft.category_id} displayValue={draft.category_name}
          fetchOptions={(typed) => searchCategories(typed, draft.dept_id)}
          onSelect={(val, label) => {
            set("category_id", val || ""); set("category_name", label || "");
            set("sub_category_id", ""); set("sub_category_name", "");
          }}
          placeholder={draft.dept_id ? "Search categories…" : "Pick a department first"} />
      </Field>

      <Field label="Sub-Category">
        <SearchSelect key={`sub-${draft.category_id}`}
          value={draft.sub_category_id} displayValue={draft.sub_category_name}
          fetchOptions={(typed) => searchSubCategories(typed, draft.category_id)}
          onSelect={(val, label) => { set("sub_category_id", val || ""); set("sub_category_name", label || ""); }}
          placeholder={draft.category_id ? "Search sub-categories…" : "Pick a category first"} />
      </Field>

      <Field label="Notes">
        <textarea rows={3} className={inputCls}
          value={draft.notes} onChange={e => set("notes", e.target.value)}
          placeholder="Anything worth noting…" />
      </Field>
    </div>
  );
}

// ─── Pricing tab ──────────────────────────────────────────────────────

function PricingTab({ draft, set }) {
  const unitCost = draft.cost && draft.case_size
    ? (parseFloat(draft.cost) / parseInt(draft.case_size))
    : null;

  return (
    <div className="px-3 pt-3 space-y-4">
      <Field label="Retail Price">
        <div className="relative">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
          <input type="number" step="0.01" inputMode="decimal"
            className={`${inputCls} pl-7`}
            value={draft.retail_price}
            onChange={e => set("retail_price", e.target.value)}
            onBlur={fmtMoneyBlur(set, "retail_price")}
            onFocus={e => e.target.select()} placeholder="0.00" />
        </div>
      </Field>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Cost / Case">
          <div className="relative">
            <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
            <input type="number" step="0.01" inputMode="decimal"
              className={`${inputCls} pl-7`}
              value={draft.cost}
              onChange={e => set("cost", e.target.value)}
              onBlur={fmtMoneyBlur(set, "cost")}
              onFocus={e => e.target.select()} placeholder="0.00" />
          </div>
        </Field>
        <Field label="Units / Case">
          <input type="number" inputMode="numeric" className={inputCls}
            value={draft.case_size}
            onChange={e => set("case_size", e.target.value)}
            onFocus={e => e.target.select()} placeholder="12" />
        </Field>
      </div>

      {unitCost != null && (
        <div className="px-3 py-2 bg-stone-50 border border-stone-200 rounded-lg text-xs text-stone-600">
          <span className="font-semibold">Unit cost:</span> {fmt$(unitCost)}
        </div>
      )}

      <div className="pt-2 border-t border-stone-200">
        <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider mb-3">Wholesale</div>
        <div className="space-y-3">
          <Field label="Markup %">
            <div className="relative">
              <input type="number" step="0.01" inputMode="decimal"
                className={`${inputCls} pr-8`}
                value={draft.wholesale_markup_pct}
                onChange={e => set("wholesale_markup_pct", e.target.value)}
                onFocus={e => e.target.select()} placeholder="e.g. 25" />
              <span className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400">%</span>
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Case Price">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
                <input type="number" step="0.01" inputMode="decimal"
                  className={`${inputCls} pl-7`}
                  value={draft.wholesale_case_price}
                  onChange={e => set("wholesale_case_price", e.target.value)}
                  onBlur={fmtMoneyBlur(set, "wholesale_case_price")}
                  onFocus={e => e.target.select()} placeholder="0.00" />
              </div>
            </Field>
            <Field label="Unit Price">
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
                <input type="number" step="0.01" inputMode="decimal"
                  className={`${inputCls} pl-7`}
                  value={draft.wholesale_unit_price}
                  onChange={e => set("wholesale_unit_price", e.target.value)}
                  onBlur={fmtMoneyBlur(set, "wholesale_unit_price")}
                  onFocus={e => e.target.select()} placeholder="0.00" />
              </div>
            </Field>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Stock tab (cases + exp + locations) ──────────────────────────────

function StockTab({ item, draft, set, reload }) {
  const cases = parseInt(draft.cases_on_hand) || 0;
  const cs = parseInt(draft.case_size) || 0;
  const units = cases > 0 && cs > 0 ? cases * cs : null;

  return (
    <div className="px-3 pt-3 space-y-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Cases On Hand">
          <input type="number" inputMode="numeric" className={inputCls}
            value={draft.cases_on_hand}
            onChange={e => set("cases_on_hand", e.target.value.replace(/[^\d]/g, ""))}
            onFocus={e => e.target.select()} placeholder="0" />
        </Field>
        <Field label="Expiration">
          <input type="date" className={inputCls}
            value={draft.expiration_date}
            onChange={e => set("expiration_date", e.target.value)} />
        </Field>
      </div>

      {units != null && (
        <div className="px-3 py-2 bg-stone-50 border border-stone-200 rounded-lg text-xs text-stone-600">
          <span className="font-semibold">Units on hand:</span> {units}
        </div>
      )}

      <LocationList
        title="Warehouse Locations"
        items={item._locations}
        scope="warehouse"
        itemId={item.id}
        reload={reload} />

      <LocationList
        title="Stock Room Locations"
        items={item._store_locations}
        scope="store"
        itemId={item.id}
        reload={reload} />
    </div>
  );
}

function LocationList({ title, items, scope, itemId, reload }) {
  const [busy, setBusy] = useState(false);
  const [conflict, setConflict] = useState(null); // { location } | null
  const isWh = scope === "warehouse";
  const search = isWh ? searchLocations : (typed => searchStockRoomLocations(typed));
  const add = isWh ? addItemLocation : addItemStoreLocation;
  const remove = isWh ? removeItemLocation : removeItemStoreLocation;
  const setPrimary = isWh ? setPrimaryLocation : setPrimaryStoreLocation;
  const cachedField = isWh ? "warehouse_location" : "store_location";

  // The item passed from checkBarcodeInSystem has _locations; _store_locations
  // isn't populated yet by that hook, so for the store list we'll fetch
  // lazily when the tab opens.
  const [list, setList] = useState([]);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await qry(isWh ? "local_item_locations" : "local_item_store_locations", {
          select: "id,location,is_primary,sort_order",
          filters: `local_item_id=eq.${itemId}`,
          order: "is_primary.desc,sort_order.asc,location.asc",
        });
        if (!cancelled) setList(rows || []);
      } catch { if (!cancelled) setList([]); }
    })();
    return () => { cancelled = true; };
  }, [itemId, isWh, items]);

  const refreshCached = async () => {
    const rows = await qry(isWh ? "local_item_locations" : "local_item_store_locations", {
      select: "location,is_primary",
      filters: `local_item_id=eq.${itemId}`,
      order: "is_primary.desc,sort_order.asc",
      limit: 1,
    });
    const primary = rows?.[0]?.location || null;
    await qry("local_items", { update: { [cachedField]: primary }, match: { id: itemId } });
  };

  const refreshList = async () => {
    const rows = await qry(isWh ? "local_item_locations" : "local_item_store_locations", {
      select: "id,location,is_primary,sort_order",
      filters: `local_item_id=eq.${itemId}`,
      order: "is_primary.desc,sort_order.asc,location.asc",
    });
    setList(rows || []);
  };

  const performAdd = async (loc) => {
    setBusy(true);
    try {
      const hadAny = list.length > 0;
      await add(itemId, loc, !hadAny);
      await refreshCached();
      await refreshList();
      reload?.();
    } catch {}
    setBusy(false);
  };

  const handleAdd = async (loc) => {
    if (!loc) return;
    // Only warehouse locations trigger the "already used" check — stock
    // room spots are typically shared across many items, so no modal.
    if (isWh) {
      try {
        const rows = await qry("local_item_locations", {
          select: "local_item_id",
          filters: `location=eq.${encodeURIComponent(loc)}`,
        });
        const others = (rows || []).map(r => r.local_item_id)
          .filter(id => id !== itemId);
        if (others.length > 0) {
          setConflict({ location: loc });
          return;
        }
      } catch {}
    }
    await performAdd(loc);
  };

  const handleRemove = async (rowId) => {
    setBusy(true);
    try {
      await remove(rowId);
      await refreshCached();
      await refreshList();
      reload?.();
    } catch {}
    setBusy(false);
  };

  const handleSetPrimary = async (rowId) => {
    setBusy(true);
    try {
      await setPrimary(rowId);
      await refreshCached();
      await refreshList();
      reload?.();
    } catch {}
    setBusy(false);
  };

  return (
    <div>
      <div className="text-[11px] font-bold text-stone-500 uppercase tracking-wide mb-1.5">{title}</div>
      <div className="border border-stone-200 rounded-xl bg-white p-2 space-y-2">
        {list.length === 0 ? (
          <div className="text-xs text-stone-400 px-1 py-1">None yet.</div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {list.map(l => (
              <div key={l.id}
                className={`flex items-center gap-1 pl-2.5 pr-1 py-1 rounded-full border text-sm ${
                  l.is_primary ? "bg-amber-100 border-amber-300 text-amber-900 font-bold" : "bg-stone-100 border-stone-200 text-stone-700"
                }`}>
                <button type="button" disabled={busy || l.is_primary}
                  onClick={() => handleSetPrimary(l.id)}
                  className="disabled:cursor-default">
                  {l.location}
                </button>
                <button type="button" disabled={busy}
                  onClick={() => handleRemove(l.id)}
                  className="w-6 h-6 flex items-center justify-center rounded-full text-stone-400 hover:text-red-600 hover:bg-white disabled:opacity-30">
                  ×
                </button>
              </div>
            ))}
          </div>
        )}

        <SearchSelect value="" displayValue=""
          fetchOptions={search}
          onSelect={(v) => handleAdd(v)}
          placeholder={isWh ? "Add warehouse location…" : "Add stock room location…"} />

        <div className="text-[10px] text-stone-400 px-1">
          Tap a chip to set as primary. × to remove.
        </div>
      </div>
      {isWh && (
        <LocationConflictModal
          open={!!conflict}
          location={conflict?.location}
          excludeItemId={itemId}
          onCancel={() => setConflict(null)}
          onConfirm={async () => {
            const loc = conflict?.location;
            setConflict(null);
            if (loc) await performAdd(loc);
          }} />
      )}
    </div>
  );
}

// ─── Photos tab ───────────────────────────────────────────────────────

function PhotosTab({ item, reload }) {
  const fileRef = useRef(null);
  const [photos, setPhotos] = useState(item.photos || []);
  const [defaultPhoto, setDefaultPhoto] = useState(item.default_photo || null);
  const [uploading, setUploading] = useState(false);
  const [lightbox, setLightbox] = useState(null);  // { index } | null
  const [editor, setEditor] = useState(null);      // { index, url } | null

  useEffect(() => {
    setPhotos(item.photos || []);
    setDefaultPhoto(item.default_photo || null);
  }, [item.id, item.photos, item.default_photo]);

  const persist = async (nextPhotos, nextDefault) => {
    await qry("local_items", {
      update: { photos: nextPhotos, default_photo: nextDefault },
      match: { id: item.id },
    });
    reload?.();
  };

  const handleSaveEdit = async (blob) => {
    if (!editor) return;
    const file = new File([blob], `edit-${Date.now()}.jpg`, { type: "image/jpeg" });
    const newUrl = await uploadPhoto(file, item.upc);
    const oldUrl = editor.url;
    const nextPhotos = photos.map(u => u === oldUrl ? newUrl : u);
    const nextDefault = defaultPhoto === oldUrl ? newUrl : defaultPhoto;
    setPhotos(nextPhotos);
    setDefaultPhoto(nextDefault);
    setEditor(null);
    setLightbox(null);
    await persist(nextPhotos, nextDefault);
  };

  const handleAdd = async (e) => {
    const files = Array.from(e.target.files || []);
    if (!files.length) return;
    setUploading(true);
    try {
      const urls = [];
      for (const f of files) {
        const u = await uploadPhoto(f, item.upc);
        urls.push(u);
      }
      const next = [...photos, ...urls];
      const nextDefault = defaultPhoto || next[0];
      setPhotos(next);
      setDefaultPhoto(nextDefault);
      await persist(next, nextDefault);
    } catch {}
    setUploading(false);
    e.target.value = "";
  };

  const handleRemove = async (url) => {
    const next = photos.filter(u => u !== url);
    const nextDefault = defaultPhoto === url ? (next[0] || null) : defaultPhoto;
    setPhotos(next);
    setDefaultPhoto(nextDefault);
    await persist(next, nextDefault);
  };

  const handleSetDefault = async (url) => {
    setDefaultPhoto(url);
    await persist(photos, url);
  };

  return (
    <div className="px-3 pt-3 space-y-3">
      <input ref={fileRef} type="file" accept="image/*" capture="environment" multiple
        className="hidden" onChange={handleAdd} />

      <div className="flex flex-wrap gap-2">
        {photos.map((url, i) => (
          <div key={url}
            className={`relative w-24 h-24 rounded-xl overflow-hidden border-2 ${
              defaultPhoto === url ? "border-amber-500" : "border-stone-200"
            }`}>
            <button type="button" onClick={() => setLightbox({ index: i })}
              className="absolute inset-0 w-full h-full">
              <img src={imgUrl(url, { width: 200 })} alt="" className="w-full h-full object-cover" />
            </button>
            {defaultPhoto === url && (
              <div className="absolute bottom-0 inset-x-0 bg-amber-500 text-white text-[9px] text-center font-bold py-0.5 pointer-events-none">DEFAULT</div>
            )}
            <button onClick={() => handleRemove(url)}
              className="absolute top-1 right-1 w-6 h-6 bg-black/70 text-white rounded-full text-xs flex items-center justify-center">×</button>
            {defaultPhoto !== url && (
              <button onClick={() => handleSetDefault(url)}
                className="absolute bottom-0 inset-x-0 bg-black/60 text-white text-[10px] font-semibold py-0.5 active:bg-black/80">
                Set default
              </button>
            )}
          </div>
        ))}
        <button type="button" onClick={() => fileRef.current?.click()}
          disabled={uploading}
          className="w-24 h-24 rounded-xl border-2 border-dashed border-stone-300 flex flex-col items-center justify-center text-stone-400 active:bg-stone-50 disabled:opacity-50">
          <span className="text-3xl leading-none">+</span>
          <span className="text-[10px] mt-1">{uploading ? "Uploading…" : "Photo"}</span>
        </button>
      </div>

      <PhotoLightbox
        open={!!lightbox}
        photos={photos}
        initialIndex={lightbox?.index ?? 0}
        onClose={() => setLightbox(null)}
        onEdit={(index, url) => setEditor({ index, url })} />
      <MobilePhotoEditor
        open={!!editor}
        src={editor?.url}
        onCancel={() => setEditor(null)}
        onSave={handleSaveEdit} />
    </div>
  );
}
