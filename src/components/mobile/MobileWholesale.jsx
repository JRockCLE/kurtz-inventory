import { useState, useRef, useCallback, useEffect } from "react";
import {
  qry,
  checkBarcodeInSystem,
  searchLocalItems,
} from "../../lib/hooks";
import { Html5Qrcode } from "html5-qrcode";
import { fmt$ } from "../../lib/helpers";

// ─── Mobile — Create Wholesale Order ──────────────────────────────────
// Pick a customer (or create one), then scan/search/camera items and
// enter qty + case price for each line. Save writes to wholesale_orders
// + wholesale_order_items, then starts a fresh order with a tap.

const SCANNER_DIV_ID = "mobile-wholesale-qr";

export default function MobileWholesale() {
  // "customer" | "new-customer" | "order" | "saved"
  const [step, setStep] = useState("customer");
  const [customer, setCustomer] = useState(null);
  const [lines, setLines] = useState([]);
  const [savedOrderId, setSavedOrderId] = useState(null);

  const resetAll = () => {
    setCustomer(null);
    setLines([]);
    setSavedOrderId(null);
    setStep("customer");
  };

  if (step === "customer") {
    return (
      <CustomerPicker
        onPick={(c) => { setCustomer(c); setStep("order"); }}
        onNew={() => setStep("new-customer")}
      />
    );
  }
  if (step === "new-customer") {
    return (
      <NewCustomerForm
        onBack={() => setStep("customer")}
        onCreated={(c) => { setCustomer(c); setStep("order"); }}
      />
    );
  }
  if (step === "order") {
    return (
      <OrderBuilder
        customer={customer}
        lines={lines}
        setLines={setLines}
        onChangeCustomer={() => setStep("customer")}
        onSaved={(id) => { setSavedOrderId(id); setStep("saved"); }}
      />
    );
  }
  if (step === "saved") {
    return <SavedConfirm orderId={savedOrderId} customer={customer} onNew={resetAll} />;
  }
  return null;
}

// ─── Customer picker ──────────────────────────────────────────────────

function CustomerPicker({ onPick, onNew }) {
  const [customers, setCustomers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const rows = await qry("wholesale_customers", {
          select: "id,business_name,address_line1,city,state,phone,email",
          filters: "active_yn=eq.Y",
          order: "business_name.asc",
          limit: 500,
        });
        if (!cancelled) setCustomers(rows || []);
      } catch { if (!cancelled) setCustomers([]); }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);

  const q = query.trim().toLowerCase();
  const filtered = q
    ? customers.filter(c =>
        (c.business_name || "").toLowerCase().includes(q) ||
        (c.city || "").toLowerCase().includes(q))
    : customers;

  return (
    <div className="flex flex-col h-full">
      <div className="sticky top-0 bg-white border-b border-stone-200 px-3 py-2 z-10 space-y-2">
        <input type="text" value={query} onChange={e => setQuery(e.target.value)}
          placeholder="Search customers…"
          autoFocus
          className="w-full px-4 py-3 border-2 border-amber-500 rounded-xl text-base focus:outline-none focus:ring-2 focus:ring-amber-500" />
        <button type="button" onClick={onNew}
          className="w-full py-2.5 bg-stone-800 text-white rounded-xl text-sm font-bold active:bg-stone-900">
          + New Customer
        </button>
      </div>

      <div className="flex-1 overflow-auto">
        {loading ? (
          <div className="p-6 text-center text-stone-400 text-sm">Loading customers…</div>
        ) : filtered.length === 0 ? (
          <div className="p-6 text-center text-stone-400 text-sm">
            {customers.length === 0 ? "No customers yet. Tap + New Customer to add one." : "No matches."}
          </div>
        ) : (
          <div className="divide-y divide-stone-100">
            {filtered.map(c => (
              <button key={c.id} onClick={() => onPick(c)}
                className="w-full text-left px-4 py-3 active:bg-amber-50">
                <div className="font-semibold text-stone-800">{c.business_name}</div>
                <div className="text-xs text-stone-500 mt-0.5">
                  {[c.city, c.state].filter(Boolean).join(", ") || <span className="italic text-stone-400">No address on file</span>}
                </div>
                {c.phone && <div className="text-[11px] text-stone-400 mt-0.5">{c.phone}</div>}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── New customer form ────────────────────────────────────────────────

function NewCustomerForm({ onBack, onCreated }) {
  const [f, setF] = useState({
    business_name: "", address_line1: "", city: "", state: "", postal_code: "",
    phone: "", email: "", notes: "",
  });
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setF(prev => ({ ...prev, [k]: v }));

  const canSave = f.business_name.trim().length > 0;

  const handleSave = async () => {
    if (!canSave || saving) return;
    setSaving(true);
    try {
      const [created] = await qry("wholesale_customers", {
        insert: {
          business_name: f.business_name.trim(),
          address_line1: f.address_line1.trim() || null,
          city: f.city.trim() || null,
          state: f.state.trim() || null,
          postal_code: f.postal_code.trim() || null,
          phone: f.phone.trim() || null,
          email: f.email.trim() || null,
          notes: f.notes.trim() || null,
          active_yn: "Y",
        },
      });
      onCreated(created);
    } catch (err) {
      alert("Save failed: " + err.message);
    }
    setSaving(false);
  };

  return (
    <div className="flex flex-col h-full relative">
      <div className="bg-white border-b border-stone-200 px-3 py-2 flex items-center gap-2">
        <button onClick={onBack}
          className="px-2.5 py-2 text-sm font-semibold text-stone-600 hover:text-stone-900 active:bg-stone-100 rounded-lg">
          ← Back
        </button>
        <div className="text-sm font-bold text-stone-800">New Customer</div>
      </div>

      <div className="flex-1 overflow-auto px-3 pt-3 pb-24 space-y-4">
        <Field label="Business Name *">
          <input className={inputCls} value={f.business_name}
            onChange={e => set("business_name", e.target.value)}
            onFocus={e => e.target.select()}
            placeholder="e.g. Corner Market LLC" autoFocus />
        </Field>

        <Field label="Address">
          <input className={inputCls} value={f.address_line1}
            onChange={e => set("address_line1", e.target.value)}
            onFocus={e => e.target.select()}
            placeholder="123 Main St" />
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field label="City">
            <input className={inputCls} value={f.city}
              onChange={e => set("city", e.target.value)}
              onFocus={e => e.target.select()} />
          </Field>
          <Field label="State / Zip">
            <div className="flex gap-2">
              <input className={`${inputCls} w-16 uppercase`} value={f.state}
                onChange={e => set("state", e.target.value.toUpperCase().slice(0, 2))}
                onFocus={e => e.target.select()} maxLength={2} placeholder="VA" />
              <input className={inputCls} value={f.postal_code}
                onChange={e => set("postal_code", e.target.value)}
                onFocus={e => e.target.select()} placeholder="22801" inputMode="numeric" />
            </div>
          </Field>
        </div>

        <Field label="Phone">
          <input type="tel" className={inputCls} value={f.phone}
            onChange={e => set("phone", e.target.value)}
            onFocus={e => e.target.select()}
            placeholder="(540) 555-1234" />
        </Field>

        <Field label="Email">
          <input type="email" className={inputCls} value={f.email}
            onChange={e => set("email", e.target.value)}
            onFocus={e => e.target.select()}
            placeholder="contact@example.com" />
        </Field>

        <Field label="Notes">
          <textarea rows={3} className={inputCls} value={f.notes}
            onChange={e => set("notes", e.target.value)} />
        </Field>
      </div>

      <div className="absolute bottom-0 inset-x-0 bg-white border-t border-stone-200 px-3 py-3 flex gap-2">
        <button onClick={onBack}
          className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200">
          Cancel
        </button>
        <button onClick={handleSave} disabled={!canSave || saving}
          className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
          {saving ? "Saving…" : "Create Customer"}
        </button>
      </div>
    </div>
  );
}

// ─── Order builder ────────────────────────────────────────────────────

function OrderBuilder({ customer, lines, setLines, onChangeCustomer, onSaved }) {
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

  const [status, setStatus] = useState(null); // { type, upc, message }
  const [staging, setStaging] = useState(null); // { item, qty, case_price }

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
      setStatus({ type: "notfound", upc, message: "Not in system — add it via Receive first." });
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

  // ─── Staging / add-to-order ───────────────────────────────────────
  const openStaging = (item) => {
    const defaultPrice = item.wholesale_case_price != null
      ? Number(item.wholesale_case_price).toFixed(2) : "";
    setStaging({ item, qty: "1", case_price: defaultPrice });
  };

  // Custom line — no backing item, just a typed description.
  const openCustomStaging = () => {
    setStatus(null);
    setBarcode("");
    setSearchResults([]);
    setStaging({ custom: true, description: "", qty: "1", case_price: "" });
  };

  const commitLine = () => {
    if (!staging) return;
    const qty = parseInt(staging.qty) || 0;
    const priceRaw = String(staging.case_price || "").replace(/[^0-9.]/g, "");
    const case_price = priceRaw === "" ? null : Number(Number(priceRaw).toFixed(2));
    if (qty <= 0) { showToast("Enter a qty first", "red"); return; }

    let line;
    if (staging.custom) {
      const desc = staging.description?.trim();
      if (!desc) { showToast("Enter a description first", "red"); return; }
      line = {
        key: `custom-${Date.now()}`,
        is_custom: true,
        item_id: null,
        item_name: desc,
        item_size: null,
        case_size: null,
        mfg_name: null,
        warehouse_location: null,
        cases_ordered: qty,
        case_price,
        unit_price: null,
      };
    } else {
      const cs = parseInt(staging.item.case_size) || null;
      const unit_price = case_price != null && cs ? Number((case_price / cs).toFixed(4)) : null;
      line = {
        key: `${staging.item.id}-${Date.now()}`,
        is_custom: false,
        item_id: staging.item.id,
        item_name: staging.item.name,
        item_size: staging.item.size,
        case_size: cs,
        mfg_name: staging.item._mfg_name || null,
        warehouse_location: staging.item.warehouse_location || null,
        cases_ordered: qty,
        case_price,
        unit_price,
      };
    }
    setLines(prev => [line, ...prev]);
    setStaging(null);
    setBarcode("");
    setStatus(null);
    showToast(`Added ${qty} × ${line.item_name}`);
    focusScan();
  };

  const removeLine = (key) => setLines(prev => prev.filter(l => l.key !== key));

  // ─── Save order ───────────────────────────────────────────────────
  const total = lines.reduce((s, l) =>
    s + (l.case_price != null ? l.case_price * l.cases_ordered : 0), 0);

  const handleSaveOrder = async () => {
    if (!lines.length || saving) return;
    setSaving(true);
    try {
      const [order] = await qry("wholesale_orders", {
        insert: {
          status: "saved",
          customer_id: customer.id,
          customer_name: customer.business_name,
          customer_address: [customer.address_line1, [customer.city, customer.state].filter(Boolean).join(", "), customer.postal_code].filter(Boolean).join("\n") || null,
          customer_phone: customer.phone || null,
          customer_email: customer.email || null,
          created_by: "MobileWholesale",
          total_amount: Number(total.toFixed(2)),
        },
      });
      const rows = lines.map(l => ({
        order_id: order.id,
        item_id: l.item_id,
        item_name: l.item_name,
        item_size: l.item_size,
        case_size: l.case_size,
        mfg_name: l.mfg_name,
        warehouse_location: l.warehouse_location,
        cases_ordered: l.cases_ordered,
        unit_price: l.unit_price,
        case_price: l.case_price,
        line_total: l.case_price != null ? Number((l.case_price * l.cases_ordered).toFixed(2)) : null,
        is_custom: !!l.is_custom,
      }));
      await qry("wholesale_order_items", { insert: rows });
      onSaved(order.id);
    } catch (err) {
      alert("Save failed: " + err.message);
    }
    setSaving(false);
  };

  // ─── Render ───────────────────────────────────────────────────────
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
              <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-white text-sm">{cameraError}</div>
            )}
          </div>
        </div>
      )}

      {/* Customer bar */}
      <div className="bg-white border-b border-stone-200 px-3 py-2 shrink-0 flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-[10px] font-bold text-stone-400 uppercase tracking-wider">Customer</div>
          <div className="text-sm font-bold text-stone-800 truncate">{customer?.business_name || "—"}</div>
        </div>
        <button onClick={onChangeCustomer}
          className="shrink-0 text-xs font-semibold text-amber-700 px-2 py-1 rounded hover:bg-amber-50">
          Change
        </button>
      </div>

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
        <button type="button" onClick={openCustomStaging}
          className="w-full py-2 rounded-xl text-xs font-bold text-stone-700 bg-stone-100 border border-dashed border-stone-300 active:bg-stone-200">
          ✎ Add Custom Line (no item)
        </button>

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
        {staging && (
          <div className="px-3 pt-3">
            <div className="bg-white border-2 border-amber-400 rounded-xl overflow-hidden">
              <div className="px-3 py-2 bg-amber-50 border-b border-amber-200">
                {staging.custom ? (
                  <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700">Custom Line</div>
                ) : (
                  <>
                    <div className="text-sm font-bold text-stone-800">{staging.item.name}</div>
                    <div className="text-[11px] text-stone-500">
                      {[staging.item._mfg_name, staging.item.size, staging.item.upc].filter(Boolean).join(" · ")}
                    </div>
                  </>
                )}
              </div>
              <div className="p-3 space-y-3">
                {staging.custom && (
                  <Field label="Description">
                    <input type="text"
                      value={staging.description}
                      onChange={e => setStaging(s => ({ ...s, description: e.target.value }))}
                      onFocus={e => e.target.select()}
                      placeholder="e.g. Delivery fee, special order…"
                      autoFocus
                      className={inputCls} />
                  </Field>
                )}
                <Field label="Qty (cases)">
                  <QtyStepper value={staging.qty}
                    onChange={(v) => setStaging(s => ({ ...s, qty: v }))} />
                </Field>
                <Field label="Case Price">
                  <div className="relative">
                    <span className="absolute left-3 top-1/2 -translate-y-1/2 text-stone-400">$</span>
                    <input type="number" step="0.01" inputMode="decimal"
                      value={staging.case_price}
                      onChange={e => setStaging(s => ({ ...s, case_price: e.target.value }))}
                      onFocus={e => e.target.select()}
                      onBlur={e => {
                        const n = Number(e.target.value);
                        if (e.target.value !== "" && Number.isFinite(n)) {
                          setStaging(s => ({ ...s, case_price: n.toFixed(2) }));
                        }
                      }}
                      placeholder="0.00"
                      className={`${inputCls} pl-7`} />
                  </div>
                </Field>
                <div className="flex gap-2 pt-1">
                  <button onClick={() => { setStaging(null); focusScan(); }}
                    className="px-4 py-3 bg-stone-100 text-stone-700 rounded-xl text-sm font-bold active:bg-stone-200">
                    Cancel
                  </button>
                  <button onClick={commitLine}
                    className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700">
                    Add to Order
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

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
            Order Lines ({lines.length})
          </div>
          {lines.length === 0 ? (
            <div className="text-center text-stone-400 text-sm py-8">
              <div className="text-4xl mb-2">🛒</div>
              <p>Scan an item to add the first line.</p>
            </div>
          ) : (
            <div className="space-y-1.5">
              {lines.map(l => (
                <div key={l.key} className="bg-white border border-stone-200 rounded-lg px-3 py-2 flex items-start gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-sm font-semibold text-stone-800 truncate">{l.item_name}</div>
                    <div className="text-[11px] text-stone-500 truncate">
                      {[l.mfg_name, l.item_size].filter(Boolean).join(" · ") || "—"}
                    </div>
                    <div className="text-xs mt-0.5">
                      <span className="font-bold text-stone-700">{l.cases_ordered} cs</span>
                      {l.case_price != null && (
                        <>
                          <span className="text-stone-400"> × </span>
                          <span className="text-stone-700">{fmt$(l.case_price)}</span>
                          <span className="text-stone-400"> = </span>
                          <span className="font-bold text-green-700">{fmt$(l.cases_ordered * l.case_price)}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <button onClick={() => removeLine(l.key)}
                    className="shrink-0 w-7 h-7 flex items-center justify-center text-stone-300 hover:text-red-500">
                    ×
                  </button>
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
          <div className="text-xl font-bold text-stone-800 tabular-nums">{fmt$(total)}</div>
        </div>
        <button onClick={handleSaveOrder} disabled={!lines.length || saving}
          className="flex-1 py-3 bg-green-600 text-white rounded-xl text-base font-bold active:bg-green-700 disabled:opacity-50">
          {saving ? "Saving…" : `Save Order (${lines.length})`}
        </button>
      </div>
    </div>
  );
}

// ─── Saved confirmation ───────────────────────────────────────────────

function SavedConfirm({ orderId, customer, onNew }) {
  return (
    <div className="flex flex-col h-full items-center justify-center p-6 text-center">
      <div className="text-6xl mb-3">✓</div>
      <div className="text-xl font-bold text-stone-800 mb-1">Order Saved</div>
      <div className="text-sm text-stone-500 mb-1">Order #{orderId}</div>
      <div className="text-sm text-stone-600 mb-6">{customer?.business_name}</div>
      <button onClick={onNew}
        className="w-full max-w-xs py-3 bg-amber-600 text-white rounded-xl text-base font-bold active:bg-amber-700">
        + Start New Order
      </button>
      <a href="#m"
        className="mt-3 text-sm text-stone-500 hover:text-stone-800 underline underline-offset-2">
        Back to dashboard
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
