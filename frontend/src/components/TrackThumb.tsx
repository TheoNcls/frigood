import { useMemo } from "react";

/** Tracé [[lat, lon], …] mis à l'échelle d'un carré de 100. */
export function trackPath(line: [number, number][] | null | undefined, margin = 12) {
  if (!line || line.length < 2) return null;
  const squeeze = Math.cos((line[0][0] * Math.PI) / 180);
  const pts = line.map(([lat, lon]) => [lon * squeeze, -lat]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const [w, h] = [Math.max(...xs) - x0, Math.max(...ys) - y0];
  const k = (100 - 2 * margin) / Math.max(w, h, 1e-6);
  const at = pts.map(([x, y]) => [50 + (x - x0 - w / 2) * k, 50 + (y - y0 - h / 2) * k]);
  return { d: at.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(""), start: at[0], end: at[at.length - 1] };
}

/** Forme du parcours, dessinée ici : aucun appel à un fournisseur de cartes. */
export default function TrackThumb({ line, icon, className = "h-24 w-24 text-3xl" }: { line: [number, number][] | null; icon: string; className?: string }) {
  const path = useMemo(() => trackPath(line), [line]);
  return (
    <div className={`flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-brand-50 ${className}`} aria-hidden>
      {path ? (
        <svg viewBox="0 0 100 100" className="h-full w-full">
          <path d={path.d} fill="none" stroke="#e5642a" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
          <circle cx={path.end[0]} cy={path.end[1]} r={4} fill="#0f172a" stroke="#fff" strokeWidth={1.5} />
          <circle cx={path.start[0]} cy={path.start[1]} r={4} fill="#059669" stroke="#fff" strokeWidth={1.5} />
        </svg>
      ) : icon}
    </div>
  );
}
