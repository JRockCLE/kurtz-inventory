import { useState, useRef, useCallback, useEffect } from "react";
import {
  checkBarcodeInSystem,
  searchLocalItems,
} from "../../lib/hooks";
import { Html5Qrcode } from "html5-qrcode";
import MobileItemEdit from "./MobileItemEdit";

// ─── Mobile Lookup / Update Items ─────────────────────────────────────
// Scan (hardware or camera) or search the local catalog, then open the
// selected item in the MobileItemEdit tabbed form. "Not in system" is a
// dead-end here — this screen doesn't create items. For brand-new UPCs
// the user should go to Receive Items instead.

const SCANNER_DIV_ID = "mobile-lookup-qr";

export default function MobileLookup() {
  const barcodeRef = useRef(null);
  const searchDebounceRef = useRef(null);
  const scannerRef = useRef(null);

  const [mode, setMode] = useState("scan");       // "scan" | "search"
  const [barcode, setBarcode] = useState("");
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [torch, setTorch] = useState(false);
  const [cameraError, setCameraError] = useState(null);
  const [status, setStatus] = useState(null);     // { type, upc, message }
  const [selected, setSelected] = useState(null); // loaded local_items row

  const focusScan = useCallback(() => {
    setTimeout(() => barcodeRef.current?.focus(), 50);
  }, []);

  useEffect(() => { focusScan(); }, [focusScan]);

  const reset = useCallback(() => {
    setBarcode("");
    setSearchResults([]);
    setStatus(null);
    setSelected(null);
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

  // ─── Camera scanner ────────────────────────────────────────────────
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
        setCameraError(err?.message || "Could not open camera");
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

  useEffect(() => () => {
    if (scannerRef.current) scannerRef.current.stop().catch(() => {});
  }, []);

  // ─── Lookup ─────────────────────────────────────────────────────────
  const handleLookup = async (upcOverride) => {
    const upc = (upcOverride || barcode).trim();
    if (!upc) return;
    barcodeRef.current?.blur();
    setStatus({ type: "checking", upc, message: "Looking up..." });
    try {
      const existing = await checkBarcodeInSystem(upc);
      if (existing.length > 0) {
        setSelected(existing[0]);
        setStatus(null);
        return;
      }
      setStatus({ type: "notfound", upc, message: "Not in system" });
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
    if (selected) return;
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
  }, [barcode, mode, selected]);

  const pickSearchResult = async (item) => {
    setSearchResults([]);
    setBarcode(item.upc || "");
    // Re-fetch via checkBarcodeInSystem so we get the full enriched
    // record (locations + ref name joins) instead of the search-result
    // slim shape.
    if (item.upc) handleLookup(item.upc);
    else setSelected(item);
  };

  // ─── Edit view ─────────────────────────────────────────────────────
  if (selected) {
    return (
      <MobileItemEdit
        item={selected}
        onBack={reset}
        onReloaded={(fresh) => setSelected(fresh)}
      />
    );
  }

  // ─── Scan/search view ──────────────────────────────────────────────
  return (
    <div className="flex flex-col h-full relative">
      {/* Camera overlay */}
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
              </div>
            )}
          </div>
          <div className="px-4 py-3 text-center text-xs text-stone-300 bg-black/70">
            Point the camera at a barcode — it will capture automatically.
          </div>
        </div>
      )}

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
            {!status && barcode.trim().length >= 2 && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-stone-200 rounded-xl shadow-lg max-h-[60vh] overflow-auto z-30">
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
                    {it.warehouse_location && (
                      <span className="font-mono text-[11px] font-bold text-amber-700 shrink-0">
                        {it.warehouse_location}
                      </span>
                    )}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-auto">
        {!status && barcode.trim().length < 2 && (
          <div className="p-6 text-center text-stone-400">
            <div className="text-5xl mb-3">🔍</div>
            <p className="text-sm">
              {mode === "scan"
                ? "Scan a barcode or type and press Enter to look up an item."
                : "Type at least 2 characters to search by name, manufacturer, or UPC."}
            </p>
          </div>
        )}

        {status && (
          <div className="px-3 pt-3">
            <div className={`rounded-xl border-2 ${
              status.type === "notfound" ? "border-amber-300" :
              status.type === "error" ? "border-red-300" : "border-stone-200"
            } bg-white overflow-hidden`}>
              <div className={`px-3 py-2 text-[11px] font-bold uppercase tracking-widest border ${
                status.type === "notfound" ? "bg-amber-100 text-amber-800 border-amber-200" :
                status.type === "error" ? "bg-red-100 text-red-800 border-red-200" :
                "bg-stone-100 text-stone-600 border-stone-200"
              }`}>
                {status.type === "notfound" && "Not in system"}
                {status.type === "checking" && "Looking up…"}
                {status.type === "error" && "Error"}
              </div>
              <div className="px-3 py-3">
                <div className="text-base font-bold text-stone-800">{status.message}</div>
                <div className="text-xs text-stone-500 font-mono mt-0.5">UPC {status.upc}</div>
                {status.type === "notfound" && (
                  <a href="#m/receive"
                    className="inline-block mt-3 px-3 py-2 bg-amber-600 text-white text-sm font-bold rounded-lg active:bg-amber-700">
                    Go to Receive →
                  </a>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
