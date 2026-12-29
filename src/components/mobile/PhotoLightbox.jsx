import { useEffect, useState } from "react";
import { imgUrl } from "../../lib/helpers";

// ─── PhotoLightbox ────────────────────────────────────────────────────
// Lightweight fullscreen photo viewer for mobile. Opens the photo at
// `initialIndex`, lets the user swipe or tap arrows to browse through
// the rest, and closes via the X, Escape, or a backdrop tap.
//
// Props:
//   open:          boolean
//   photos:        string[] of URLs
//   initialIndex:  which photo to open on (defaults to 0)
//   onClose:       () => void

export default function PhotoLightbox({ open, photos, initialIndex = 0, onClose, onEdit }) {
  const [idx, setIdx] = useState(initialIndex);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => { setIdx(initialIndex); setLoaded(false); }, [initialIndex, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => {
      if (e.key === "Escape") onClose?.();
      else if (e.key === "ArrowRight") setIdx(i => Math.min(photos.length - 1, i + 1));
      else if (e.key === "ArrowLeft")  setIdx(i => Math.max(0, i - 1));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose, photos.length]);

  // Swipe-to-navigate on touch devices.
  const [touchStartX, setTouchStartX] = useState(null);
  const onTouchStart = (e) => setTouchStartX(e.touches[0]?.clientX ?? null);
  const onTouchEnd = (e) => {
    if (touchStartX == null) return;
    const dx = (e.changedTouches[0]?.clientX ?? touchStartX) - touchStartX;
    setTouchStartX(null);
    if (Math.abs(dx) < 40) return;
    if (dx < 0) setIdx(i => Math.min(photos.length - 1, i + 1));
    else        setIdx(i => Math.max(0, i - 1));
  };

  if (!open || !photos?.length) return null;
  const url = photos[idx];
  const canPrev = idx > 0;
  const canNext = idx < photos.length - 1;

  return (
    <div className="fixed inset-0 z-[110] bg-black/95 flex flex-col"
      onClick={onClose}>
      {/* Top bar */}
      <div className="shrink-0 flex items-center justify-between px-3 py-2 text-white"
        onClick={e => e.stopPropagation()}>
        <div className="text-sm font-semibold tabular-nums">
          {photos.length > 1 ? `${idx + 1} / ${photos.length}` : ""}
        </div>
        <div className="flex items-center gap-2">
          {onEdit && (
            <button type="button" onClick={() => onEdit(idx, url)}
              className="px-3 h-10 rounded-lg bg-white/10 active:bg-white/20 text-sm font-semibold">
              Edit
            </button>
          )}
          <button type="button" onClick={onClose}
            aria-label="Close"
            className="w-10 h-10 flex items-center justify-center rounded-lg bg-white/10 active:bg-white/20 text-xl">
            ✕
          </button>
        </div>
      </div>

      {/* Image stage */}
      <div className="flex-1 relative overflow-hidden flex items-center justify-center"
        onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}
        onClick={e => e.stopPropagation()}>
        {!loaded && (
          <div className="absolute inset-0 flex items-center justify-center text-white/60 text-sm">
            Loading…
          </div>
        )}
        <img
          key={url}
          src={imgUrl(url, { width: 1600 })}
          alt=""
          onLoad={() => setLoaded(true)}
          className="max-w-full max-h-full object-contain select-none"
          draggable={false} />

        {/* Prev / next arrows */}
        {canPrev && (
          <button type="button" onClick={() => setIdx(i => Math.max(0, i - 1))}
            aria-label="Previous"
            className="absolute left-2 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/40 text-white text-2xl flex items-center justify-center active:bg-black/70">
            ‹
          </button>
        )}
        {canNext && (
          <button type="button" onClick={() => setIdx(i => Math.min(photos.length - 1, i + 1))}
            aria-label="Next"
            className="absolute right-2 top-1/2 -translate-y-1/2 w-11 h-11 rounded-full bg-black/40 text-white text-2xl flex items-center justify-center active:bg-black/70">
            ›
          </button>
        )}
      </div>

      {/* Thumbnail strip (only when >1 photo) */}
      {photos.length > 1 && (
        <div className="shrink-0 px-2 py-2 flex gap-1.5 overflow-x-auto no-scrollbar"
          onClick={e => e.stopPropagation()}>
          {photos.map((u, i) => (
            <button key={u} type="button" onClick={() => setIdx(i)}
              className={`w-12 h-12 shrink-0 rounded overflow-hidden border-2 ${
                i === idx ? "border-amber-400" : "border-white/20 opacity-60"
              }`}>
              <img src={imgUrl(u, { width: 120 })} alt="" className="w-full h-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
