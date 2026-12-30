import { useState, useRef, useEffect, useCallback, useLayoutEffect } from "react";
import { qry, searchVendors, searchDepts, searchCategories, searchSubCategories, searchUnits, searchLocations, searchStockRoomLocations, uploadPhoto, addItemLocation, getItemLocations, removeItemLocation, addItemStoreLocation, getItemStoreLocations, removeItemStoreLocation, countItemOrderRefs, SB_URL, SB_KEY } from "../lib/hooks";
import { imgUrl } from "../lib/helpers";
import SearchSelect from "./SearchSelect";
const sbH = (schema = "posbe") => ({ apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Accept-Profile": schema, "Content-Profile": schema, "Content-Type": "application/json" });

const fmtDateTime = (iso) => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "—";
  return `${d.getMonth() + 1}/${d.getDate()}/${String(d.getFullYear()).slice(2)} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

async function checkUpcExists(upc) {
  if (!upc || upc.length < 3) return null;
  const res = await fetch(`${SB_URL}/rest/v1/v_items?UPC_TX=eq.${encodeURIComponent(upc)}&select=Item_ID,Name_TX,Mfg_Name,Size_TX,Price,Dept_Name,Category_Name&limit=1`, { headers: sbH() });
  if (!res.ok) return null;
  const data = await res.json();
  if (data.length > 0) return data[0];
  const lr = await fetch(`${SB_URL}/rest/v1/local_items?upc=eq.${encodeURIComponent(upc)}&active_yn=eq.Y&select=id,name,size,retail_price&limit=1`, { headers: sbH("public") });
  if (!lr.ok) return null;
  const ld = await lr.json();
  if (ld.length > 0) return { Item_ID: `local-${ld[0].id}`, Name_TX: ld[0].name, Size_TX: ld[0].size, Price: ld[0].retail_price };
  return null;
}


// ─── Normalize item data from different sources ───
function normalizeItem(item, vendorMap, deptMap, catMap) {
  if (!item) return {
    upc: "", mfg_id: "", mfg_name: "", name: "", size: "", expDate: null,
    dept_id: "", dept_name: "", category_id: "", category_name: "",
    sub_category_id: "", ref_unit_cd: "", price: "", cost: "", case_size: "",
    cases_on_hand: 0, warehouse_location: "", store_location: "", notes: "",
    product_type: "dry", localId: null, source: "new",
  };

  // Check if it's a POS v_items row (uppercase keys)
  if (item.Name_TX !== undefined) {
    return {
      upc: item.UPC_TX || "",
      mfg_id: item.Mfg_ID || "",
      mfg_name: item.Mfg_Name || (item.Mfg_ID ? vendorMap[item.Mfg_ID] : "") || "",
      name: item.Name_TX || "",
      size: item.Size_TX || "",
      expDate: item.Exp_Date || null,
      dept_id: item.Dept_ID || "",
      dept_name: item.Dept_Name || (item.Dept_ID ? deptMap[item.Dept_ID] : "") || "",
      category_id: item.Category_ID || "",
      category_name: item.Category_Name || (item.Category_ID ? catMap[item.Category_ID] : "") || "",
      price: item.Price || "",
      localId: item._localId || item.localId || null,
      source: item._source || "pos",
    };
  }

  // Check if it's a local_items row (lowercase keys)
  if (item.name !== undefined) {
    return {
      upc: item.upc || "",
      mfg_id: item.mfg_id || "",
      mfg_name: item._mfg_name || (item.mfg_id ? (vendorMap[item.mfg_id] || "") : ""),
      name: item.name || "",
      size: item.size || "",
      expDate: item.expiration_date || null,
      dept_id: item.dept_id || "",
      dept_name: item.dept_id ? (deptMap[item.dept_id] || "") : "",
      category_id: item.category_id || "",
      category_name: item.category_id ? (catMap[item.category_id] || "") : "",
      sub_category_id: item.sub_category_id || "",
      ref_unit_cd: item.ref_unit_cd || "",
      price: item.retail_price || "",
      cost: item.cost || "",
      case_size: item.case_size || "",
      cases_on_hand: item.cases_on_hand || 0,
      warehouse_location: item.warehouse_location || "",
      store_location: item.store_location || "",
      notes: item.notes || "",
      product_type: item.product_type || "dry",
      localId: item._localId || item.localId || item.id || null,
      source: "local",
    };
  }

  // Fallback — try the camelCase format from buildUnifiedItems
  return {
    upc: item.upc || "",
    mfg_id: item.mfgId || "",
    mfg_name: item.mfgId ? (vendorMap[item.mfgId] || "") : "",
    name: item.name || "",
    size: item.size || "",
    expDate: item.expDate || null,
    dept_id: item.deptId || "",
    dept_name: item.deptId ? (deptMap[item.deptId] || "") : "",
    category_id: item.catId || "",
    category_name: item.catId ? (catMap[item.catId] || "") : "",
    price: item.price || "",
    cost: item.cost || "",
    case_size: item.caseSize || "",
    cases_on_hand: item.casesLeft || 0,
    warehouse_location: item.warehouseLocation || "",
    store_location: item.storeLocation || "",
    notes: item.notes || "",
    localId: item.localId || null,
    source: item.source || "pos",
  };
}

export default function ItemModal({ item, categories, depts, vendors, units, onSave, onClose, onDelete, onPrev, onNext }) {
  const barcodeRef = useRef(null);
  const modalRef = useRef(null);
  // Horizontal bounds of the modal in viewport coords — used to pin the
  // prev/next arrows to the modal's edges without having them scroll
  // with the modal content. Updated on resize + whenever the modal's
  // size changes (e.g. content growth triggering a scrollbar).
  const [modalBounds, setModalBounds] = useState(null);
  useLayoutEffect(() => {
    if (!modalRef.current) return;
    const update = () => {
      const r = modalRef.current?.getBoundingClientRect();
      if (r) setModalBounds({ left: r.left, right: r.right });
    };
    update();
    window.addEventListener("resize", update);
    const ro = new ResizeObserver(update);
    ro.observe(modalRef.current);
    return () => { window.removeEventListener("resize", update); ro.disconnect(); };
  }, []);

  const vendorMap = Object.fromEntries((vendors || []).map(v => [v.Vendor_ID, v.Vendor_Name_TX]));
  const deptMap = Object.fromEntries((depts || []).map(d => [d.Dept_ID, d.Name_TX]));
  const catMap = Object.fromEntries((categories || []).map(c => [c.Category_ID, c.Name_TX]));
  const unitMap = Object.fromEntries((units || []).map(u => [String(u.Unit_ID), u.Unit_Name_TX]));

  const normalized = normalizeItem(item, vendorMap, deptMap, catMap);
  const isEdit = !!item && !!normalized.localId;

  const [f, setF] = useState({
    upc: normalized.upc,
    mfg_id: normalized.mfg_id,
    mfg_name: normalized.mfg_name,
    name: normalized.name,
    size: normalized.size,
    unit_cd: normalized.ref_unit_cd || "",
    unit_name: normalized.ref_unit_cd ? (unitMap[String(normalized.ref_unit_cd)] || "") : "",
    expiration_date: normalized.expDate ? new Date(normalized.expDate).toISOString().slice(0, 10) : "",
    dept_id: normalized.dept_id,
    dept_name: normalized.dept_name,
    category_id: normalized.category_id,
    category_name: normalized.category_name,
    sub_category_id: normalized.sub_category_id || "",
    sub_category_name: "",
    retail_price: normalized.price,
    case_cost: normalized.cost && normalized.case_size ? (parseFloat(normalized.cost) * parseInt(normalized.case_size)).toFixed(2) : (normalized.cost || ""),
    case_size: normalized.case_size || "",
    cases_on_hand: normalized.cases_on_hand || 0,
    warehouse_location: normalized.warehouse_location || "",
    store_location: normalized.store_location || "",
    notes: normalized.notes || "",
    product_type: normalized.product_type || "dry",
    wholesale_markup_pct: item?.wholesale_markup_pct != null ? String(item.wholesale_markup_pct) : "",
    wholesale_case_price: item?.wholesale_case_price != null ? String(item.wholesale_case_price) : "",
    wholesale_unit_price: item?.wholesale_unit_price != null ? String(item.wholesale_unit_price) : "",
  });

  // Photos
  const [photos, setPhotos] = useState(item?.photos || []);
  const [defaultPhoto, setDefaultPhoto] = useState(item?.default_photo || null);
  const [newPhotos, setNewPhotos] = useState([]); // [{ file, preview }]
  const photoInputRef2 = useRef(null);
  const [lightbox, setLightbox] = useState(null); // { idx }
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const panRef = useRef(null);
  // Photo editing state — always-visible controls in the lightbox
  const [editRot, setEditRot] = useState(0);        // 0/90/180/270
  const [editStraight, setEditStraight] = useState(0);
  const [editCrop, setEditCrop] = useState(null);   // { x,y,w,h } 0..1 fractions of displayed img
  const [editCropActive, setEditCropActive] = useState(false);
  const [editSaving, setEditSaving] = useState(false);
  const editDirty = editRot !== 0 || editStraight !== 0 || !!editCrop;
  const imgElRef = useRef(null);

  // Reset edits when navigating to a different photo or closing.
  useEffect(() => {
    setEditRot(0); setEditStraight(0); setEditCrop(null); setEditCropActive(false);
    setZoom(1); setPan({ x: 0, y: 0 });
  }, [lightbox?.idx]);

  // Commit pending rotate / straighten / crop edits: render to canvas at
  // full source resolution, upload the new JPEG, swap the URL in place.
  const saveLightboxEdits = async () => {
    if (!lightbox || editSaving) return;
    const url = photos[lightbox.idx];
    if (!url) return;
    setEditSaving(true);
    try {
      // Fetch the image fresh via fetch() to guarantee CORS-clean bytes.
      // Using the <img> ref directly can hit a browser cache entry that
      // was loaded without CORS headers, which taints the canvas and
      // makes toBlob return null.
      const res = await fetch(url, { mode: "cors", cache: "reload" });
      if (!res.ok) throw new Error(`Image fetch failed: ${res.status}`);
      const blobIn = await res.blob();
      const bitmap = await createImageBitmap(blobIn);
      const naturalWidth = bitmap.width;
      const naturalHeight = bitmap.height;

      const rot = ((editRot % 360) + 360) % 360;
      const swap = rot === 90 || rot === 270;
      const fullW = swap ? naturalHeight : naturalWidth;
      const fullH = swap ? naturalWidth  : naturalHeight;

      const outCanvas = document.createElement("canvas");
      outCanvas.width  = fullW;
      outCanvas.height = fullH;
      const ctx = outCanvas.getContext("2d");
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, fullW, fullH);
      ctx.save();
      ctx.translate(fullW / 2, fullH / 2);
      ctx.rotate(((editRot + editStraight) * Math.PI) / 180);
      ctx.drawImage(bitmap, -naturalWidth / 2, -naturalHeight / 2);
      ctx.restore();
      bitmap.close?.();

      let finalCanvas = outCanvas;
      if (editCrop && editCrop.w > 0 && editCrop.h > 0) {
        const sx = Math.round(editCrop.x * fullW);
        const sy = Math.round(editCrop.y * fullH);
        const sw = Math.max(1, Math.round(editCrop.w * fullW));
        const sh = Math.max(1, Math.round(editCrop.h * fullH));
        const c = document.createElement("canvas");
        c.width = sw; c.height = sh;
        c.getContext("2d").drawImage(outCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        finalCanvas = c;
      }

      const blob = await new Promise(res => finalCanvas.toBlob(b => res(b), "image/jpeg", 0.88));
      if (!blob) throw new Error("Could not encode image — browser blocked canvas read (likely a CORS issue on the source image)");
      const file = new File([blob], `edit-${Date.now()}.jpg`, { type: "image/jpeg" });
      const newUrl = await uploadPhoto(file, normalized.upc || "item");

      // Replace the edited URL in place; also move default_photo if the
      // edited one was the primary.
      const nextPhotos = photos.includes(url)
        ? photos.map(u => u === url ? newUrl : u)
        : [...photos, newUrl];
      const nextDefault = defaultPhoto === url ? newUrl : (defaultPhoto || newUrl);

      if (!isEdit || !normalized.localId) {
        throw new Error("Can't save: this item doesn't exist yet. Save the new item first.");
      }

      const result = await qry("local_items", {
        update: { photos: nextPhotos, default_photo: nextDefault, updated_at: new Date().toISOString() },
        match: { id: normalized.localId },
      });
      // Prefer: return=representation (set in hooks.sbH) — expect an
      // array back. Empty = row didn't match, surface it loudly.
      if (Array.isArray(result) && result.length === 0) {
        throw new Error(`No row updated (id=${normalized.localId}). Changes were not saved.`);
      }

      // Fully decode the new image at the exact URL the <img> will use
      // before swapping state. Combined with a key={url} on the img so
      // React mounts a fresh element rather than reusing the old one,
      // this eliminates any flash of old-image-with-reset-transform.
      try {
        const preload = new Image();
        preload.src = imgUrl(newUrl, { width: 1600 });
        if (preload.decode) {
          await preload.decode();
        } else {
          await new Promise((res) => { preload.onload = res; preload.onerror = res; });
        }
      } catch { /* decode can throw on error; proceed anyway */ }

      setPhotos(nextPhotos);
      setDefaultPhoto(nextDefault);
      setEditRot(0); setEditStraight(0); setEditCrop(null); setEditCropActive(false);
    } catch (err) {
      console.error("Lightbox save failed:", err);
      alert("Could not save edits: " + err.message);
    }
    setEditSaving(false);
  };

  const handlePhotoUpload = (e) => {
    const files = Array.from(e.target.files || []);
    const added = files.map(f => ({ file: f, preview: URL.createObjectURL(f) }));
    setNewPhotos(prev => [...prev, ...added]);
    e.target.value = "";
  };

  // Hard-delete a photo: confirm, remove the file from Supabase Storage,
  // drop it from local_items.photos (and demote default if needed), then
  // update local component state so the UI reflects it immediately.
  const removeExistingPhoto = async (url) => {
    if (!confirm("Delete this photo? This will permanently remove the file and can't be undone.")) return;

    try {
      // Pull the storage path out of the public URL:
      //   .../storage/v1/object/public/product-photos/<path>
      const marker = "/storage/v1/object/public/product-photos/";
      const idx = url.indexOf(marker);
      if (idx >= 0) {
        const path = url.slice(idx + marker.length).split("?")[0];
        await fetch(`${SB_URL}/storage/v1/object/product-photos/${path}`, {
          method: "DELETE",
          headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` },
        });
      }

      const nextPhotos = photos.filter(u => u !== url);
      const nextDefault = defaultPhoto === url ? (nextPhotos[0] || null) : defaultPhoto;

      if (isEdit && normalized.localId) {
        await qry("local_items", {
          update: { photos: nextPhotos, default_photo: nextDefault, updated_at: new Date().toISOString() },
          match: { id: normalized.localId },
        });
      }

      setPhotos(nextPhotos);
      setDefaultPhoto(nextDefault);
    } catch (err) {
      alert("Could not delete photo: " + err.message);
    }
  };

  const removeNewPhoto = (idx) => {
    setNewPhotos(prev => {
      URL.revokeObjectURL(prev[idx].preview);
      return prev.filter((_, i) => i !== idx);
    });
  };

  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [upcChecking, setUpcChecking] = useState(false);
  const [upcMatch, setUpcMatch] = useState(null);
  const [upcChecked, setUpcChecked] = useState(isEdit);
  const [upcTimer, setUpcTimer] = useState(null);
  const [noBarcode, setNoBarcode] = useState(false);
  // Draft locations for new-item creation (LocationsManager only works for existing rows).
  const [draftLocations, setDraftLocations] = useState([""]);
  const [draftStoreLocations, setDraftStoreLocations] = useState([""]);

  useEffect(() => {
    if (!isEdit && barcodeRef.current) setTimeout(() => barcodeRef.current?.focus(), 100);
  }, [isEdit]);

  // Re-sync form state when the modal navigates to a different item via
  // the prev/next arrows. useState only captures the initial prop, so
  // without this the form keeps showing the previous item's data.
  useEffect(() => {
    setF({
      upc: normalized.upc,
      mfg_id: normalized.mfg_id,
      mfg_name: normalized.mfg_name,
      name: normalized.name,
      size: normalized.size,
      unit_cd: normalized.ref_unit_cd || "",
      unit_name: normalized.ref_unit_cd ? (unitMap[String(normalized.ref_unit_cd)] || "") : "",
      expiration_date: normalized.expDate ? new Date(normalized.expDate).toISOString().slice(0, 10) : "",
      dept_id: normalized.dept_id,
      dept_name: normalized.dept_name,
      category_id: normalized.category_id,
      category_name: normalized.category_name,
      sub_category_id: normalized.sub_category_id || "",
      sub_category_name: "",
      retail_price: normalized.price,
      case_cost: normalized.cost && normalized.case_size ? (parseFloat(normalized.cost) * parseInt(normalized.case_size)).toFixed(2) : (normalized.cost || ""),
      case_size: normalized.case_size || "",
      cases_on_hand: normalized.cases_on_hand || 0,
      warehouse_location: normalized.warehouse_location || "",
      store_location: normalized.store_location || "",
      notes: normalized.notes || "",
      product_type: normalized.product_type || "dry",
      wholesale_markup_pct: item?.wholesale_markup_pct != null ? String(item.wholesale_markup_pct) : "",
      wholesale_case_price: item?.wholesale_case_price != null ? String(item.wholesale_case_price) : "",
      wholesale_unit_price: item?.wholesale_unit_price != null ? String(item.wholesale_unit_price) : "",
    });
    setPhotos(item?.photos || []);
    setDefaultPhoto(item?.default_photo || null);
    setNewPhotos([]);
    setUpcMatch(null);
    setUpcChecked(!!item && !!normalized.localId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  // Arrow keys navigate between items when the modal is open. Skip while
  // the user is typing in a form field so we don't hijack cursor moves.
  useEffect(() => {
    if (!onPrev && !onNext) return;
    const onKey = (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowLeft"  && onPrev) { e.preventDefault(); onPrev(); }
      if (e.key === "ArrowRight" && onNext) { e.preventDefault(); onNext(); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onPrev, onNext]);

  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));

  // Currency fields normalize to N decimal places on blur (empty stays empty).
  const formatOnBlur = (k, decimals = 2) => (e) => {
    const raw = e.target.value;
    if (raw === "" || raw == null) return;
    const n = Number(raw);
    if (!Number.isFinite(n)) return;
    setF(prev => ({ ...prev, [k]: n.toFixed(decimals) }));
  };

  // ─── Wholesale pricing: 3-way bidirectional bind ─────────────────────
  // markup% × case_cost → case_price → unit_price (via case_size)
  //
  // Whichever field the user typed is preserved as authoritative; the other
  // two are recomputed. If case_cost or case_size are missing we still bind
  // whatever pair we can (e.g. case↔unit price via case_size, without markup).
  const recalcWholesale = (source, rawValue) => {
    const raw = String(rawValue ?? "").trim();
    const num = raw === "" ? null : Number(raw);
    const caseCost = parseFloat(f.case_cost);         // per-case cost (dollars)
    const caseSize = parseInt(f.case_size);           // units per case
    const hasCost  = Number.isFinite(caseCost) && caseCost > 0;
    const hasSize  = Number.isFinite(caseSize) && caseSize > 0;

    // Start with the current values; overwrite based on source of truth.
    const next = {
      wholesale_markup_pct: f.wholesale_markup_pct,
      wholesale_case_price: f.wholesale_case_price,
      wholesale_unit_price: f.wholesale_unit_price,
    };
    next[source] = raw;

    if (num == null || !Number.isFinite(num)) {
      // Field was cleared — clear the derived fields too so we don't
      // leave stale computed values lying around.
      if (source === "wholesale_markup_pct") {
        // If markup cleared, we no longer know what case/unit price should be
        // from cost alone. Only clear derived if they had been computed from markup.
      }
      setF(prev => ({ ...prev, ...next }));
      return;
    }

    let casePrice = null;
    let unitPrice = null;
    let markupPct = null;

    if (source === "wholesale_markup_pct") {
      markupPct = num;
      if (hasCost) casePrice = caseCost * (1 + num / 100);
      if (casePrice != null && hasSize) unitPrice = casePrice / caseSize;
    } else if (source === "wholesale_case_price") {
      casePrice = num;
      if (hasCost && caseCost > 0) markupPct = ((num - caseCost) / caseCost) * 100;
      if (hasSize) unitPrice = num / caseSize;
    } else if (source === "wholesale_unit_price") {
      unitPrice = num;
      if (hasSize) casePrice = num * caseSize;
      if (casePrice != null && hasCost && caseCost > 0) markupPct = ((casePrice - caseCost) / caseCost) * 100;
    }

    if (source !== "wholesale_markup_pct" && markupPct != null) next.wholesale_markup_pct = markupPct.toFixed(2);
    if (source !== "wholesale_case_price" && casePrice != null) next.wholesale_case_price = casePrice.toFixed(2);
    if (source !== "wholesale_unit_price" && unitPrice != null) next.wholesale_unit_price = unitPrice.toFixed(4);

    setF(prev => ({ ...prev, ...next }));
  };

  const handleUpcChange = (val) => {
    set("upc", val);
    setUpcMatch(null);
    setUpcChecked(false);
    if (upcTimer) clearTimeout(upcTimer);
    if (val.length >= 6) {
      setUpcChecking(true);
      const t = setTimeout(async () => {
        const match = await checkUpcExists(val);
        // Don't flag as duplicate if editing the same item
        if (match && isEdit && String(match.Item_ID) === String(normalized.localId)) {
          setUpcMatch(null);
        } else {
          setUpcMatch(match);
        }
        setUpcChecked(true);
        setUpcChecking(false);
      }, 500);
      setUpcTimer(t);
    } else {
      setUpcChecking(false);
    }
  };

  const handleUpcKeyDown = (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (upcTimer) clearTimeout(upcTimer);
      if (f.upc.length >= 6) {
        setUpcChecking(true);
        checkUpcExists(f.upc).then(match => {
          if (match && isEdit && String(match.Item_ID) === String(normalized.localId)) setUpcMatch(null);
          else setUpcMatch(match);
          setUpcChecked(true);
          setUpcChecking(false);
          if (!match) document.getElementById("field-mfg")?.focus();
        });
      }
    }
  };

  const canSave = f.name.trim() && (noBarcode || (f.upc.trim() && !upcMatch));

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      // Upload any new photos
      let allPhotos = [...photos];
      if (newPhotos.length > 0) {
        for (const p of newPhotos) {
          const url = await uploadPhoto(p.file, f.upc.trim());
          allPhotos.push(url);
        }
      }
      const defPhoto = defaultPhoto && allPhotos.includes(defaultPhoto) ? defaultPhoto : (allPhotos[0] || null);

      // In create mode, the primary warehouse_location is the first non-empty draft location.
      const trimmedDrafts = isEdit ? [] : draftLocations.map(s => s.trim()).filter(Boolean);
      const primaryLocation = isEdit ? (f.warehouse_location.trim() || null) : (trimmedDrafts[0] || null);
      const trimmedStoreDrafts = isEdit ? [] : draftStoreLocations.map(s => s.trim()).filter(Boolean);
      const primaryStoreLocation = isEdit ? (f.store_location.trim() || null) : (trimmedStoreDrafts[0] || null);

      const payload = {
        upc: noBarcode ? null : (f.upc.trim() || null),
        mfg_id: f.mfg_id ? parseInt(f.mfg_id) : null,
        name: f.name.trim(),
        size: f.size.trim() || null,
        ref_unit_cd: f.unit_cd ? parseInt(f.unit_cd) : null,
        expiration_date: f.expiration_date || null,
        dept_id: f.dept_id ? parseInt(f.dept_id) : null,
        category_id: f.category_id ? parseInt(f.category_id) : null,
        sub_category_id: f.sub_category_id ? parseInt(f.sub_category_id) : null,
        retail_price: f.retail_price ? parseFloat(f.retail_price) : null,
        cost: f.case_cost && f.case_size ? parseFloat((parseFloat(f.case_cost) / parseInt(f.case_size)).toFixed(2)) : null,
        case_size: f.case_size ? parseInt(f.case_size) : null,
        cases_on_hand: parseInt(f.cases_on_hand) || 0,
        warehouse_location: primaryLocation,
        store_location: primaryStoreLocation,
        notes: f.notes.trim() || null,
        product_type: f.product_type || "dry",
        wholesale_markup_pct: f.wholesale_markup_pct !== "" ? parseFloat(f.wholesale_markup_pct) : null,
        wholesale_case_price: f.wholesale_case_price !== "" ? parseFloat(f.wholesale_case_price) : null,
        wholesale_unit_price: f.wholesale_unit_price !== "" ? parseFloat(f.wholesale_unit_price) : null,
        photos: allPhotos,
        default_photo: defPhoto,
        updated_at: new Date().toISOString(),
      };
      let savedRow = null;
      if (isEdit && normalized.localId) {
        const rows = await qry("local_items", { schema: "public", update: payload, match: { id: normalized.localId } });
        savedRow = Array.isArray(rows) ? rows[0] : rows;
      } else {
        // No-barcode items can never go to StoreLIVE (POSBe needs a UPC). Mark them
        // local_only so they don't appear in the sync queue.
        payload.sync_status = noBarcode ? "local_only" : "local";
        payload.from_posbe = false;
        payload.created_by = "Store";
        const [created] = await qry("local_items", { schema: "public", insert: payload });
        savedRow = created;
        // Persist any additional locations beyond the primary
        if (created?.id && trimmedDrafts.length) {
          for (let i = 0; i < trimmedDrafts.length; i++) {
            try { await addItemLocation(created.id, trimmedDrafts[i], i === 0, i); } catch { /* dup */ }
          }
        }
        if (created?.id && trimmedStoreDrafts.length) {
          for (let i = 0; i < trimmedStoreDrafts.length; i++) {
            try { await addItemStoreLocation(created.id, trimmedStoreDrafts[i], i === 0, i); } catch { /* dup */ }
          }
        }
      }
      // Pass the fresh row + edit flag back to the parent. For edits we
      // want to stay in the modal (so arrow nav can keep flowing); for
      // creates we close out.
      onSave({ item: savedRow, keepOpen: isEdit });
      if (isEdit) {
        setSavedToast(true);
        setTimeout(() => setSavedToast(false), 1500);
      }
    } catch (err) { alert("Error: " + err.message); }
    setSaving(false);
  };

  // Smart delete: no order history → permanent delete; any history → archive.
  const handleDelete = async () => {
    if (!isEdit || !normalized.localId) return;
    setDeleting(true);
    let refs;
    try { refs = await countItemOrderRefs(normalized.localId); }
    catch { refs = { store_order_items: 0, wholesale_order_items: 0 }; }
    const total = (refs.store_order_items || 0) + (refs.wholesale_order_items || 0);

    if (total === 0) {
      if (!confirm(`Delete "${f.name || f.upc}"?\n\nThis item has never been on any store list or wholesale order, so it will be permanently deleted.`)) {
        setDeleting(false);
        return;
      }
      try {
        await qry("local_item_locations", { schema: "public", del: true, match: { local_item_id: normalized.localId } });
        await qry("local_items",          { schema: "public", del: true, match: { id: normalized.localId } });
        onDelete?.(normalized.localId);
      } catch (err) {
        alert("Delete failed: " + err.message);
        setDeleting(false);
      }
    } else {
      const parts = [];
      if (refs.store_order_items)     parts.push(`${refs.store_order_items} store list line(s)`);
      if (refs.wholesale_order_items) parts.push(`${refs.wholesale_order_items} wholesale order line(s)`);
      if (!confirm(
        `Archive "${f.name || f.upc}"?\n\n` +
        `This item is on ${parts.join(" + ")}, so it will be moved to Archive rather than deleted (keeps history intact). You can restore or hard-delete it from the Archive page later.`
      )) { setDeleting(false); return; }
      try {
        await qry("local_items", {
          schema: "public",
          update: { active_yn: "N", archived_at: new Date().toISOString(), updated_at: new Date().toISOString() },
          match: { id: normalized.localId },
        });
        onDelete?.(normalized.localId);
      } catch (err) {
        alert("Archive failed: " + err.message);
        setDeleting(false);
      }
    }
  };

  const ic = "w-full px-3 py-2 border border-stone-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-amber-500 focus:border-transparent";
  const lc = "block text-xs font-semibold text-stone-500 uppercase tracking-wide mb-1";

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-start justify-center pt-6 px-4 overflow-y-auto">
      {savedToast && (
        <div className="fixed top-6 left-1/2 -translate-x-1/2 z-[70] bg-green-600 text-white px-5 py-2.5 rounded-lg shadow-lg text-sm font-bold flex items-center gap-2">
          <span>✓</span><span>Saved</span>
        </div>
      )}
      {/* Prev / next item nav. position:fixed pinned to the viewport,
          with horizontal position measured directly off the modal ref so
          scrollbar offset doesn't throw off the alignment. Arrows stay
          put as the modal scrolls. Keyboard (← / →) also works. */}
      {onPrev && modalBounds && (
        <button type="button" onClick={onPrev}
          aria-label="Previous item"
          title="Previous item (←)"
          className="hidden md:flex fixed top-1/2 -translate-y-1/2 z-[60] w-9 h-14 items-center justify-center rounded-lg bg-stone-900/70 hover:bg-stone-900/90 text-white/90 hover:text-white backdrop-blur-sm transition-colors"
          style={{ left: `${modalBounds.left - 48}px` }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="15 18 9 12 15 6" />
          </svg>
        </button>
      )}
      {onNext && modalBounds && (
        <button type="button" onClick={onNext}
          aria-label="Next item"
          title="Next item (→)"
          className="hidden md:flex fixed top-1/2 -translate-y-1/2 z-[60] w-9 h-14 items-center justify-center rounded-lg bg-stone-900/70 hover:bg-stone-900/90 text-white/90 hover:text-white backdrop-blur-sm transition-colors"
          style={{ left: `${modalBounds.right + 12}px` }}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="9 18 15 12 9 6" />
          </svg>
        </button>
      )}

      <div ref={modalRef} className="bg-white rounded-xl shadow-2xl w-full max-w-2xl mb-8">
        <div className="flex items-center justify-between px-5 py-4 border-b border-stone-200 gap-3">
          <div className="min-w-0 flex items-baseline gap-3">
            <h2 className="text-lg font-bold text-stone-800 shrink-0">{isEdit ? "Edit Item" : "Add New Item"}</h2>
            {isEdit && (item?.created_at || item?.updated_at) && (
              <div className="text-[11px] text-stone-400 flex items-center gap-3 flex-wrap">
                {item.created_at && (
                  <span>Created <span className="text-stone-600 font-medium">{fmtDateTime(item.created_at)}</span></span>
                )}
                {item.updated_at && (
                  <span>Modified <span className="text-stone-600 font-medium">{fmtDateTime(item.updated_at)}</span></span>
                )}
              </div>
            )}
          </div>
          <button onClick={onClose} className="shrink-0 text-stone-400 hover:text-stone-600 text-2xl leading-none">&times;</button>
        </div>

        <div className="p-5 space-y-0">
          {/* ─── BARCODE ─── */}
          <div className="pb-4">
            <div className="flex items-center justify-between mb-1">
              <label className={`${lc} mb-0`}>
                Barcode / UPC {!noBarcode && "*"}
                {upcChecking && <span className="ml-2 text-stone-400 font-normal normal-case">checking...</span>}
              </label>
              {!isEdit && (
                <label className="flex items-center gap-1.5 text-[11px] text-stone-600 cursor-pointer select-none">
                  <input type="checkbox" checked={noBarcode}
                    onChange={e => { setNoBarcode(e.target.checked); if (e.target.checked) { setUpcMatch(null); setUpcChecked(false); } }}
                    className="w-3.5 h-3.5 accent-amber-600" />
                  No barcode
                </label>
              )}
            </div>
            <input ref={barcodeRef} disabled={noBarcode}
              className={`${ic} text-lg font-mono tracking-wider ${noBarcode ? "bg-stone-100 text-stone-400" : ""} ${upcMatch ? "border-red-400 bg-red-50" : upcChecked && !upcMatch && f.upc.length >= 6 ? "border-green-400 bg-green-50" : ""}`}
              value={noBarcode ? "" : f.upc} onChange={e => handleUpcChange(e.target.value)} onKeyDown={handleUpcKeyDown}
              placeholder={noBarcode ? "Not used — item has no barcode" : "Scan or type barcode..."}
              autoFocus={!isEdit && !noBarcode} />
            {!noBarcode && upcMatch && (
              <div className="mt-2 p-3 bg-red-50 border border-red-200 rounded-lg">
                <div className="text-sm font-bold text-red-700 mb-1">This barcode already exists!</div>
                <div className="text-xs text-red-600 space-y-0.5">
                  <div><span className="font-semibold">Item:</span> {upcMatch.Name_TX}</div>
                  {upcMatch.Mfg_Name && <div><span className="font-semibold">Mfg:</span> {upcMatch.Mfg_Name}</div>}
                  {upcMatch.Size_TX && <div><span className="font-semibold">Size:</span> {upcMatch.Size_TX}</div>}
                  {upcMatch.Price && <div><span className="font-semibold">Price:</span> ${parseFloat(upcMatch.Price).toFixed(2)}</div>}
                  {upcMatch.Dept_Name && <div><span className="font-semibold">Dept:</span> {upcMatch.Dept_Name} › {upcMatch.Category_Name}</div>}
                </div>
              </div>
            )}
            {/* Always-rendered status line so the Product Photos section
                below doesn't shift when the status appears/disappears. */}
            <div className="mt-1 text-xs font-medium h-4">
              {!noBarcode && upcChecked && !upcMatch && f.upc.length >= 6 && (
                <span className="text-green-600">Barcode is available</span>
              )}
            </div>
          </div>

          {/* ─── PHOTOS ─── */}
          <div className="border-t border-stone-200 pt-4 pb-4">
            <div className="text-[10px] font-bold text-white uppercase tracking-wider mb-3 bg-stone-600 -mx-5 px-5 py-1.5">Product Photos</div>
            <div className="flex gap-2 flex-wrap">
              {photos.map((url, i) => (
                <div key={url} className={`relative w-20 h-20 rounded-lg overflow-hidden border-2 cursor-pointer transition-colors ${defaultPhoto === url ? "border-amber-500" : "border-stone-200 hover:border-stone-300"}`}
                  onClick={() => { setLightbox({ idx: i }); setZoom(1); setPan({ x: 0, y: 0 }); }}
                  onDoubleClick={(e) => { e.stopPropagation(); setDefaultPhoto(url); }}
                  title="Click to view, double-click to set as default">
                  <img src={imgUrl(url, { width: 200 })} alt="" loading="lazy" className="w-full h-full object-cover" />
                  {defaultPhoto === url && (
                    <div className="absolute bottom-0 inset-x-0 bg-amber-500 text-white text-[9px] text-center font-bold py-0.5">DEFAULT</div>
                  )}
                  <button onClick={e => { e.stopPropagation(); removeExistingPhoto(url); }}
                    aria-label="Delete photo"
                    className="absolute top-0.5 right-0.5 w-5 h-5 bg-black/60 text-white rounded-full flex items-center justify-center hover:bg-red-600">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                      <line x1="6" y1="6" x2="18" y2="18" />
                      <line x1="18" y1="6" x2="6" y2="18" />
                    </svg>
                  </button>
                </div>
              ))}
              {newPhotos.map((p, i) => (
                <div key={i} className="relative w-20 h-20 rounded-lg overflow-hidden border-2 border-blue-300">
                  <img src={p.preview} alt="" className="w-full h-full object-cover" />
                  <div className="absolute bottom-0 inset-x-0 bg-blue-500 text-white text-[9px] text-center font-bold py-0.5">NEW</div>
                  <button onClick={() => removeNewPhoto(i)}
                    aria-label="Remove photo"
                    className="absolute top-0.5 right-0.5 w-5 h-5 bg-black/60 text-white rounded-full flex items-center justify-center hover:bg-red-600">
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
                      <line x1="6" y1="6" x2="18" y2="18" />
                      <line x1="18" y1="6" x2="6" y2="18" />
                    </svg>
                  </button>
                </div>
              ))}
              <button onClick={() => photoInputRef2.current?.click()}
                className="w-20 h-20 rounded-lg border-2 border-dashed border-stone-300 flex flex-col items-center justify-center text-stone-400 hover:border-amber-400 hover:text-amber-500 transition-colors">
                <span className="text-2xl leading-none">+</span>
                <span className="text-[10px] mt-0.5">Photo</span>
              </button>
            </div>
            <input ref={photoInputRef2} type="file" accept="image/*" capture="environment" multiple className="hidden" onChange={handlePhotoUpload} />
            {/* Reserve the line so switching from empty to populated
                doesn't shove the rest of the modal down. */}
            <p className={`text-xs mt-2 ${photos.length === 0 && newPhotos.length === 0 ? "text-stone-400" : "text-stone-300"}`}>
              {photos.length === 0 && newPhotos.length === 0
                ? "No photos yet. Click + to add."
                : `${photos.length + newPhotos.length} photo${photos.length + newPhotos.length === 1 ? "" : "s"}. Double-click a photo to set as default.`}
            </p>
          </div>

          {/* ─── PRODUCT INFO ─── */}
          <div className="border-t border-stone-200 pt-4 pb-4">
            <div className="text-[10px] font-bold text-white uppercase tracking-wider mb-3 bg-stone-600 -mx-5 px-5 py-1.5">Product Info</div>
            <div className="grid grid-cols-[200px_1fr] gap-3 mb-3">
              <div>
                <label className={lc}>Manufacturer</label>
                <SearchSelect id="field-mfg" value={f.mfg_id} displayValue={f.mfg_name}
                  fetchOptions={searchVendors}
                  onSelect={(val, label) => { set("mfg_id", val || ""); set("mfg_name", label || ""); }}
                  placeholder="Type to search..." />
              </div>
              <div>
                <label className={lc}>Item Name *</label>
                <input className={ic} value={f.name} onChange={e => set("name", e.target.value)} placeholder="e.g., Classic Roast Coffee" />
              </div>
            </div>
            <div className="flex gap-3">
              <div style={{ width: Math.max(60, Math.min(120, (f.size?.toString().length || 3) * 14 + 30)) }}>
                <label className={lc}>Size</label><input className={ic} value={f.size} onChange={e => set("size", e.target.value)} placeholder="e.g., 30.5" />
              </div>
              <div style={{ width: Math.max(80, Math.min(150, (f.unit_name?.length || 8) * 9 + 30)) }}>
                <label className={lc}>Unit</label>
                <SearchSelect value={f.unit_cd} displayValue={f.unit_name}
                  fetchOptions={searchUnits}
                  onSelect={(val, label) => { set("unit_cd", val || ""); set("unit_name", label || ""); }}
                  placeholder="Type to search..." />
              </div>
              <div className="w-[170px] shrink-0">
                <label className={lc}>Expiration Date</label><input type="date" className={ic} value={f.expiration_date} onChange={e => set("expiration_date", e.target.value)} />
              </div>
              <div className="w-[130px] shrink-0">
                <label className={lc}>Type</label>
                <select className={ic} value={f.product_type} onChange={e => set("product_type", e.target.value)}>
                  <option value="dry">Dry</option>
                  <option value="cooler">Cooler</option>
                  <option value="freezer">Freezer</option>
                </select>
              </div>
              <div className="flex-1" />
            </div>
          </div>

          {/* ─── STORE SORTING ─── */}
          <div className="border-t border-stone-200 pt-4 pb-4">
            <div className="text-[10px] font-bold text-white uppercase tracking-wider mb-3 bg-stone-600 -mx-5 px-5 py-1.5">Store Sorting</div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className={lc}>Department</label>
                <SearchSelect value={f.dept_id} displayValue={f.dept_name}
                  fetchOptions={searchDepts}
                  onSelect={(val, label) => { set("dept_id", val || ""); set("dept_name", label || ""); set("category_id", ""); set("category_name", ""); set("sub_category_id", ""); set("sub_category_name", ""); }}
                  placeholder="Type to search..." />
              </div>
              <div>
                <label className={lc}>Category</label>
                <SearchSelect key={`cat-${f.dept_id}`} value={f.category_id} displayValue={f.category_name}
                  fetchOptions={(typed) => searchCategories(typed, f.dept_id)}
                  onSelect={(val, label) => { set("category_id", val || ""); set("category_name", label || ""); set("sub_category_id", ""); set("sub_category_name", ""); }}
                  placeholder={f.dept_id ? "Type to search..." : "Select dept first"} />
              </div>
              <div>
                <label className={lc}>Sub-Category</label>
                <SearchSelect key={`sub-${f.category_id}`} value={f.sub_category_id} displayValue={f.sub_category_name}
                  fetchOptions={(typed) => searchSubCategories(typed, f.category_id)}
                  onSelect={(val, label) => { set("sub_category_id", val || ""); set("sub_category_name", label || ""); }}
                  placeholder={f.category_id ? "Type to search..." : "Select category first"} />
              </div>
            </div>
          </div>

          {/* ─── PRICING & COST ─── */}
          <div className="border-t border-stone-200 pt-4 pb-4">
            <div className="text-[10px] font-bold text-white uppercase tracking-wider mb-3 bg-stone-600 -mx-5 px-5 py-1.5">Pricing &amp; Cost</div>
            <div className="grid grid-cols-4 gap-3">
              <div><label className={lc}>Retail Price</label><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">$</span>
                <input type="number" step="0.01" className={`${ic} pl-7`} value={f.retail_price}
                  onChange={e => set("retail_price", e.target.value)}
                  onBlur={formatOnBlur("retail_price")} placeholder="0.00" /></div></div>
              <div><label className={lc}>Cost Per Case</label><div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">$</span>
                <input type="number" step="0.01" className={`${ic} pl-7`} value={f.case_cost}
                  onChange={e => set("case_cost", e.target.value)}
                  onBlur={formatOnBlur("case_cost")} placeholder="0.00" /></div></div>
              <div><label className={lc}>Units Per Case</label><input type="number" className={ic} value={f.case_size} onChange={e => set("case_size", e.target.value)} placeholder="12" /></div>
              <div><label className={lc}>Unit Cost</label>
                <div className="px-3 py-2 text-sm text-stone-600 font-medium">
                  {f.case_cost && f.case_size ? `$${(parseFloat(f.case_cost) / parseInt(f.case_size)).toFixed(2)}` : "—"}
                </div></div>
            </div>
          </div>

          {/* ─── WHOLESALE PRICING ─── */}
          <div className="border-t border-stone-200 pt-4 pb-4">
            <div className="text-[10px] font-bold text-white uppercase tracking-wider mb-3 bg-stone-600 -mx-5 px-5 py-1.5">Wholesale Pricing</div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className={lc}>Markup %</label>
                <div className="relative">
                  <input type="number" step="0.01" className={`${ic} pr-8`}
                    value={f.wholesale_markup_pct}
                    onChange={e => recalcWholesale("wholesale_markup_pct", e.target.value)}
                    onBlur={formatOnBlur("wholesale_markup_pct")}
                    placeholder="e.g. 25" />
                  <span className="absolute right-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">%</span>
                </div>
              </div>
              <div>
                <label className={lc}>Case Price</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">$</span>
                  <input type="number" step="0.01" className={`${ic} pl-7`}
                    value={f.wholesale_case_price}
                    onChange={e => recalcWholesale("wholesale_case_price", e.target.value)}
                    onBlur={formatOnBlur("wholesale_case_price")}
                    placeholder="0.00" />
                </div>
              </div>
              <div>
                <label className={lc}>Unit Price</label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400 text-sm">$</span>
                  <input type="number" step="0.01" className={`${ic} pl-7`}
                    value={f.wholesale_unit_price}
                    onChange={e => recalcWholesale("wholesale_unit_price", e.target.value)}
                    onBlur={formatOnBlur("wholesale_unit_price")}
                    placeholder="0.00" />
                </div>
              </div>
            </div>
          </div>

          {/* ─── INVENTORY & LOCATIONS ─── */}
          <div className="border-t border-stone-200 pt-4 pb-2">
            <div className="text-[10px] font-bold text-white uppercase tracking-wider mb-3 bg-stone-600 -mx-5 px-5 py-1.5">Inventory &amp; Locations</div>
            <div className="grid grid-cols-3 gap-3 mb-3">
              <div><label className={lc}>Cases On Hand</label><input type="number" className={ic} value={f.cases_on_hand} onChange={e => set("cases_on_hand", e.target.value)} placeholder="0" /></div>
              <div>
                <label className={lc}>Warehouse Locations</label>
                {isEdit && normalized.localId ? (
                  <LocationsManager localItemId={normalized.localId}
                    onPrimaryChange={(label) => set("warehouse_location", label || "")} />
                ) : (
                  <div className="border border-stone-200 rounded-lg bg-white">
                    <div className="divide-y divide-stone-100">
                      {draftLocations.map((loc, i) => {
                        const filledCount = draftLocations.filter(l => l.trim()).length;
                        return (
                          <div key={i} className="flex items-center gap-2 px-2 py-1.5">
                            <span className="text-stone-300 select-none text-[10px] w-4 text-center">{i + 1}</span>
                            <div className="flex-1 min-w-0">
                              <SearchSelect value={loc} displayValue={loc}
                                fetchOptions={searchLocations}
                                onSelect={(v) => setDraftLocations(prev => prev.map((l, idx) => idx === i ? (v || "") : l))}
                                placeholder={i === 0 ? "Primary location..." : "Additional location..."} />
                            </div>
                            {i === 0 && filledCount > 1 && (
                              <span className="text-[10px] italic text-amber-600 shrink-0">Primary</span>
                            )}
                            {draftLocations.length > 1 && (
                              <button type="button"
                                onClick={() => setDraftLocations(prev => prev.filter((_, idx) => idx !== i))}
                                className="text-stone-300 hover:text-red-500 text-lg leading-none px-1" title="Remove">×</button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div className="border-t border-stone-100 p-2">
                      <button type="button"
                        onClick={() => setDraftLocations(prev => [...prev, ""])}
                        className="text-[11px] font-bold uppercase tracking-wide text-amber-600 hover:text-amber-700">
                        + Add Location
                      </button>
                    </div>
                  </div>
                )}
              </div>
              <div>
                <label className={lc}>Stock Room Location</label>
                {isEdit && normalized.localId ? (
                  <StoreLocationsManager localItemId={normalized.localId}
                    onPrimaryChange={(label) => set("store_location", label || "")} />
                ) : (
                  <div className="border border-stone-200 rounded-lg bg-white">
                    <div className="divide-y divide-stone-100">
                      {draftStoreLocations.map((loc, i) => {
                        const filledCount = draftStoreLocations.filter(l => l.trim()).length;
                        return (
                          <div key={i} className="flex items-center gap-2 px-2 py-1.5">
                            <span className="text-stone-300 select-none text-[10px] w-4 text-center">{i + 1}</span>
                            <div className="flex-1 min-w-0">
                              <SearchSelect value={loc} displayValue={loc}
                                fetchOptions={(q) => searchStockRoomLocations(q, "backroom")}
                                onSelect={(v) => setDraftStoreLocations(prev => prev.map((l, idx) => idx === i ? (v || "") : l))}
                                placeholder={i === 0 ? "Primary location..." : "Additional location..."} />
                            </div>
                            {i === 0 && filledCount > 1 && (
                              <span className="text-[10px] italic text-amber-600 shrink-0">Primary</span>
                            )}
                            {draftStoreLocations.length > 1 && (
                              <button type="button"
                                onClick={() => setDraftStoreLocations(prev => prev.filter((_, idx) => idx !== i))}
                                className="text-stone-300 hover:text-red-500 text-lg leading-none px-1" title="Remove">×</button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div className="border-t border-stone-100 p-2">
                      <button type="button"
                        onClick={() => setDraftStoreLocations(prev => [...prev, ""])}
                        className="text-[11px] font-bold uppercase tracking-wide text-amber-600 hover:text-amber-700">
                        + Add Location
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
            <div><label className={lc}>Notes</label><input className={ic} value={f.notes} onChange={e => set("notes", e.target.value)} placeholder="Additional info..." /></div>
          </div>
        </div>

        <div className="flex items-center justify-between px-5 py-4 border-t border-stone-200 bg-stone-50 rounded-b-xl gap-3">
          <div className="flex items-center gap-3">
            {isEdit && onDelete && (
              <button onClick={handleDelete} disabled={saving || deleting}
                className="px-3 py-2 text-sm text-red-600 hover:text-white hover:bg-red-600 border border-red-200 hover:border-red-600 rounded-lg font-medium transition-colors disabled:opacity-50">
                {deleting ? "Deleting..." : "Delete"}
              </button>
            )}
            <div className="text-[11px] text-stone-400 hidden md:block">{isEdit ? "Editing local item" : "New items are saved locally until synced to POS"}</div>
          </div>
          <div className="flex items-center gap-3">
            <button onClick={onClose} className="px-4 py-2 text-sm text-stone-600 hover:text-stone-800">Cancel</button>
            <button onClick={save} disabled={saving || deleting || !canSave}
              className={`px-5 py-2 rounded-lg text-sm font-bold transition-colors ${canSave ? "bg-amber-600 text-white hover:bg-amber-700" : "bg-stone-200 text-stone-400 cursor-not-allowed"}`}>
              {saving ? "Saving..." : isEdit ? "Save Changes" : "Add Item"}
            </button>
          </div>
        </div>
      </div>
      {/* ─── Add Location Modal ─── */}
      {/* ─── Photo Lightbox ─── */}
      {lightbox && photos[lightbox.idx] && (
        <div className="fixed inset-0 z-[100] bg-black/85 flex flex-col" onClick={() => setLightbox(null)}>
          <div className="flex items-center justify-between gap-3 px-4 py-2" onClick={e => e.stopPropagation()}>
            <span className="text-white/70 text-sm shrink-0">{lightbox.idx + 1} / {photos.length}</span>
            <div className="flex items-center gap-2 flex-wrap justify-end">
              {/* Zoom */}
              <button onClick={e => { e.stopPropagation(); setZoom(z => Math.max(1, z - 0.5)); }}
                className="w-7 h-7 bg-white/10 hover:bg-white/20 rounded text-white text-sm font-bold">−</button>
              <span className="text-white/70 text-xs w-10 text-center">{Math.round(zoom * 100)}%</span>
              <button onClick={e => { e.stopPropagation(); setZoom(z => Math.min(8, z + 0.5)); }}
                className="w-7 h-7 bg-white/10 hover:bg-white/20 rounded text-white text-sm font-bold">+</button>
              <button onClick={e => { e.stopPropagation(); setZoom(1); setPan({ x: 0, y: 0 }); }}
                className="px-2 h-7 bg-white/10 hover:bg-white/20 rounded text-white text-[10px] font-medium">Reset</button>

              <span className="w-px h-6 bg-white/20" />

              {/* Editing tools */}
              <button onClick={() => { setEditRot(r => (r - 90 + 360) % 360); setEditCrop(null); }}
                title="Rotate left 90°"
                className="w-7 h-7 bg-white/10 hover:bg-white/20 rounded flex items-center justify-center text-white">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" /></svg>
              </button>
              <button onClick={() => { setEditRot(r => (r + 90) % 360); setEditCrop(null); }}
                title="Rotate right 90°"
                className="w-7 h-7 bg-white/10 hover:bg-white/20 rounded flex items-center justify-center text-white">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><polyline points="23 4 23 10 17 10" /><path d="M20.49 15a9 9 0 1 1-2.13-9.36L23 10" /></svg>
              </button>
              <div className="flex items-center gap-1.5 px-2 h-7 bg-white/10 rounded" title="Straighten">
                <span className="text-[10px] text-white/60 uppercase tracking-wider">Str</span>
                <input type="range" min={-15} max={15} step={0.5}
                  value={editStraight}
                  onChange={e => setEditStraight(parseFloat(e.target.value))}
                  className="w-20 accent-amber-500" />
                <span className="text-[10px] text-white/70 tabular-nums font-mono w-8 text-right">{editStraight.toFixed(1)}°</span>
              </div>
              <button onClick={() => {
                  setEditCropActive(a => {
                    const next = !a;
                    if (next && !editCrop) setEditCrop({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
                    return next;
                  });
                }}
                title="Crop"
                className={`w-7 h-7 rounded flex items-center justify-center ${
                  editCropActive ? "bg-amber-500 text-white" : "bg-white/10 hover:bg-white/20 text-white"
                }`}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2v14a2 2 0 0 0 2 2h14" /><path d="M18 22V8a2 2 0 0 0-2-2H2" /></svg>
              </button>

              <span className="w-px h-6 bg-white/20" />

              <button onClick={e => { e.stopPropagation(); setDefaultPhoto(photos[lightbox.idx]); }}
                className={`px-2 h-7 rounded text-[10px] font-bold ${defaultPhoto === photos[lightbox.idx] ? "bg-amber-500 text-white" : "bg-white/10 hover:bg-white/20 text-white"}`}>
                {defaultPhoto === photos[lightbox.idx] ? "Default" : "Set Default"}
              </button>
              {/* Always rendered so the rest of the toolbar never shifts.
                  Dimmed when there are no pending edits. */}
              <button onClick={saveLightboxEdits}
                disabled={!editDirty || editSaving}
                className="px-2 h-7 bg-green-600 hover:bg-green-700 rounded text-white text-[10px] font-bold disabled:bg-white/10 disabled:text-white/40 disabled:cursor-default">
                {editSaving ? "Saving…" : "Save Edits"}
              </button>
              <button onClick={() => setLightbox(null)}
                className="w-7 h-7 bg-white/10 hover:bg-white/20 rounded-full flex items-center justify-center text-white text-sm ml-2">×</button>
            </div>
          </div>
          <div className="flex-1 flex items-center justify-center relative overflow-hidden min-h-0"
            onClick={e => e.stopPropagation()}
            onWheel={e => { e.preventDefault(); setZoom(z => Math.max(1, Math.min(8, z + (e.deltaY < 0 ? 0.25 : -0.25)))); }}
            onMouseDown={e => { if (zoom > 1) panRef.current = { startX: e.clientX, startY: e.clientY, origX: pan.x, origY: pan.y }; }}
            onMouseMove={e => { if (panRef.current) setPan({ x: panRef.current.origX + (e.clientX - panRef.current.startX), y: panRef.current.origY + (e.clientY - panRef.current.startY) }); }}
            onMouseUp={() => { panRef.current = null; }}
            onMouseLeave={() => { panRef.current = null; }}
            style={{ cursor: zoom > 1 ? (panRef.current ? "grabbing" : "grab") : "default" }}>
            <img ref={imgElRef}
              key={photos[lightbox.idx]}
              src={imgUrl(photos[lightbox.idx], { width: 1600 })}
              alt="" draggable={false} crossOrigin="anonymous"
              className="max-w-full max-h-full object-contain select-none pointer-events-none"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) rotate(${editRot + editStraight}deg) scale(${zoom})`,
                transition: panRef.current ? "none" : "transform 0.1s",
              }} />
            {/* Crop overlay — only visible when crop tool is active */}
            {editCropActive && editCrop && imgElRef.current && (
              <DesktopCropOverlay
                img={imgElRef.current}
                crop={editCrop}
                onChange={setEditCrop} />
            )}
            {lightbox.idx > 0 && zoom === 1 && (
              <button onClick={e => { e.stopPropagation(); setLightbox({ idx: lightbox.idx - 1 }); setZoom(1); setPan({ x: 0, y: 0 }); }}
                className="absolute left-3 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/15 hover:bg-white/30 rounded-full flex items-center justify-center text-white text-xl font-bold">‹</button>
            )}
            {lightbox.idx < photos.length - 1 && zoom === 1 && (
              <button onClick={e => { e.stopPropagation(); setLightbox({ idx: lightbox.idx + 1 }); setZoom(1); setPan({ x: 0, y: 0 }); }}
                className="absolute right-3 top-1/2 -translate-y-1/2 w-10 h-10 bg-white/15 hover:bg-white/30 rounded-full flex items-center justify-center text-white text-xl font-bold">›</button>
            )}
          </div>
          {photos.length > 1 && (
            <div className="flex gap-1.5 justify-center py-2">
              {photos.map((url, i) => (
                <div key={i} onClick={e => { e.stopPropagation(); setLightbox({ idx: i }); setZoom(1); setPan({ x: 0, y: 0 }); }}
                  className={`w-12 h-12 shrink-0 rounded overflow-hidden cursor-pointer border-2 transition-colors ${i === lightbox.idx ? "border-amber-500" : "border-transparent opacity-60 hover:opacity-100"}`}>
                  <img src={imgUrl(url, { width: 120 })} alt="" loading="lazy" className="w-full h-full object-cover" />
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {f._showLocModal && <AddLocationModal ic={ic} lc={lc} onClose={(label) => {
        if (label) {
          if (isEdit) {
            set("warehouse_location", label);
          } else {
            setDraftLocations(prev => {
              const emptyIdx = prev.findIndex(l => !l.trim());
              if (emptyIdx >= 0) return prev.map((l, i) => i === emptyIdx ? label : l);
              return [...prev, label];
            });
          }
        }
        set("_showLocModal", false);
      }} />}
    </div>
  );
}

function LocationsManager({ localItemId, onPrimaryChange }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [draggingIdx, setDraggingIdx] = useState(null);
  const [overIdx, setOverIdx] = useState(null);
  const initialLoaded = useRef(false);

  const load = useCallback(async () => {
    if (!initialLoaded.current) setLoading(true);
    try {
      const data = await getItemLocations(localItemId);
      setRows(data);
      initialLoaded.current = true;
    } finally { setLoading(false); }
  }, [localItemId]);

  useEffect(() => { load(); }, [load]);

  const syncPrimary = useCallback(async (label) => {
    await qry("local_items", {
      update: { warehouse_location: label || null, updated_at: new Date().toISOString() },
      match: { id: localItemId },
    });
    onPrimaryChange?.(label);
  }, [localItemId, onPrimaryChange]);

  const persistOrder = async (next) => {
    for (let i = 0; i < next.length; i++) {
      const r = next[i];
      if (!r.id) continue;
      if (r.sort_order === i && r.is_primary === (i === 0)) continue;
      await qry("local_item_locations", {
        update: { sort_order: i, is_primary: i === 0, updated_at: new Date().toISOString() },
        match: { id: r.id },
      });
    }
    await syncPrimary(next[0]?.location || null);
  };

  const handleDrop = async (e, dropIdx) => {
    e.preventDefault();
    const from = draggingIdx;
    setDraggingIdx(null);
    setOverIdx(null);
    if (from == null || from === dropIdx) return;
    const reordered = [...rows];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(dropIdx, 0, moved);
    // Reflect new sort_order/is_primary locally so UI matches what we'll persist
    const synced = reordered.map((r, i) => ({ ...r, sort_order: i, is_primary: i === 0 }));
    setRows(synced);
    setBusy(true);
    try { await persistOrder(synced); }
    catch (err) { alert("Error: " + err.message); await load(); }
    setBusy(false);
  };

  const swap = async (idx, newLocation) => {
    if (!newLocation) return;
    const row = rows[idx];
    if (row && row.location === newLocation) return;
    if (rows.some((r, i) => i !== idx && r.location === newLocation)) {
      alert("That location is already in the list.");
      return;
    }
    setBusy(true);
    try {
      if (row?._draft) {
        await addItemLocation(localItemId, newLocation, idx === 0, idx);
      } else {
        await qry("local_item_locations", {
          update: { location: newLocation, updated_at: new Date().toISOString() },
          match: { id: row.id },
        });
      }
      await load();
      if (idx === 0) await syncPrimary(newLocation);
    } catch (err) { alert("Error: " + err.message); }
    setBusy(false);
  };

  const remove = async (idx) => {
    const row = rows[idx];
    if (row._draft) { setRows(rows.filter((_, i) => i !== idx)); return; }
    if (!confirm(`Remove "${row.location}"?`)) return;
    setBusy(true);
    try {
      await removeItemLocation(row.id);
      const next = rows.filter((_, i) => i !== idx);
      setRows(next);
      await persistOrder(next);
      if (next.length === 0) await syncPrimary(null);
    } catch (err) { alert("Error: " + err.message); }
    setBusy(false);
  };

  const addBlank = () => {
    if (rows.some(r => r._draft)) return;
    setRows([...rows, { id: null, location: "", is_primary: false, sort_order: rows.length, _draft: true }]);
  };

  return (
    <div className="border border-stone-200 rounded-lg bg-white">
      <div className="divide-y divide-stone-100">
        {loading ? (
          <div className="px-3 py-2 text-xs text-stone-400">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="px-3 py-2 text-xs text-stone-400">No locations assigned yet.</div>
        ) : (
          rows.map((row, i) => (
            <div key={row.id ?? `draft-${i}`}
              draggable={!row._draft && !busy}
              onDragStart={() => setDraggingIdx(i)}
              onDragEnd={() => { setDraggingIdx(null); setOverIdx(null); }}
              onDragOver={(e) => { e.preventDefault(); if (overIdx !== i) setOverIdx(i); }}
              onDrop={(e) => handleDrop(e, i)}
              className={`flex items-center gap-2 px-2 py-1.5 transition-colors ${draggingIdx === i ? "opacity-40" : ""} ${overIdx === i && draggingIdx !== i ? "bg-amber-50" : ""}`}>
              <span className={`text-stone-300 select-none ${row._draft ? "" : "cursor-grab"}`} title="Drag to reorder">⋮⋮</span>
              <div className="flex-1 min-w-0">
                <SearchSelect value={row.location} displayValue={row.location}
                  fetchOptions={searchLocations}
                  onSelect={(v) => v && swap(i, v)}
                  placeholder={row._draft ? "Select a location..." : "Click to swap..."} />
              </div>
              {i === 0 && !row._draft && (
                <span className="text-[10px] italic text-amber-600 shrink-0">Primary</span>
              )}
              <button type="button" disabled={busy} onClick={() => remove(i)}
                className="text-stone-300 hover:text-red-500 text-lg leading-none px-1" title="Remove">×</button>
            </div>
          ))
        )}
      </div>
      <div className="border-t border-stone-100 p-2">
        <button type="button" onClick={addBlank} disabled={busy || rows.some(r => r._draft)}
          className="text-[11px] font-bold uppercase tracking-wide text-amber-600 hover:text-amber-700 disabled:opacity-50">
          + Add Location
        </button>
      </div>
    </div>
  );
}

// Mirror of LocationsManager above, but for store locations. Pulls/pushes
// against local_item_store_locations and keeps local_items.store_location
// in sync as the cached primary.
function StoreLocationsManager({ localItemId, onPrimaryChange }) {
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [draggingIdx, setDraggingIdx] = useState(null);
  const [overIdx, setOverIdx] = useState(null);
  const initialLoaded = useRef(false);

  const load = useCallback(async () => {
    if (!initialLoaded.current) setLoading(true);
    try {
      const data = await getItemStoreLocations(localItemId);
      setRows(data);
      initialLoaded.current = true;
    } finally { setLoading(false); }
  }, [localItemId]);

  useEffect(() => { load(); }, [load]);

  const syncPrimary = useCallback(async (label) => {
    await qry("local_items", {
      update: { store_location: label || null, updated_at: new Date().toISOString() },
      match: { id: localItemId },
    });
    onPrimaryChange?.(label);
  }, [localItemId, onPrimaryChange]);

  const persistOrder = async (next) => {
    for (let i = 0; i < next.length; i++) {
      const r = next[i];
      if (!r.id) continue;
      if (r.sort_order === i && r.is_primary === (i === 0)) continue;
      await qry("local_item_store_locations", {
        update: { sort_order: i, is_primary: i === 0, updated_at: new Date().toISOString() },
        match: { id: r.id },
      });
    }
    await syncPrimary(next[0]?.location || null);
  };

  const handleDrop = async (e, dropIdx) => {
    e.preventDefault();
    const from = draggingIdx;
    setDraggingIdx(null);
    setOverIdx(null);
    if (from == null || from === dropIdx) return;
    const reordered = [...rows];
    const [moved] = reordered.splice(from, 1);
    reordered.splice(dropIdx, 0, moved);
    const synced = reordered.map((r, i) => ({ ...r, sort_order: i, is_primary: i === 0 }));
    setRows(synced);
    setBusy(true);
    try { await persistOrder(synced); }
    catch (err) { alert("Error: " + err.message); await load(); }
    setBusy(false);
  };

  const swap = async (idx, newLocation) => {
    if (!newLocation) return;
    const row = rows[idx];
    if (row && row.location === newLocation) return;
    if (rows.some((r, i) => i !== idx && r.location === newLocation)) {
      alert("That location is already in the list.");
      return;
    }
    setBusy(true);
    try {
      if (row?._draft) {
        await addItemStoreLocation(localItemId, newLocation, idx === 0, idx);
      } else {
        await qry("local_item_store_locations", {
          update: { location: newLocation, updated_at: new Date().toISOString() },
          match: { id: row.id },
        });
      }
      await load();
      if (idx === 0) await syncPrimary(newLocation);
    } catch (err) { alert("Error: " + err.message); }
    setBusy(false);
  };

  const remove = async (idx) => {
    const row = rows[idx];
    if (row._draft) { setRows(rows.filter((_, i) => i !== idx)); return; }
    if (!confirm(`Remove "${row.location}"?`)) return;
    setBusy(true);
    try {
      await removeItemStoreLocation(row.id);
      const next = rows.filter((_, i) => i !== idx);
      setRows(next);
      await persistOrder(next);
      if (next.length === 0) await syncPrimary(null);
    } catch (err) { alert("Error: " + err.message); }
    setBusy(false);
  };

  const addBlank = () => {
    if (rows.some(r => r._draft)) return;
    setRows([...rows, { id: null, location: "", is_primary: false, sort_order: rows.length, _draft: true }]);
  };

  return (
    <div className="border border-stone-200 rounded-lg bg-white">
      <div className="divide-y divide-stone-100">
        {loading ? (
          <div className="px-3 py-2 text-xs text-stone-400">Loading...</div>
        ) : rows.length === 0 ? (
          <div className="px-3 py-2 text-xs text-stone-400">No stock room locations assigned yet.</div>
        ) : (
          rows.map((row, i) => (
            <div key={row.id ?? `draft-${i}`}
              draggable={!row._draft && !busy}
              onDragStart={() => setDraggingIdx(i)}
              onDragEnd={() => { setDraggingIdx(null); setOverIdx(null); }}
              onDragOver={(e) => { e.preventDefault(); if (overIdx !== i) setOverIdx(i); }}
              onDrop={(e) => handleDrop(e, i)}
              className={`flex items-center gap-2 px-2 py-1.5 transition-colors ${draggingIdx === i ? "opacity-40" : ""} ${overIdx === i && draggingIdx !== i ? "bg-amber-50" : ""}`}>
              <span className={`text-stone-300 select-none ${row._draft ? "" : "cursor-grab"}`} title="Drag to reorder">⋮⋮</span>
              <div className="flex-1 min-w-0">
                <SearchSelect value={row.location} displayValue={row.location}
                  fetchOptions={(q) => searchStockRoomLocations(q, "backroom")}
                  onSelect={(v) => v && swap(i, v)}
                  placeholder={row._draft ? "Select a location..." : "Click to swap..."} />
              </div>
              {i === 0 && !row._draft && (
                <span className="text-[10px] italic text-amber-600 shrink-0">Primary</span>
              )}
              <button type="button" disabled={busy} onClick={() => remove(i)}
                className="text-stone-300 hover:text-red-500 text-lg leading-none px-1" title="Remove">×</button>
            </div>
          ))
        )}
      </div>
      <div className="border-t border-stone-100 p-2">
        <button type="button" onClick={addBlank} disabled={busy || rows.some(r => r._draft)}
          className="text-[11px] font-bold uppercase tracking-wide text-amber-600 hover:text-amber-700 disabled:opacity-50">
          + Add Location
        </button>
      </div>
    </div>
  );
}

function AddLocationModal({ ic, lc, onClose }) {
  const [loc, setLoc] = useState({ prefix: "", section: "", row: "", slot: "", whSection: "", aisle: "", notes: "" });
  const [saving, setSaving] = useState(false);
  const s = (k, v) => setLoc(prev => ({ ...prev, [k]: v }));
  const label = loc.section && loc.row
    ? `${loc.prefix ? `${loc.prefix}-` : ""}${loc.section}${loc.row.toUpperCase()}${loc.slot ? `-${loc.slot}` : ""}`
    : "";

  const save = async () => {
    if (!label) return;
    setSaving(true);
    try {
      await qry("warehouse_locations", {
        insert: {
          label,
          column_num: parseInt(loc.section),
          row_letter: loc.row.toUpperCase().trim(),
          slot_num: loc.slot ? parseInt(loc.slot) : null,
          section: loc.whSection.trim() || null,
          aisle: loc.aisle.trim() || null,
          notes: loc.notes.trim() || null,
          active_yn: "Y",
        },
      });
      onClose(label);
    } catch (err) { alert("Error: " + err.message); setSaving(false); }
  };

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40" onClick={() => onClose(null)}>
      <div className="bg-white rounded-xl shadow-2xl w-full max-w-md mx-4" onClick={e => e.stopPropagation()}>
        <div className="px-5 py-4 border-b border-stone-200">
          <h3 className="text-base font-bold text-stone-800">Add New Location</h3>
        </div>
        <div className="px-5 py-4 space-y-3">
          <div className="grid grid-cols-4 gap-3">
            <div>
              <label className={lc}>Prefix</label>
              <select className={ic} value={loc.prefix} onChange={e => s("prefix", e.target.value)}>
                <option value="">None</option>
                <option value="C">C</option>
                <option value="F">F</option>
              </select>
            </div>
            <div><label className={lc}>Section # *</label><input type="number" className={ic} value={loc.section} onChange={e => s("section", e.target.value)} placeholder="1" autoFocus /></div>
            <div><label className={lc}>Row *</label><input className={ic} value={loc.row} onChange={e => s("row", e.target.value)} placeholder="A" maxLength={2} /></div>
            <div><label className={lc}>Slot</label><input type="number" className={ic} value={loc.slot} onChange={e => s("slot", e.target.value)} placeholder="—" /></div>
          </div>
          {label && <div className="text-sm text-stone-700 font-mono font-bold">Label: {label}</div>}
          <div className="grid grid-cols-2 gap-3">
            <div><label className={lc}>WH Section</label><input className={ic} value={loc.whSection} onChange={e => s("whSection", e.target.value)} placeholder="A" /></div>
            <div><label className={lc}>Aisle</label><input className={ic} value={loc.aisle} onChange={e => s("aisle", e.target.value)} placeholder="A1" /></div>
          </div>
          <div><label className={lc}>Notes</label><input className={ic} value={loc.notes} onChange={e => s("notes", e.target.value)} placeholder="Optional..." /></div>
        </div>
        <div className="flex justify-end gap-3 px-5 py-4 border-t border-stone-200 bg-stone-50 rounded-b-xl">
          <button onClick={() => onClose(null)} className="px-4 py-2 text-sm text-stone-600 hover:text-stone-800">Cancel</button>
          <button onClick={save} disabled={saving || !label}
            className="px-5 py-2 bg-amber-600 text-white rounded-lg text-sm font-bold hover:bg-amber-700 disabled:opacity-50">
            {saving ? "Adding..." : "Add Location"}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── DesktopCropOverlay ───────────────────────────────────────────────
// Draws a draggable crop rectangle on top of the lightbox image. Values
// in `crop` are fractions (0..1) of the source image; the overlay maps
// them to the displayed img's current client rect so the handles stay
// aligned with the visible image regardless of zoom/pan/rotation.

function DesktopCropOverlay({ img, crop, onChange }) {
  const [drag, setDrag] = useState(null);
  const [rect, setRect] = useState(() => img.getBoundingClientRect());

  useEffect(() => {
    const update = () => setRect(img.getBoundingClientRect());
    update();
    window.addEventListener("resize", update);
    const t = setInterval(update, 100);  // img transform changes — poll cheaply
    return () => { window.removeEventListener("resize", update); clearInterval(t); };
  }, [img]);

  const beginDrag = (mode) => (e) => {
    e.preventDefault(); e.stopPropagation();
    setDrag({ mode, startX: e.clientX, startY: e.clientY, startCrop: { ...crop } });
  };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e) => {
      const dx = (e.clientX - drag.startX) / rect.width;
      const dy = (e.clientY - drag.startY) / rect.height;
      const c = { ...drag.startCrop };
      const min = 0.05;
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      if (drag.mode === "move") {
        c.x = clamp(c.x + dx, 0, 1 - c.w);
        c.y = clamp(c.y + dy, 0, 1 - c.h);
      } else {
        if (drag.mode.includes("w")) { const r = c.x + c.w; const n = clamp(c.x + dx, 0, r - min); c.w = r - n; c.x = n; }
        if (drag.mode.includes("e")) { c.w = clamp(c.w + dx, min, 1 - c.x); }
        if (drag.mode.includes("n")) { const b = c.y + c.h; const n = clamp(c.y + dy, 0, b - min); c.h = b - n; c.y = n; }
        if (drag.mode.includes("s")) { c.h = clamp(c.h + dy, min, 1 - c.y); }
      }
      onChange(c);
    };
    const onUp = () => setDrag(null);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
    };
  }, [drag, rect.width, rect.height, onChange]);

  const x = rect.left + crop.x * rect.width;
  const y = rect.top  + crop.y * rect.height;
  const w = crop.w * rect.width;
  const h = crop.h * rect.height;

  const handles = [
    { mode: "nw", left: x,          top: y,          cursor: "nwse-resize" },
    { mode: "n",  left: x + w / 2,  top: y,          cursor: "ns-resize"   },
    { mode: "ne", left: x + w,      top: y,          cursor: "nesw-resize" },
    { mode: "e",  left: x + w,      top: y + h / 2,  cursor: "ew-resize"   },
    { mode: "se", left: x + w,      top: y + h,      cursor: "nwse-resize" },
    { mode: "s",  left: x + w / 2,  top: y + h,      cursor: "ns-resize"   },
    { mode: "sw", left: x,          top: y + h,      cursor: "nesw-resize" },
    { mode: "w",  left: x,          top: y + h / 2,  cursor: "ew-resize"   },
  ];

  return (
    <div className="fixed inset-0 pointer-events-none z-[101]">
      <div className="absolute inset-0 bg-black/50" style={{
        clipPath: `polygon(
          0 0, 100% 0, 100% 100%, 0 100%, 0 0,
          ${x}px ${y}px,
          ${x}px ${y + h}px,
          ${x + w}px ${y + h}px,
          ${x + w}px ${y}px,
          ${x}px ${y}px
        )`,
      }} />
      <div className="absolute border-2 border-white pointer-events-auto cursor-move"
        style={{ left: x, top: y, width: w, height: h }}
        onMouseDown={beginDrag("move")} />
      {handles.map(h => (
        <div key={h.mode}
          onMouseDown={beginDrag(h.mode)}
          className="absolute w-3 h-3 bg-white border-2 border-stone-800 pointer-events-auto"
          style={{ left: h.left - 6, top: h.top - 6, cursor: h.cursor }} />
      ))}
    </div>
  );
}
