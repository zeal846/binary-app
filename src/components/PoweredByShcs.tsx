/**
 * App footer line — rendered at the extreme bottom of every page.
 * © Powered by SHCS — colorful gradient so the brand mark is clearly visible
 * in both light and dark themes.
 */
export function PoweredByShcs() {
  return (
    <p className="pb-3 pt-2 text-center">
      <span className="inline-block bg-gradient-to-r from-amber-300 via-rose-400 to-emerald-400 bg-clip-text text-[10px] font-extrabold uppercase tracking-[0.3em] text-transparent drop-shadow-[0_0_10px_rgba(245,196,81,0.35)]">
        © Powered by SHCS
      </span>
    </p>
  );
}
