import L from "leaflet";
import type { MapBase } from "./mapBases";

/** Fond de carte. Un carreau non reçu resterait gris : redemandé deux fois, un peu plus tard. */
export function baseLayer(b: MapBase): L.TileLayer {
  const layer = L.tileLayer(b.url, { attribution: b.credit, maxZoom: 19, maxNativeZoom: b.zoom });
  const tries = new WeakMap<HTMLImageElement, number>();
  layer.on("tileerror", ({ tile }: L.TileErrorEvent) => {
    const n = tries.get(tile) ?? 0;
    if (n >= 2) return;
    tries.set(tile, n + 1);
    const { src } = tile;
    window.setTimeout(() => { if (tile.isConnected) tile.src = src; }, 1500 * (n + 1));
  });
  return layer;
}
