import { useState, useRef, useCallback, useEffect } from "react";
import {
  qry,
  checkBarcodeInSystem,
  searchLocalItems,
} from "../../lib/hooks";
import { Html5Qrcode } from "html5-qrcode";

// ─── Mobile — Create Pick List ────────────────────────────────────────
// Scan (or search / camera) → confirm item → enter Case Qty + optional
// notes → Add → scan next. Save creates a store_orders row with status
// "submitted" plus a store_order_items row per line.

const SCANNER_DIV_ID = "mobile-pickbuild-qr";

export default function MobileCreatePickList() {
  // "building" | "saved"
  const [step, setStep] = useState("building");
  const [lines, setLines] = useState([]);
  const [savedOrderId, setSavedOrderId] = useState(null);

  const resetAll = () => {
    setLines([]);
    setSavedOrderId(null);
    setStep("building");
  };

  if (step === "saved") {
    return <SavedConfirm orderId={savedOrderId} lineCount={lines.length} onNew={resetAll} />;
  }
  return (
    <Builder
      lines={lines}
      setLines={setLines}
      onSaved={(id) => { setSavedOrderId(id); setStep("saved"); }}
    />
  );
}

// ─── Builder ──────────────────────────────────────────────────────────

function Builder({ lines, setLines, onSaved }) {
  const barcodeRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const scannerRef = useRef(null);

  const [mode, setMode] = useState("scan");
  const [barcode, setBarcode] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [torch, setTorch] = useState(false);
  const [cameraError, setCameraError] = useState(null);

  const [status, setStatus] = useState(null);     // { type, upc, message }
  const [staging, setStaging] = useState(null);   // { item, qty, notes }
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState(null);

  const focusScan = useCallback(() => {
    setTimeout(() => barcodeRef.current?.focus(), 50);
  }, []);
  useEffect(() => { focusScan(); }, [focusScan]);

  const showToast = (message, tone = "green") => {
    setToast({ message, tone });
    setTimeout(() => setToast(null), 1500);
  };

  const switchMode = (next) => {
    if (next === mode) return;
    setMode(next);
    setBarcode("");
    setSearchResults([]);
    setStatus(null);
    focusScan();
  };

  // ─── Camera scanner ──────────────────────────────────────────────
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
          handleLookup(code);
        },
      ).catch((err) => {
        const name = err?.name || "";
        if (name === "NotAllowedError") setCameraError("Camera permission denied.");
        else if (name === "NotFoundError" || name === "OverconstrainedError") setCameraError("No camera found.");
        else setCameraError(err?.message || "Could not open camera");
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
    } catch {}
  }, []);

  useEffect(() => () => { if (scannerRef.current) scannerRef.current.stop().catch(() => {}); }, []);

  // ─── Lookup ───────────────────────────────────────────────────────
  const handleLookup = async (upcOverride) => {
    const upc = (upcOverride || barcode).trim();
    if (!upc) return;
    barcodeRef.current?.blur();
    setStatus({ type: "checking", upc, message: "Looking up..." });
    try {
      const existing = await checkBarcodeInSystem(upc);
      if (existing.length > 0) {
        openStaging(existing[0]);
        setStatus(null);
        return;
      }
      setStatus({ type: "notfound", upc, message: "Not in system — add via Receive first." });
    } catch (err) {
      setStatus({ type: "error", upc, message: err.message || String(err) });
    }
  };

  const handleBarcodeKeyDown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); handleLookup(); }
  };

  // Debounced keyword search.
  useEffect(() => {
    if (mode !== "search") return;
    if (staging) return;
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
  }, [barcode, mode, staging]);

  const pickSearchResult = (it) => {
    setSearchResults([]);
    setBarcode(it.upc || "");
    if (it.upc) handleLookup(it.upc);
    else openStaging(it);
  };

  // ─── Staging ──────────────────────────────────────────────────────
  const openStaging = (item) => {
    setStaging({ item, qty: "1", notes: "" });
  };

  const commitLine = () => {
    if (!staging) return;
    const qty = parseInt(staging.qty) || 0;
    if (qty <= 0) { showToast("Enter a qty first", "red"); return; }

    const it = staging.item;
    const primary = (it._locations || []).find(l => l.is_primary)?.location
      || (it._locations || [])[0]?.location
      || it.warehouse_location
      || null;

    const line = {
      key: `${it.id}-${Date.now()}`,
      item_id: it.id,
      item_name: it.name,
      item_size: it.size || null,
      mfg_name: it._mfg_name || null,
      warehouse_location: primary,
      cases_requested: qty,
      notes: staging.notes?.trim() || null,
      product_type: it.product_type || null,
    };
    setLines(prev => [line, ...prev]);
    setStaging(null);
    setBarcode("");
    setStatus(null);
    showToast(`Added ${qty} × ${it.name}`);
    focusScan();
  };

  const removeLine = (key) => setLines(prev => prev.filter(l => l.key !== key));

  // ─── Save pick list ──────────────────────────────────────────────
  const totalCases = lines.reduce((s, l) => s + (l.cases_requested || 0), 0);

  const handleSave = async () => {
    if (!lines.length || saving) return;
    setSaving(true);
    try {
      const summary = `${lines.length} items, ${totalCases} cases`;
      const [order] = await qry("store_orders", {
        insert: {
          status: "submitted",
          created_by: "MobilePickList",
          notes: summary,
        },
      });
      const rows = lines.map(l => ({
        order_id: order.id,
        item_id: l.item_id,
        item_name: l.item_name,
        warehouse_location: l.warehouse_location,
        cases_requested: l.cases_requested,
        notes: l.notes,
        product_type: l.product_type,
      }));
      await qry("store_order_items", { insert: rows });
      onSaved(order.id);
    } catch (err) {
      alert("Save failed: " + err.message);
    }
    setSaving(false);
  };

  // ─── Render ───────────────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full relative">
      {toast && (
        <div className={`fixed top-14 left-1/2 -translate-x-1/2 z-50 px-4 py-2.5 rounded-xl shadow-lg text-sm font-bold text-white ${
          toast.tone === "red" ? "bg-red-600" : "bg-green-600"
        }`}>
          {toast.message}
        </div>
      )}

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
              <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-white text-sm">{cameraError}</div>
            )}
          </div>
        </div>
      )}

      {/* Sticky scan/search bar */}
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
            {!staging && barcode.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-stone-200 rounded-xl shadow-lg max-h-[50vh] overflow-auto z-30">
                {searching && <div className="px-3 py-3 text-xs text-stone-400">Searching…</div>}
                {!searching && searchResults.length === 0 && (
                  <div className="px-3 py-3 text-xs text-stone-400">No matches.</div>
                )}
                {!searching && searchResults.map(it => (
                  <button key={it.id} type="button" onClick={() => pickSearchResult(it)}
                    className="w-full text-left px-3 py-2.5 border-b border-stone-100 last:border-b-0 active:bg-amber-50 flex items-center gap-3">
                    {it.default_photo ? (
                      <img src={it.default_photo} alt="" className="w-10 h-10 object-cover rounded-lg shrink-0" />
                    ) : (
                      <div className="w-10 h-10 rounded-lg bg-stone-100 shrink-0" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-semibold text-stone-800 truncate">{it.name}</div>
                      <div className="text-[11px] text-stone-500 truncate">
                        {[it._mfg_name, it.size, it.upc].filter(Boolean).join(" · ")}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-auto pb-32">
        {/* Staging panel */}
        {staging && (() => {
          const it = staging.item;
          const primary = (it._locations || []).find(l => l.is_primary)?.location
            || (it._locations || [])[0]?.location
            || it.warehouse_location;
          const onHand = it.cases_on_hand || 0;
          return (
            <div className="px-3 pt-3">
              <div className="bg-white border-2 border-amber-400 rounded-xl overflow-hidden">
                <div className="px-3 py-2 bg-amber-50 border-b border-amber-200">
                  {it._mfg_name && (
                    <div className="text-[10px] font-bold text-stone-500 uppercase tracking-wider">{it._mfg_name}</div>
                  )}
                  <div className="text-sm font-bold text-stone-800">{it.name}</div>
                  <div className="text-[11px] text-stone-500 mt-0.5 flex items-center flex-wrap gap-2">
                    {it.size && <span>{it.size}</span>}
                    <span>UPC {it.upc}</span>
                    {primary && (
                      <span className="font-mono font-bold text-amber-700">{primary}</span>
                    )}
                    <span className="text-stone-400">·</span>
                    <span>On hand: <span className="font-bold">{onHand} cs</span></span>
                  </div>
                </div>
                <div className="p-3 space-y-3">
                  <Field label="Qty (cases)">
                    <QtyStepper value={staging.qty}
                      onChange={(v) => setStaging(s => ({ ...s, qty: v }))} />
                  </Field>
                  <Field label="Notes (optional)">
                    <input type="text" value={staging.notes}
                      onChange={e => setStaging(s => ({ ...s, notes: e.target.value }))}
                      onFocus={e => e.target.select()}
                      placeholder="e.g. pick from top shelf"
                      className={inputCls} />
                  </Field>
                  <div className="flex gap-2 pt-1">
                    <button onClick={() => { setStaging(null); focusScan(); }}
                      className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200">
                      Cancel
                    </button>
                    <button onClick={commitLine}
                      className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700">
                      Add to Pick List
                    </button>
                  </div>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Lookup status (not-found / error) */}
        {status && !staging && (
          <div className="px-3 pt-3">
            <div className="bg-amber-50 border border-amber-200 rounded-xl px-3 py-2.5 text-sm text-amber-800">
              {status.message}
              <div className="text-xs text-amber-600 font-mono mt-0.5">UPC {status.upc}</div>
            </div>
          </div>
        )}

        {/* Lines list */}
        <div className="px-3 pt-3">
          <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider mb-2">
            Pick List ({lines.length})
          </div>
          {lines.length === 0 ? (
            <div className="text-center text-stone-400 text-sm py-8">
              <div className="text-4xl mb-2">📋</div>
              <p>Scan an item to add the first line.</p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {lines.map(l => (
                <div key={l.key} className="bg-white border border-stone-200 rounded-lg px-3 py-2 flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    {l.mfg_name && (
                      <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider truncate">{l.mfg_name}</div>
                    )}
                    <div className="text-sm font-semibold text-stone-800 truncate">{l.item_name}</div>
                    <div className="flex items-center gap-2 text-[11px] mt-0.5">
                      {l.warehouse_location && (
                        <span className="font-mono font-bold text-amber-700">{l.warehouse_location}</span>
                      )}
                      {l.item_size && <span className="text-stone-500">{l.item_size}</span>}
                    </div>
                    {l.notes && (
                      <div className="text-[11px] text-stone-500 mt-0.5 italic truncate">“{l.notes}”</div>
                    )}
                  </div>
                  <div className="shrink-0 text-right flex items-center gap-2">
                    <div className="text-lg font-bold text-stone-800 tabular-nums">
                      {l.cases_requested}
                      <span className="text-[10px] font-semibold text-stone-400 ml-0.5">cs</span>
                    </div>
                    <button onClick={() => removeLine(l.key)}
                      className="shrink-0 w-7 h-7 flex items-center justify-center text-stone-300 hover:text-red-500">
                      ×
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Sticky save bar */}
      <div className="absolute bottom-0 inset-x-0 bg-white border-t border-stone-200 px-3 py-3 flex items-center gap-3 shadow-[0_-4px_12px_rgba(0,0,0,0.04)]">
        <div className="min-w-0">
          <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider">Total</div>
          <div className="text-lg font-bold text-stone-800 tabular-nums">{totalCases} cs</div>
        </div>
        <button onClick={handleSave} disabled={!lines.length || saving}
          className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
          {saving ? "Saving…" : `Save Pick List (${lines.length})`}
        </button>
      </div>
    </div>
  );
}

// ─── Saved confirmation ───────────────────────────────────────────────

function SavedConfirm({ orderId, lineCount, onNew }) {
  return (
    <div className="flex flex-col h-full items-center justify-center p-6 text-center">
      <div className="text-6xl mb-3">✓</div>
      <div className="text-xl font-bold text-stone-800 mb-1">Pick List Created</div>
      <div className="text-sm text-stone-500 mb-1">Pick List #{orderId}</div>
      <div className="text-sm text-stone-600 mb-6">{lineCount} {lineCount === 1 ? "item" : "items"}</div>
      <button onClick={onNew}
        className="w-full max-w-xs py-3 bg-amber-600 text-white rounded-xl text-base font-bold active:bg-amber-700">
        + Start New Pick List
      </button>
      <a href="#m/picks"
        className="mt-3 text-sm text-stone-500 hover:text-stone-800 underline underline-offset-2">
        View all Pick Lists
      </a>
    </div>
  );
}

// ─── Primitives ───────────────────────────────────────────────────────

const inputCls = "w-full px-3 py-2.5 border border-stone-300 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500";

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
        className="w-16 h-14 rounded-xl bg-stone-100 text-stone-700 text-3xl font-bold active:bg-stone-200 flex items-center justify-center">
        −
      </button>
      <input type="number" inputMode="numeric" value={value}
        onChange={e => onChange(e.target.value.replace(/[^\d]/g, ""))}
        onFocus={e => e.target.select()}
        placeholder="0"
        className="flex-1 min-w-0 h-14 px-3 border border-stone-300 rounded-xl text-center text-2xl font-bold tabular-nums focus:outline-none focus:ring-2 focus:ring-amber-500" />
      <button type="button" onClick={() => bump(1)}
        className="w-16 h-14 rounded-xl bg-amber-600 text-white text-3xl font-bold active:bg-amber-700 flex items-center justify-center">
        +
      </button>
    </div>
  );
}
