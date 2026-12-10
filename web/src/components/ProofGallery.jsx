import { useState } from 'react';
import { ChevronLeft, ChevronRight, Images } from 'lucide-react';

/**
 * Displays 1–3 proof photos with thumbnail switching so citizens and
 * authorities can inspect every uploaded evidence angle.
 */
export default function ProofGallery({ primaryUrl, proofImages = [], alt = 'Issue evidence' }) {
  const images = Array.from(
    new Set([...(Array.isArray(proofImages) ? proofImages : []), primaryUrl].filter(Boolean)),
  );
  const [index, setIndex] = useState(0);

  if (images.length === 0) return null;
  const activeIndex = Math.min(index, images.length - 1);

  return (
    <div className="bg-gray-100 dark:bg-slate-900">
      <div className="relative">
        <img
          src={images[activeIndex]}
          alt={`${alt} (${activeIndex + 1} of ${images.length})`}
          className="max-h-[420px] w-full object-cover"
        />
        {images.length > 1 && (
          <>
            <span className="absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1 text-xs font-semibold text-white backdrop-blur">
              <Images className="h-3.5 w-3.5" /> {activeIndex + 1} / {images.length}
            </span>
            <button
              type="button"
              onClick={() => setIndex((i) => (i - 1 + images.length) % images.length)}
              aria-label="Previous photo"
              className="absolute left-3 top-1/2 -translate-y-1/2 rounded-full bg-black/55 p-2 text-white backdrop-blur transition-colors hover:bg-black/75"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setIndex((i) => (i + 1) % images.length)}
              aria-label="Next photo"
              className="absolute right-3 top-1/2 -translate-y-1/2 rounded-full bg-black/55 p-2 text-white backdrop-blur transition-colors hover:bg-black/75"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </>
        )}
      </div>

      {images.length > 1 && (
        <div className="flex gap-2 overflow-x-auto border-t border-gray-100 bg-white/90 p-3 dark:border-slate-800 dark:bg-slate-900/90">
          {images.map((url, idx) => (
            <button
              key={url}
              type="button"
              onClick={() => setIndex(idx)}
              className={`h-14 w-14 shrink-0 overflow-hidden rounded-xl ring-2 transition-all ${
                idx === activeIndex
                  ? 'ring-blue-600 dark:ring-blue-400'
                  : 'opacity-70 ring-transparent hover:opacity-100'
              }`}
            >
              <img src={url} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
