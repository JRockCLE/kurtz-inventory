import { useState, useRef, useEffect, useCallback } from "react";

// ─── MobilePhotoEditor ────────────────────────────────────────────────
// Fullscreen editor for a single product photo. Three tools:
//   • Rotate — 90° steps, both directions.
//   • Straighten — ±15° fine rotation via slider.
//   • Crop — draggable rectangle with corner/edge handles.
//
// Transforms compose in this order: rotation → straighten → crop. The
// save handler renders the final image to a canvas at close to source
// resolution and hands the parent a Blob so it can upload + swap the
// URL on the item.

export default function MobilePhotoEditor({ open, src, onCancel, onSave }) {
  const stageRef = useRef(null);
  const imgRef   = useRef(null);
  const previewCanvasRef = useRef(null);

  const [rotation, setRotation] = useState(0);         // 0 | 90 | 180 | 270
  const [straighten, setStraighten] = useState(0);     // -15..15 degrees
  const [cropActive, setCropActive] = useState(false);
  // Crop rect expressed as % of the preview canvas (0..1), so it stays
  // meaningful across resizes / re-renders.
  const [crop, setCrop] = useState(null);              // { x, y, w, h } | null

  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [previewSize, setPreviewSize] = useState({ w: 0, h: 0 });

  // Reset state when the editor opens on a new photo.
  useEffect(() => {
    if (!open) return;
    setRotation(0);
    setStraighten(0);
    setCropActive(false);
    setCrop(null);
    setLoaded(false);
  }, [open, src]);

  // Keep the preview canvas re-rendered on any transform change.
  useEffect(() => {
    if (!open || !loaded) return;
    renderPreview();
  }, [open, loaded, rotation, straighten]);

  // Re-render on stage resize so the preview fills nicely.
  useEffect(() => {
    if (!open) return;
    const onResize = () => { if (loaded) renderPreview(); };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [open, loaded]);

  const renderPreview = useCallback(() => {
    const img = imgRef.current;
    const stage = stageRef.current;
    const canvas = previewCanvasRef.current;
    if (!img || !stage || !canvas) return;

    // Figure out the rotated-image dimensions.
    const rot = ((rotation % 360) + 360) % 360;
    const swap = rot === 90 || rot === 270;
    const baseW = swap ? img.naturalHeight : img.naturalWidth;
    const baseH = swap ? img.naturalWidth  : img.naturalHeight;

    // Fit inside stage (minus some breathing room).
    const stageW = stage.clientWidth  - 24;
    const stageH = stage.clientHeight - 24;
    const scale = Math.min(stageW / baseW, stageH / baseH, 1);
    const w = Math.max(1, Math.round(baseW * scale));
    const h = Math.max(1, Math.round(baseH * scale));

    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(((rotation + straighten) * Math.PI) / 180);
    const drawW = (swap ? img.naturalHeight : img.naturalWidth) * scale;
    const drawH = (swap ? img.naturalWidth  : img.naturalHeight) * scale;
    // We rotated by (rotation + straighten); to render the un-rotated
    // image correctly, pre-apply the 90° rotation via drawImage source
    // vs dest math. Easier: just draw the raw image and let the matrix
    // handle it — translate+rotate puts origin at center, then draw
    // centered on 0,0 with original aspect.
    const renderW = img.naturalWidth * scale;
    const renderH = img.naturalHeight * scale;
    ctx.drawImage(img, -renderW / 2, -renderH / 2, renderW, renderH);
    ctx.restore();

    setPreviewSize({ w, h });
  }, [rotation, straighten]);

  const rotateBy = (delta) => {
    setRotation(r => (((r + delta) % 360) + 360) % 360);
    // Reset crop on rotate — the old rect no longer makes sense.
    setCrop(null);
  };

  const toggleCrop = () => {
    setCropActive(a => {
      const next = !a;
      // Default the crop to a centered rect taking 80% of the preview.
      if (next && !crop && previewSize.w && previewSize.h) {
        setCrop({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
      }
      return next;
    });
  };

  const handleSave = async () => {
    if (saving) return;
    const img = imgRef.current;
    if (!img) return;
    setSaving(true);
    try {
      // Render at full resolution. We work out the final output size as
      // the bounding box of the rotated image, then crop to the user's
      // rect if any.
      const rot = ((rotation % 360) + 360) % 360;
      const swap = rot === 90 || rot === 270;
      const fullW = swap ? img.naturalHeight : img.naturalWidth;
      const fullH = swap ? img.naturalWidth  : img.naturalHeight;

      const outCanvas = document.createElement("canvas");
      outCanvas.width  = fullW;
      outCanvas.height = fullH;
      const ctx = outCanvas.getContext("2d");
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, fullW, fullH);
      ctx.save();
      ctx.translate(fullW / 2, fullH / 2);
      ctx.rotate(((rotation + straighten) * Math.PI) / 180);
      ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2);
      ctx.restore();

      // Apply the crop in source coordinates if the user defined one.
      let finalCanvas = outCanvas;
      if (crop && crop.w > 0 && crop.h > 0) {
        const sx = Math.round(crop.x * fullW);
        const sy = Math.round(crop.y * fullH);
        const sw = Math.max(1, Math.round(crop.w * fullW));
        const sh = Math.max(1, Math.round(crop.h * fullH));
        const cropped = document.createElement("canvas");
        cropped.width = sw;
        cropped.height = sh;
        cropped.getContext("2d").drawImage(outCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
        finalCanvas = cropped;
      }

      const blob = await new Promise(resolve =>
        finalCanvas.toBlob(b => resolve(b), "image/jpeg", 0.88));
      if (!blob) throw new Error("Could not encode image");
      await onSave?.(blob);
    } catch (err) {
      alert("Could not save: " + err.message);
    }
    setSaving(false);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[120] bg-black flex flex-col select-none">
      {/* Header */}
      <div className="shrink-0 flex items-center justify-between px-3 py-2 bg-black/70 text-white">
        <button type="button" onClick={onCancel} disabled={saving}
          className="px-3 py-2 rounded-lg bg-white/10 active:bg-white/20 text-sm font-semibold disabled:opacity-50">
          Cancel
        </button>
        <div className="text-sm font-semibold">Edit Photo</div>
        <button type="button" onClick={handleSave} disabled={saving || !loaded}
          className="px-3 py-2 rounded-lg bg-green-600 active:bg-green-700 text-sm font-bold disabled:opacity-50">
          {saving ? "Saving…" : "Save"}
        </button>
      </div>

      {/* Stage */}
      <div ref={stageRef} className="flex-1 relative overflow-hidden flex items-center justify-center">
        {/* Hidden source image — used as the drawImage input */}
        <img ref={imgRef} src={src} alt="" crossOrigin="anonymous"
          className="hidden"
          onLoad={() => { setLoaded(true); setTimeout(() => renderPreview(), 0); }} />

        {!loaded && (
          <div className="absolute inset-0 flex items-center justify-center text-white/60 text-sm">
            Loading…
          </div>
        )}
        <canvas ref={previewCanvasRef} className="bg-black" />

        {/* Crop overlay sits on top of the canvas */}
        {cropActive && crop && previewSize.w > 0 && (
          <CropOverlay
            previewSize={previewSize}
            crop={crop}
            onChange={setCrop} />
        )}
      </div>

      {/* Toolbar */}
      <div className="shrink-0 bg-stone-900 text-white px-3 py-3 space-y-3">
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => rotateBy(-90)} disabled={saving}
            className="flex-1 py-2 rounded-lg bg-white/10 active:bg-white/20 text-sm font-bold disabled:opacity-50">
            ↺ Rotate Left
          </button>
          <button type="button" onClick={() => rotateBy(90)} disabled={saving}
            className="flex-1 py-2 rounded-lg bg-white/10 active:bg-white/20 text-sm font-bold disabled:opacity-50">
            ↻ Rotate Right
          </button>
          <button type="button" onClick={toggleCrop} disabled={saving}
            className={`flex-1 py-2 rounded-lg text-sm font-bold disabled:opacity-50 ${
              cropActive ? "bg-amber-600 active:bg-amber-700" : "bg-white/10 active:bg-white/20"
            }`}>
            ✂ Crop
          </button>
        </div>
        <div>
          <div className="flex items-center justify-between text-[11px] text-stone-300 mb-1">
            <span>Straighten</span>
            <span className="tabular-nums font-mono">{straighten.toFixed(1)}°</span>
          </div>
          <div className="flex items-center gap-2">
            <input type="range" min={-15} max={15} step={0.5}
              value={straighten}
              onChange={e => setStraighten(parseFloat(e.target.value))}
              className="flex-1 accent-amber-500" />
            <button type="button" onClick={() => setStraighten(0)} disabled={straighten === 0}
              className="px-2 py-1 text-[11px] font-bold text-stone-300 bg-white/10 rounded active:bg-white/20 disabled:opacity-30">
              Reset
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── CropOverlay ──────────────────────────────────────────────────────
// Positioned absolutely on top of the preview canvas. Values in `crop`
// are fractions (0..1) of the preview canvas size; rendering converts
// to px.

function CropOverlay({ previewSize, crop, onChange }) {
  const [drag, setDrag] = useState(null); // { mode, startX, startY, startCrop }

  const toPx = (c) => ({
    x: Math.round(c.x * previewSize.w),
    y: Math.round(c.y * previewSize.h),
    w: Math.round(c.w * previewSize.w),
    h: Math.round(c.h * previewSize.h),
  });
  const r = toPx(crop);

  const beginDrag = (mode) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    const touch = e.touches?.[0] || e;
    setDrag({
      mode,
      startX: touch.clientX,
      startY: touch.clientY,
      startCrop: { ...crop },
    });
  };

  useEffect(() => {
    if (!drag) return;
    const onMove = (e) => {
      const touch = e.touches?.[0] || e;
      const dx = (touch.clientX - drag.startX) / previewSize.w;
      const dy = (touch.clientY - drag.startY) / previewSize.h;
      const c = { ...drag.startCrop };
      const min = 0.05;
      const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
      if (drag.mode === "move") {
        c.x = clamp(c.x + dx, 0, 1 - c.w);
        c.y = clamp(c.y + dy, 0, 1 - c.h);
      } else {
        // Resize from one of 8 handles. Mode is like "nw", "n", "ne", etc.
        if (drag.mode.includes("w")) {
          const right = c.x + c.w;
          const newX = clamp(c.x + dx, 0, right - min);
          c.w = right - newX;
          c.x = newX;
        }
        if (drag.mode.includes("e")) {
          c.w = clamp(c.w + dx, min, 1 - c.x);
        }
        if (drag.mode.includes("n")) {
          const bottom = c.y + c.h;
          const newY = clamp(c.y + dy, 0, bottom - min);
          c.h = bottom - newY;
          c.y = newY;
        }
        if (drag.mode.includes("s")) {
          c.h = clamp(c.h + dy, min, 1 - c.y);
        }
      }
      onChange(c);
    };
    const onUp = () => setDrag(null);
    document.addEventListener("mousemove", onMove);
    document.addEventListener("mouseup", onUp);
    document.addEventListener("touchmove", onMove, { passive: false });
    document.addEventListener("touchend", onUp);
    return () => {
      document.removeEventListener("mousemove", onMove);
      document.removeEventListener("mouseup", onUp);
      document.removeEventListener("touchmove", onMove);
      document.removeEventListener("touchend", onUp);
    };
  }, [drag, previewSize.w, previewSize.h, onChange]);

  const handles = [
    { mode: "nw", left: r.x,              top: r.y,              cursor: "nwse-resize" },
    { mode: "n",  left: r.x + r.w / 2,    top: r.y,              cursor: "ns-resize"   },
    { mode: "ne", left: r.x + r.w,        top: r.y,              cursor: "nesw-resize" },
    { mode: "e",  left: r.x + r.w,        top: r.y + r.h / 2,    cursor: "ew-resize"   },
    { mode: "se", left: r.x + r.w,        top: r.y + r.h,        cursor: "nwse-resize" },
    { mode: "s",  left: r.x + r.w / 2,    top: r.y + r.h,        cursor: "ns-resize"   },
    { mode: "sw", left: r.x,              top: r.y + r.h,        cursor: "nesw-resize" },
    { mode: "w",  left: r.x,              top: r.y + r.h / 2,    cursor: "ew-resize"   },
  ];

  return (
    <div className="absolute pointer-events-none"
      style={{ width: previewSize.w, height: previewSize.h }}>
      {/* Dim outside the crop */}
      <div className="absolute inset-0 bg-black/60" style={{
        clipPath: `polygon(
          0 0, 100% 0, 100% 100%, 0 100%, 0 0,
          ${r.x}px ${r.y}px,
          ${r.x}px ${r.y + r.h}px,
          ${r.x + r.w}px ${r.y + r.h}px,
          ${r.x + r.w}px ${r.y}px,
          ${r.x}px ${r.y}px
        )`,
      }} />
      {/* Crop rect border + move area */}
      <div className="absolute border-2 border-white pointer-events-auto cursor-move"
        style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
        onMouseDown={beginDrag("move")}
        onTouchStart={beginDrag("move")} />
      {/* Handles */}
      {handles.map(h => (
        <div key={h.mode}
          onMouseDown={beginDrag(h.mode)}
          onTouchStart={beginDrag(h.mode)}
          className="absolute w-5 h-5 bg-white border-2 border-stone-800 rounded-sm pointer-events-auto"
          style={{
            left: h.left - 10, top: h.top - 10, cursor: h.cursor,
          }} />
      ))}
    </div>
  );
}
