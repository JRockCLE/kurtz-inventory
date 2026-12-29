import { useState, useRef, useCallback, useEffect } from "react";
import {
  qry,
  checkBarcodeInSystem,
  lookupBarcode,
  addItemLocation,
  searchLocations,
  searchLocalItems,
  searchVendors,
  searchUnits,
  uploadPhoto,
} from "../../lib/hooks";
import SearchSelect from "../SearchSelect";
import { Html5Qrcode } from "html5-qrcode";
import LocationConflictModal from "./LocationConflictModal";

const SCANNER_DIV_ID = "mobile-receive-qr";

// ─── Mobile Receive flow ──────────────────────────────────────────────
// Mobile-tuned version of QuickAdd: scan → lookup → fill out details →
// save → re-focus scan field for the next item. Reuses the same
// Supabase hooks as QuickAdd — only the presentation is new.
//
// Designed for the Zebra TC520K: DataWedge keystroke mode types scans
// into the focused input (barcodeRef), which is auto-refocused after
// every save and whenever the user clears the current item.

const STATUS_TONES = {
  found:    { badge: "bg-green-100 text-green-800 border-green-200",     ring: "border-green-200" },
  created:  { badge: "bg-blue-100 text-blue-800 border-blue-200",        ring: "border-blue-200" },
  archived: { badge: "bg-purple-100 text-purple-800 border-purple-200",  ring: "border-purple-300" },
  notfound: { badge: "bg-amber-100 text-amber-800 border-amber-200",     ring: "border-amber-300" },
  checking: { badge: "bg-stone-100 text-stone-600 border-stone-200",     ring: "border-stone-200" },
  error:    { badge: "bg-red-100 text-red-800 border-red-200",           ring: "border-red-200" },
};

export default function MobileReceive() {
  const barcodeRef = useRef(null);
  const photoInputRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const scannerRef = useRef(null);

  const [mode, setMode] = useState("scan");     // "scan" | "search"
  const [barcode, setBarcode] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [torch, setTorch] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [status, setStatus] = useState(null);   // { type, item, upc, message }
  const [conflict, setConflict] = useState(null); // { location, excludeItemId, mode } | null
  // Not-found flow has two modes (matches desktop Quick Add):
  //   "later" — take photos + minimal info, queue for desktop processor
  //   "now"   — type full product details now, create the local_items row
  const [notFoundMode, setNotFoundMode] = useState("later");
  const [caseSize, setCaseSize] = useState("");       // units/case
  const [nowName, setNowName] = useState("");
  const [nowMfgId, setNowMfgId] = useState("");
  const [nowMfgName, setNowMfgName] = useState("");
  const [nowSize, setNowSize] = useState("");
  const [nowUnitCd, setNowUnitCd] = useState("");
  const [nowUnitName, setNowUnitName] = useState("");
  const [nowCaseCost, setNowCaseCost] = useState("");
  const [location, setLocation] = useState("");
  const [qty, setQty] = useState("");
  const [expDate, setExpDate] = useState("");
  const [photos, setPhotos] = useState([]);
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);     // { message, tone }
  const [log, setLog] = useState([]);

  const focusScan = useCallback(() => {
    // Deferred so the input is in the DOM when state swaps the view.
    setTimeout(() => barcodeRef.current?.focus(), 50);
  }, []);

  useEffect(() => { focusScan(); }, [focusScan]);

  const resetForm = useCallback(() => {
    setBarcode("");
    setSearchResults([]);
    setStatus(null);
    setLocation("");
    setQty("");
    setExpDate("");
    setPhotos([]);
    setNotes("");
    setNotFoundMode("later");
    setCaseSize("");
    setNowName(""); setNowMfgId(""); setNowMfgName(""); setNowSize("");
    setNowUnitCd(""); setNowUnitName(""); setNowCaseCost("");
    focusScan();
  }, [focusScan]);

  const switchMode = (next) => {
    if (next === mode) return;
    setMode(next);
    setBarcode("");
    setSearchResults([]);
    setStatus(null);
    focusScan();
  };

  // ─── Camera scanner (fallback for phones with no hardware scanner) ───
  const stopScanner = useCallback(() => {
    const scanner = scannerRef.current;
    if (scanner) {
      scanner.stop().then(() => { try { scanner.clear(); } catch {} }).catch(() => {});
      scannerRef.current = null;
    }
    setCameraOpen(false);
    setTorch(false);
  }, []);

  const startScanner = useCallback(() => {
    setCameraError(null);
    if (typeof window !== "undefined" && window.isSecureContext === false) {
      setCameraOpen(true);
      setCameraError(
        `Camera needs HTTPS. You're on ${window.location.protocol}//${window.location.host}. ` +
        `Open the app over HTTPS (e.g. a cloudflared tunnel) — or use the hardware scanner.`
      );
      return;
    }
    setCameraOpen(true);
    // Defer so the scanner div is mounted before Html5Qrcode attaches.
    setTimeout(() => {
      const html5QrCode = new Html5Qrcode(SCANNER_DIV_ID);
      scannerRef.current = html5QrCode;
      html5QrCode.start(
        { facingMode: "environment" },
        { fps: 10, qrbox: { width: 280, height: 160 }, aspectRatio: 1.5 },
        (decodedText) => {
          const code = decodedText.trim();
          stopScanner();
          setBarcode(code);
          handleScan(code);
        },
      ).catch((err) => {
        const name = err?.name || "";
        if (name === "NotAllowedError") {
          setCameraError("Camera permission denied. Enable it in your browser's site settings and try again.");
        } else if (name === "NotFoundError" || name === "OverconstrainedError") {
          setCameraError("No camera found that matches the request.");
        } else {
          setCameraError(err?.message || "Could not open camera");
        }
      });
    }, 100);
  }, [stopScanner]);

  const toggleTorch = useCallback(async (on) => {
    try {
      const video = document.querySelector(`#${SCANNER_DIV_ID} video`);
      const track = video?.srcObject?.getVideoTracks?.()[0];
      if (!track) return;
      await track.applyConstraints({ advanced: [{ torch: on }] });
      setTorch(on);
    } catch { /* torch not supported */ }
  }, []);

  // Clean up the camera if the user navigates away while it's open.
  useEffect(() => () => {
    if (scannerRef.current) {
      scannerRef.current.stop().catch(() => {});
    }
  }, []);

  const showToast = (message, tone = "green") => {
    setToast({ message, tone });
    setTimeout(() => setToast(null), 1800);
  };

  // ─── Lookup ─────────────────────────────────────────────────────────
  const handleScan = async (upcOverride) => {
    const upc = (upcOverride || barcode).trim();
    if (!upc) return;
    // Dismiss the soft keypad so the form is visible below. Focus is
    // restored by resetForm → focusScan after save, which the hardware
    // scanner on the TC520K relies on to receive the next trigger pull.
    barcodeRef.current?.blur();
    setStatus({ type: "checking", upc, message: "Looking up..." });

    try {
      // 1. Active local item? → add the received qty to what's on hand.
      const existing = await checkBarcodeInSystem(upc);
      if (existing.length > 0) {
        const item = existing[0];
        setStatus({ type: "found", item, upc, message: item.name });
        return;
      }

      // 2. Archived local item? → re-activate it on save. We check this
      // before posbe so an item that was archived doesn't get resurrected
      // as a brand-new duplicate from StoreLIVE.
      const archivedRows = await qry("local_items", {
        select: "id,name,upc,size,case_size,warehouse_location,retail_price,product_type",
        filters: `upc=eq.${encodeURIComponent(upc)}&active_yn=eq.N`,
        order: "updated_at.desc.nullslast",
        limit: 1,
      });
      if (archivedRows?.length > 0) {
        const item = archivedRows[0];
        setStatus({ type: "archived", item, upc, message: item.name });
        return;
      }

      // 3. New from StoreLIVE (posbe) → create a fresh local_items row.
      const posbe = await lookupBarcode(upc);
      if (posbe) {
        setStatus({
          type: "created",
          item: { _pending: true, _posbe: posbe, name: posbe.name, product_type: "dry" },
          upc,
          message: posbe.name,
        });
        return;
      }

      // 4. Nothing anywhere → Save for Later (unprocessed_items).
      setStatus({ type: "notfound", upc, message: "Not in system or StoreLIVE" });
    } catch (err) {
      setStatus({ type: "error", upc, message: err.message || String(err) });
    }
  };

  const handleBarcodeKeyDown = (e) => {
    // DataWedge keystroke mode fires Enter by default after typing the code.
    if (e.key === "Enter") { e.preventDefault(); handleScan(); }
  };

  // Debounced keyword search. Only runs in search mode and only while no
  // item has been resolved yet — once a status card is up, the input is
  // frozen so the user can fill the form.
  useEffect(() => {
    if (mode !== "search") return;
    if (status) return;
    const term = barcode.trim();
    clearTimeout(searchDebounceRef.current);
    if (term.length < 2) { setSearchResults([]); setSearching(false); return; }
    setSearching(true);
    searchDebounceRef.current = setTimeout(async () => {
      try {
        const results = await searchLocalItems(term);
        setSearchResults(results);
      } catch { setSearchResults([]); }
      setSearching(false);
    }, 200);
    return () => clearTimeout(searchDebounceRef.current);
  }, [barcode, mode, status]);

  const pickSearchResult = (item) => {
    // Route through the same scan path so the save logic is identical.
    setSearchResults([]);
    setBarcode(item.upc || "");
    handleScan(item.upc);
  };

  // ─── Photo capture ─────────────────────────────────────────────────
  const handlePhotoCapture = (e) => {
    const files = Array.from(e.target.files || []);
    const newPhotos = files.map(f => ({ file: f, preview: URL.createObjectURL(f) }));
    setPhotos(prev => [...prev, ...newPhotos]);
    e.target.value = "";
  };

  const removePhoto = (idx) => {
    setPhotos(prev => {
      URL.revokeObjectURL(prev[idx].preview);
      return prev.filter((_, i) => i !== idx);
    });
  };

  // ─── Save paths ─────────────────────────────────────────────────────
  // Known item (either in our system or new from StoreLIVE). Qty (cases
  // received) adds to cases_on_hand for an existing item, or seeds it
  // for a brand-new one from StoreLIVE.
  // Wraps the actual save with a conflict-check for the warehouse
  // location. If another active item lives at the same location, pop
  // the modal and defer the save until the user resolves the conflict.
  const saveKnownItem = async () => {
    if (!status?.item) return;
    const trimmedLoc = location?.trim();
    if (trimmedLoc && !conflict) {
      try {
        const rows = await qry("local_item_locations", {
          select: "local_item_id",
          filters: `location=eq.${encodeURIComponent(trimmedLoc)}`,
        });
        const excludeId = status.item._pending ? null : status.item.id;
        const others = (rows || []).map(r => r.local_item_id)
          .filter(id => id !== excludeId);
        if (others.length > 0) {
          setConflict({ location: trimmedLoc, excludeItemId: excludeId });
          return;
        }
      } catch { /* on error just proceed */ }
    }
    await performSaveKnownItem();
  };

  const performSaveKnownItem = async () => {
    if (!status?.item) return;
    setSaving(true);
    try {
      const trimmedLoc = location?.trim();
      const qtyNum = qty ? parseInt(qty) : 0;

      const photoUrls = [];
      for (const p of photos) {
        const url = await uploadPhoto(p.file, status.upc);
        photoUrls.push(url);
      }

      let itemId = status.item.id;

      if (status.item._pending && status.item._posbe) {
        const posbe = status.item._posbe;
        const [newItem] = await qry("local_items", {
          insert: {
            upc: status.upc,
            name: posbe.name,
            size: posbe.size || null,
            mfg_id: posbe.mfg_id ? parseInt(posbe.mfg_id) : null,
            retail_price: posbe.price ? parseFloat(posbe.price) : null,
            dept_id: posbe.dept_id ? parseInt(posbe.dept_id) : null,
            category_id: posbe.category_id ? parseInt(posbe.category_id) : null,
            sub_category_id: posbe.sub_category_id ? parseInt(posbe.sub_category_id) : null,
            ref_unit_cd: posbe.unit_cd ? parseInt(posbe.unit_cd) : null,
            from_posbe: true,
            posbe_item_id: posbe.item_id,
            sync_status: "local",
            created_by: "MobileReceive",
            active_yn: "Y",
            cases_on_hand: qtyNum,
            product_type: "dry",
            expiration_date: expDate || null,
            warehouse_location: trimmedLoc || null,
            photos: photoUrls,
            default_photo: photoUrls[0] || null,
          },
        });
        itemId = newItem.id;
        if (trimmedLoc) {
          try { await addItemLocation(itemId, trimmedLoc, true); } catch { /* dup */ }
        }
      } else {
        const isArchived = status.type === "archived";
        const itemUpdate = {};
        if (trimmedLoc) {
          const existingLocs = await qry("local_item_locations", {
            select: "id", filters: `local_item_id=eq.${itemId}`, limit: 1,
          });
          const isFirst = !existingLocs.length;
          try { await addItemLocation(itemId, trimmedLoc, isFirst); } catch { /* dup */ }
          if (isFirst) itemUpdate.warehouse_location = trimmedLoc;
        }
        if (isArchived) {
          // Reactivate: wipe stale cases, set fresh qty + exp. Whatever
          // they enter now is the new baseline.
          itemUpdate.active_yn = "Y";
          itemUpdate.cases_on_hand = qtyNum;
          itemUpdate.expiration_date = expDate || null;
        } else {
          // Already active: add qty to on-hand, keep the earlier exp date
          // between what was stored and what the receiver just typed.
          if (qtyNum > 0) {
            itemUpdate.cases_on_hand = (status.item.cases_on_hand || 0) + qtyNum;
          }
          if (expDate) {
            const prev = status.item.expiration_date;
            itemUpdate.expiration_date = !prev || new Date(expDate) < new Date(prev)
              ? expDate
              : prev;
          }
        }

        if (photoUrls.length > 0) {
          try {
            const [existing] = await qry("local_items", { select: "photos,default_photo", filters: `id=eq.${itemId}`, limit: 1 });
            const prev = existing?.photos || [];
            itemUpdate.photos = [...prev, ...photoUrls];
            if (!existing?.default_photo) itemUpdate.default_photo = photoUrls[0];
          } catch {
            itemUpdate.photos = photoUrls;
            itemUpdate.default_photo = photoUrls[0];
          }
        }

        if (Object.keys(itemUpdate).length) {
          await qry("local_items", { update: itemUpdate, match: { id: itemId } });
        }
      }

      setLog(prev => [{
        name: status.item.name, upc: status.upc,
        location: location?.trim() || "—",
        qty: qtyNum || null,
        type: status.item._pending
          ? "created"
          : status.type === "archived"
            ? "reactivated"
            : (location?.trim() ? "assigned" : "updated"),
        time: new Date(),
      }, ...prev].slice(0, 20));
      showToast(`Saved ${status.item.name}`, "green");
      resetForm();
    } catch (err) {
      showToast(`Save failed: ${err.message}`, "red");
    }
    setSaving(false);
  };

  // Unknown item → queued for later processing. Same conflict check as
  // the active-item save: if the typed warehouse location already holds
  // other items, let the user resolve before persisting.
  const saveUnprocessed = async () => {
    if (!status?.upc) return;
    const trimmedLoc = location?.trim();
    if (trimmedLoc && !conflict) {
      try {
        const rows = await qry("local_item_locations", {
          select: "local_item_id",
          filters: `location=eq.${encodeURIComponent(trimmedLoc)}`,
        });
        if ((rows || []).length > 0) {
          setConflict({ location: trimmedLoc, excludeItemId: null, mode: "unprocessed" });
          return;
        }
      } catch {}
    }
    await performSaveUnprocessed();
  };

  const performSaveUnprocessed = async () => {
    if (!status?.upc) return;
    setSaving(true);
    try {
      const photoUrls = [];
      for (const p of photos) {
        const url = await uploadPhoto(p.file, status.upc);
        photoUrls.push(url);
      }

      const qtyNum = qty ? parseInt(qty) : null;
      const cs = caseSize ? parseInt(caseSize) : null;

      await qry("unprocessed_items", {
        insert: {
          upc: status.upc,
          warehouse_location: location || null,
          expiration_date: expDate && expDate.trim() ? expDate : null,
          cases_received: qtyNum,
          case_size: cs,
          photos: photoUrls,
          notes: notes.trim() || null,
        },
      });

      setLog(prev => [{
        name: `UPC ${status.upc}`, upc: status.upc,
        location: location || "—", qty: qtyNum, type: "unprocessed",
        photos: photoUrls.length, time: new Date(),
      }, ...prev].slice(0, 20));
      showToast("Queued for processing", "amber");
      resetForm();
    } catch (err) {
      showToast(`Save failed: ${err.message}`, "red");
    }
    setSaving(false);
  };

  // Enter Details Now — bypass unprocessed_items and insert a full
  // local_items row directly.
  const saveNow = async () => {
    if (!status?.upc) return;
    if (!nowName.trim()) { showToast("Item Name is required", "red"); return; }
    setSaving(true);
    try {
      const photoUrls = [];
      for (const p of photos) {
        const url = await uploadPhoto(p.file, status.upc);
        photoUrls.push(url);
      }
      const qtyNum = qty ? parseInt(qty) : 0;
      const cs = caseSize ? parseInt(caseSize) : null;
      const unitCost = nowCaseCost && cs
        ? parseFloat((parseFloat(nowCaseCost) / cs).toFixed(2))
        : null;
      const trimmedLoc = location?.trim();

      const [newItem] = await qry("local_items", {
        insert: {
          upc: status.upc,
          name: nowName.trim(),
          mfg_id: nowMfgId ? parseInt(nowMfgId) : null,
          size: nowSize.trim() || null,
          ref_unit_cd: nowUnitCd ? parseInt(nowUnitCd) : null,
          product_type: productType || "dry",
          case_size: cs,
          cost: unitCost,
          warehouse_location: trimmedLoc || null,
          expiration_date: expDate || null,
          notes: notes.trim() || null,
          photos: photoUrls,
          default_photo: photoUrls[0] || null,
          cases_on_hand: qtyNum,
          sync_status: "local",
          created_by: "MobileReceive",
          active_yn: "Y",
        },
      });
      if (trimmedLoc && newItem?.id) {
        try { await addItemLocation(newItem.id, trimmedLoc, true); } catch {}
      }

      setLog(prev => [{
        name: nowName.trim(), upc: status.upc,
        location: trimmedLoc || "—", qty: qtyNum || null,
        type: "created",
        time: new Date(),
      }, ...prev].slice(0, 20));
      showToast(`Added ${nowName.trim()}`);
      resetForm();
    } catch (err) {
      showToast(`Save failed: ${err.message}`, "red");
    }
    setSaving(false);
  };

  // ─── Render ────────────────────────────────────────────────────────
  const tone = status ? STATUS_TONES[status.type] : null;
  const hasForm = status && (status.type === "found" || status.type === "created" || status.type === "archived");
  const notFound = status?.type === "notfound";
  const isArchived = status?.type === "archived";

  return (
    <div className="flex flex-col h-full relative">
      {/* Camera overlay — fullscreen on top of everything */}
      {cameraOpen && (
        <div className="fixed inset-0 z-[100] bg-black flex flex-col">
          <div className="px-3 py-2 flex items-center justify-between bg-black/70 text-white">
            <button type="button" onClick={stopScanner}
              className="px-3 py-2 rounded-lg bg-white/10 active:bg-white/20 text-sm font-semibold">
              ✕ Cancel
            </button>
            <div className="text-sm font-semibold">Scan Barcode</div>
            <button type="button" onClick={() => toggleTorch(!torch)}
              className={`px-3 py-2 rounded-lg text-sm font-semibold ${torch ? "bg-yellow-400 text-yellow-900" : "bg-white/10 text-white active:bg-white/20"}`}>
              {torch ? "Flash On" : "Flash"}
            </button>
          </div>
          <div className="flex-1 relative overflow-hidden">
            <div id={SCANNER_DIV_ID} className="w-full h-full [&_video]:w-full [&_video]:h-full [&_video]:object-cover" />
            {cameraError && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-white">
                <div className="text-4xl mb-2">📷</div>
                <p className="text-sm text-stone-300">{cameraError}</p>
                <p className="text-xs text-stone-400 mt-2">Grant camera permission in your browser, then try again.</p>
              </div>
            )}
          </div>
          <div className="px-4 py-3 text-center text-xs text-stone-300 bg-black/70">
            Point the camera at a barcode — it will capture automatically.
          </div>
        </div>
      )}

      {/* Toast */}
      {toast && (
        <div className={`fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl shadow-lg text-sm font-bold text-white max-w-[90vw] ${
          toast.tone === "red" ? "bg-red-600" :
          toast.tone === "amber" ? "bg-amber-600" :
          "bg-green-600"
        }`}>
          {toast.message}
        </div>
      )}

      {/* Location conflict resolver */}
      <LocationConflictModal
        open={!!conflict}
        location={conflict?.location}
        excludeItemId={conflict?.excludeItemId}
        onCancel={() => setConflict(null)}
        onConfirm={async () => {
          const mode = conflict?.mode;
          setConflict(null);
          if (mode === "unprocessed") await performSaveUnprocessed();
          else await performSaveKnownItem();
        }} />


      {/* Sticky scan / search bar */}
      <div className="sticky top-0 bg-white border-b border-stone-200 px-3 py-2 z-20 space-y-2">
        <div className="grid grid-cols-2 gap-2">
          <button type="button" onClick={() => switchMode("scan")}
            className={`py-2 rounded-xl text-sm font-bold transition-colors ${
              mode === "scan" ? "bg-amber-600 text-white" : "bg-stone-100 text-stone-700 active:bg-stone-200"
            }`}>
            📷 Barcode Scan
          </button>
          <button type="button" onClick={() => switchMode("search")}
            className={`py-2 rounded-xl text-sm font-bold transition-colors ${
              mode === "search" ? "bg-amber-600 text-white" : "bg-stone-100 text-stone-700 active:bg-stone-200"
            }`}>
            🔍 Search
          </button>
        </div>

        {mode === "scan" ? (
          <div className="flex gap-2">
            <input ref={barcodeRef} type="text" inputMode="numeric"
              value={barcode} onChange={e => setBarcode(e.target.value)}
              onKeyDown={handleBarcodeKeyDown}
              onFocus={e => e.target.select()}
              placeholder="Scan or type barcode…"
              autoFocus
              className="flex-1 min-w-0 px-4 py-3 border-2 border-amber-500 rounded-xl text-lg font-mono tracking-wider focus:outline-none focus:ring-2 focus:ring-amber-500" />
            <button type="button" onClick={startScanner}
              aria-label="Open camera to scan"
              className="shrink-0 px-4 rounded-xl border-2 border-stone-300 bg-white text-2xl text-stone-600 active:bg-stone-100">
              📷
            </button>
          </div>
        ) : (
          <div className="relative">
            <input ref={barcodeRef} type="text"
              value={barcode} onChange={e => setBarcode(e.target.value)}
              onFocus={e => e.target.select()}
              placeholder="Search name, mfg, or UPC…"
              autoFocus
              className="w-full px-4 py-3 border-2 border-amber-500 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500" />
            {/* Results dropdown — anchored under the input, scrollable */}
            {!status && barcode.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-stone-200 rounded-xl shadow-lg max-h-[60vh] overflow-auto z-30">
                {searching && (
                  <div className="px-3 py-3 text-xs text-stone-400">Searching…</div>
                )}
                {!searching && searchResults.length === 0 && (
                  <div className="px-3 py-3 text-xs text-stone-400">No matches. Try a different term.</div>
                )}
                {!searching && searchResults.map(item => (
                  <button key={item.id} type="button" onClick={() => pickSearchResult(item)}
                    className="w-full text-left px-3 py-2.5 border-b border-stone-100 last:border-b-0 active:bg-amber-50 flex items-center gap-3">
                    {item.default_photo ? (
                      <img src={item.default_photo} alt="" className="w-10 h-10 object-cover rounded-lg shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-stone-100 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-stone-800 truncate">{item.name}</div>
                      <div className="text-[11px] text-stone-500 truncate">
                        {[item._mfg_name, item.size, item.upc].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                    {item.warehouse_location && (
                      <span className="font-mono text-[11px] font-bold text-amber-700 shrink-0">
                        {item.warehouse_location}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Hidden photo file input */}
      <input ref={photoInputRef} type="file" accept="image/*" capture="environment" multiple
        className="hidden" onChange={handlePhotoCapture} />

      {/* Body */}
      <div className="flex-1 overflow-auto pb-32">
        {/* Idle state */}
        {!status && barcode.trim().length < 2 && (
          <div className="p-6 text-center text-stone-400">
            <div className="text-5xl mb-3">📥</div>
            <p className="text-sm">
              {mode === "scan"
                ? "Pull the scanner trigger — or type a barcode above and press Enter."
                : "Type at least 2 characters to search by name, manufacturer, or UPC."}
            </p>
          </div>
        )}

        {/* Status card */}
        {status && (
          <div className="px-3 pt-3">
            <div className={`rounded-xl border-2 ${tone?.ring || "border-stone-200"} bg-white overflow-hidden`}>
              <div className={`px-3 py-2 text-[11px] font-bold uppercase tracking-widest border ${tone?.badge || ""}`}>
                {status.type === "found" && "In System"}
                {status.type === "created" && "New Item"}
                {status.type === "archived" && "Was Archived"}
                {status.type === "notfound" && "Unknown Item"}
                {status.type === "checking" && "Looking up…"}
                {status.type === "error" && "Error"}
              </div>
              <div className="px-3 py-3">
                <div className="text-base font-bold text-stone-800 break-words">{status.message || status.upc}</div>
                <div className="text-xs text-stone-500 font-mono mt-0.5">UPC {status.upc}</div>
                {status.item?.size && <div className="text-xs text-stone-500 mt-0.5">{status.item.size}</div>}
                {status.type === "found" && status.item && (() => {
                  const onHand = status.item.cases_on_hand || 0;
                  const cs = status.item.case_size;
                  const units = onHand > 0 && cs ? onHand * cs : null;
                  const locs = (status.item._locations || [])
                    .slice()
                    .sort((a, b) => Number(!!b.is_primary) - Number(!!a.is_primary))
                    .map(l => l.location);
                  return (
                    <>
                      <div className="text-xs text-stone-600 mt-1.5">
                        <span className="font-semibold">On hand:</span>{" "}
                        {onHand} {onHand === 1 ? "case" : "cases"}
                        {units != null && <span className="text-stone-400"> ({units} units)</span>}
                      </div>
                      {locs.length > 0 && (
                        <div className="text-xs text-stone-600 mt-1">
                          <span className="font-semibold">Already at:</span>{" "}
                          <span className="inline-flex flex-wrap gap-1.5 align-middle">
                            {locs.map((l, i) => (
                              <button key={l + i} type="button"
                                onClick={() => setLocation(l)}
                                title="Tap to use this location"
                                className="font-mono font-bold text-amber-700 underline underline-offset-2 active:text-amber-900">
                                {l}
                              </button>
                            ))}
                          </span>
                        </div>
                      )}
                    </>
                  );
                })()}

                {/* Show the item details pulled up for a brand-new item */}
                {status.type === "created" && status.item?._posbe && (() => {
                  const p = status.item._posbe;
                  const sizeUnit = [p.size, p.unit_name].filter(Boolean).join(" ");
                  const deptCat = [p.dept_name, p.category_name].filter(Boolean).join(" › ");
                  return (
                    <div className="mt-2 text-xs text-stone-700 space-y-0.5">
                      {p.mfg_name && (
                        <div><span className="text-stone-400">Mfg:</span> <span className="font-semibold">{p.mfg_name}</span></div>
                      )}
                      {sizeUnit && (
                        <div><span className="text-stone-400">Size:</span> <span className="font-semibold">{sizeUnit}</span></div>
                      )}
                      {deptCat && (
                        <div><span className="text-stone-400">Dept:</span> <span className="font-semibold">{deptCat}</span></div>
                      )}
                      {p.price != null && (
                        <div><span className="text-stone-400">Retail:</span> <span className="font-semibold">${Number(p.price).toFixed(2)}</span></div>
                      )}
                    </div>
                  );
                })()}
              </div>
            </div>
          </div>
        )}

        {/* Known item form */}
        {hasForm && (
          <div className="px-3 pt-3 space-y-4">
            <Field label="Qty (cases)">
              <QtyStepper value={qty} onChange={setQty} />
            </Field>

            <Field label="Expiration">
              <input type="date" value={expDate}
                onChange={e => setExpDate(e.target.value)}
                className={inputCls} />
            </Field>

            <Field label="Warehouse Location">
              <SearchSelect value={location} displayValue={location}
                fetchOptions={searchLocations}
                onSelect={(v) => setLocation(v || "")}
                placeholder="Type or select location…" />
            </Field>

            {/* Photos */}
            <Field label="Photos (optional)">
              <PhotoRow photos={photos} onAdd={() => photoInputRef.current?.click()} onRemove={removePhoto} />
            </Field>
          </div>
        )}

        {/* Unknown item form — choose between Save for Later and Add Now */}
        {notFound && (
          <div className="px-3 pt-3 space-y-4">
            {/* Mode selector (matches desktop Quick Add) */}
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setNotFoundMode("later")}
                className={`py-2.5 rounded-xl text-xs font-bold transition-colors leading-tight ${
                  notFoundMode === "later" ? "bg-amber-600 text-white" : "bg-white border border-amber-300 text-amber-700 active:bg-amber-100"
                }`}>
                📷 Take Photo &<br />Enter Details Later
              </button>
              <button type="button" onClick={() => setNotFoundMode("now")}
                className={`py-2.5 rounded-xl text-xs font-bold transition-colors leading-tight ${
                  notFoundMode === "now" ? "bg-amber-600 text-white" : "bg-white border border-amber-300 text-amber-700 active:bg-amber-100"
                }`}>
                ✏️ Enter Details<br />Now
              </button>
            </div>

            {notFoundMode === "later" && (
              <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                Not in system — this will be queued for processing. Photos help identify it later.
              </div>
            )}

            {/* Photos — common to both modes */}
            <Field label="Photos">
              <PhotoRow photos={photos} onAdd={() => photoInputRef.current?.click()} onRemove={removePhoto} tone="amber" />
            </Field>

            {notFoundMode === "later" ? (
              <>
                <Field label="Qty (cases)">
                  <QtyStepper value={qty} onChange={setQty} />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Units / Case">
                    <input type="number" inputMode="numeric" className={inputCls}
                      value={caseSize} onChange={e => setCaseSize(e.target.value)}
                      onFocus={e => e.target.select()} placeholder="e.g. 12" />
                  </Field>
                  <Field label="Expiration">
                    <input type="date" value={expDate}
                      onChange={e => setExpDate(e.target.value)}
                      className={inputCls} />
                  </Field>
                </div>
                <Field label="Warehouse Location">
                  <SearchSelect value={location} displayValue={location}
                    fetchOptions={searchLocations}
                    onSelect={(v) => setLocation(v || "")}
                    placeholder="Type or select location…" />
                </Field>
                <Field label="Notes (optional)">
                  <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
                    placeholder="Product name, flavor, anything helpful…"
                    className={inputCls} />
                </Field>
              </>
            ) : (
              <>
                <Field label="Manufacturer">
                  <SearchSelect value={nowMfgId} displayValue={nowMfgName}
                    fetchOptions={searchVendors}
                    onSelect={(val, label) => { setNowMfgId(val || ""); setNowMfgName(label || ""); }}
                    placeholder="Search vendors…" />
                </Field>
                <Field label="Item Name *">
                  <input className={inputCls} value={nowName}
                    onChange={e => setNowName(e.target.value)}
                    onFocus={e => e.target.select()}
                    placeholder="e.g. Cocoa Crunchers" />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Size">
                    <input className={inputCls} value={nowSize}
                      onChange={e => setNowSize(e.target.value)}
                      onFocus={e => e.target.select()}
                      placeholder="11.5" />
                  </Field>
                  <Field label="Unit">
                    <SearchSelect value={nowUnitCd} displayValue={nowUnitName}
                      fetchOptions={searchUnits}
                      onSelect={(val, label) => { setNowUnitCd(val || ""); setNowUnitName(label || ""); }}
                      placeholder="oz, lb, ea…" />
                  </Field>
                </div>
                <Field label="Expiration">
                  <input type="date" value={expDate}
                    onChange={e => setExpDate(e.target.value)}
                    className={inputCls} />
                </Field>
                <Field label="Type">
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { v: "dry",     label: "Dry",     active: "bg-amber-600" },
                      { v: "cooler",  label: "Cooler",  active: "bg-blue-600" },
                      { v: "freezer", label: "Freezer", active: "bg-green-600" },
                    ].map(o => (
                      <button key={o.v} type="button"
                        onClick={() => setProductType(o.v)}
                        className={`py-2.5 rounded-xl text-sm font-bold transition-colors ${
                          productType === o.v ? `${o.active} text-white` : "bg-stone-100 text-stone-700 active:bg-stone-200"
                        }`}>
                        {o.label}
                      </button>
                    ))}
                  </div>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Units / Case">
                    <input type="number" inputMode="numeric" className={inputCls}
                      value={caseSize} onChange={e => setCaseSize(e.target.value)}
                      onFocus={e => e.target.select()} placeholder="12" />
                  </Field>
                  <Field label="Case Cost">
                    <div className="relative">
                      <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
                      <input type="number" step="0.01" inputMode="decimal"
                        className={`${inputCls} pl-7`}
                        value={nowCaseCost} onChange={e => setNowCaseCost(e.target.value)}
                        onFocus={e => e.target.select()} placeholder="0.00" />
                    </div>
                  </Field>
                </div>
                <Field label="Qty (cases received)">
                  <QtyStepper value={qty} onChange={setQty} />
                </Field>
                <Field label="Warehouse Location">
                  <SearchSelect value={location} displayValue={location}
                    fetchOptions={searchLocations}
                    onSelect={(v) => setLocation(v || "")}
                    placeholder="Type or select location…" />
                </Field>
                <Field label="Notes (optional)">
                  <input type="text" value={notes} onChange={e => setNotes(e.target.value)}
                    placeholder="Anything else worth noting…"
                    className={inputCls} />
                </Field>
              </>
            )}
          </div>
        )}

        {/* Recent log */}
        {log.length > 0 && (
          <div className="px-3 pt-6">
            <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider mb-2">Recent ({log.length})</div>
            <div className="space-y-1">
              {log.map((entry, i) => (
                <div key={i} className="flex items-center gap-2 px-3 py-2 bg-white border border-stone-200 rounded-lg text-xs">
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-stone-800 truncate">{entry.name}</div>
                    <div className="text-stone-400 text-[10px]">
                      {entry.type === "unprocessed" ? `queued · ${entry.photos || 0} photo${entry.photos === 1 ? "" : "s"}` :
                       entry.type === "created" ? "added to system" :
                       entry.type === "assigned" ? "location assigned" : "updated"}
                    </div>
                  </div>
                  {entry.qty ? (
                    <span className="font-mono font-bold text-stone-700 shrink-0">×{entry.qty}</span>
                  ) : null}
                  <span className="font-mono font-bold text-amber-700 shrink-0">{entry.location}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Sticky save bar */}
      {(hasForm || notFound) && (
        <div className="absolute bottom-0 left-0 right-0 bg-white border-t border-stone-200 px-3 py-3 flex gap-2 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
          <button onClick={resetForm}
            className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200">
            Cancel
          </button>
          {hasForm && (
            <button onClick={saveKnownItem} disabled={saving}
              className="flex-1 py-3 bg-green-600 active:bg-green-700 text-white rounded-xl text-base font-bold disabled:opacity-50">
              {saving ? "Adding…" : location ? "Add" : "Add (no location)"}
            </button>
          )}
          {notFound && notFoundMode === "later" && (
            <button onClick={saveUnprocessed} disabled={saving}
              className="flex-1 py-3 bg-amber-600 text-white rounded-xl text-base font-bold active:bg-amber-700 disabled:opacity-50">
              {saving ? "Saving…" : "Save for Later"}
            </button>
          )}
          {notFound && notFoundMode === "now" && (
            <button onClick={saveNow} disabled={saving || !nowName.trim()}
              className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
              {saving ? "Adding…" : "Add Item"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Mobile form primitives ───────────────────────────────────────────

const inputCls = "w-full px-3 py-3 border border-stone-300 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500";

function Field({ label, children }) {
  return (
    <div>
      <label className="block text-[11px] font-bold text-stone-500 uppercase tracking-wide mb-1.5">{label}</label>
      {children}
    </div>
  );
}

function QtyStepper({ value, onChange, min = 0 }) {
  const parse = (v) => {
    const n = parseInt(v);
    return Number.isFinite(n) ? n : 0;
  };
  const bump = (delta) => {
    const next = Math.max(min, parse(value) + delta);
    onChange(String(next));
  };
  return (
    <div className="flex items-stretch gap-2">
      <button type="button" onClick={() => bump(-1)}
        aria-label="Decrease quantity"
        className="w-16 h-14 rounded-xl bg-stone-100 text-stone-700 text-3xl font-bold active:bg-stone-200 flex items-center justify-center">
        −
      </button>
      <input type="number" inputMode="numeric" value={value}
        onChange={e => onChange(e.target.value.replace(/[^\d]/g, ""))}
        onFocus={e => e.target.select()}
        placeholder="0"
        className="flex-1 min-w-0 h-14 px-3 border border-stone-300 rounded-xl text-center text-2xl font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-500" />
      <button type="button" onClick={() => bump(1)}
        aria-label="Increase quantity"
        className="w-16 h-14 rounded-xl bg-amber-600 text-white text-3xl font-bold active:bg-amber-700 flex items-center justify-center">
        +
      </button>
    </div>
  );
}

function PhotoRow({ photos, onAdd, onRemove, tone = "stone" }) {
  const addCls = tone === "amber"
    ? "border-amber-300 text-amber-600 active:bg-amber-50"
    : "border-stone-300 text-stone-400 active:bg-stone-50";
  return (
    <div className="flex gap-2 flex-wrap">
      {photos.map((p, i) => (
        <div key={i} className="relative w-20 h-20 rounded-xl overflow-hidden border border-stone-200">
          <img src={p.preview} alt="" className="w-full h-full object-cover" />
          <button type="button" onClick={() => onRemove(i)}
            className="absolute top-1 right-1 w-6 h-6 bg-black/70 text-white rounded-full text-xs flex items-center justify-center">
            ×
          </button>
        </div>
      ))}
      <button type="button" onClick={onAdd}
        className={`w-20 h-20 rounded-xl border-2 border-dashed flex flex-col items-center justify-center ${addCls}`}>
        <span className="text-2xl leading-none">+</span>
        <span className="text-[10px] mt-0.5">Photo</span>
      </button>
    </div>
  );
}
