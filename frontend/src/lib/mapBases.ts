const IGN = (layer: string, format: string) =>
  `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;
const OSM = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';
const IGN_CREDIT = '© <a href="https://cartes.gouv.fr" target="_blank" rel="noreferrer">IGN</a>';

export interface MapBase {
  label: string;
  url: string;
  zoom: number;
  credit: string;
  france: boolean;
}

/** Fonds gratuits et sans clé. Ceux de l'IGN ne couvrent que la France. */
export const BASES = {
  plan: { label: "Plan", url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", zoom: 19, credit: OSM, france: false },
  relief: {
    label: "Relief", url: "https://a.tile.opentopomap.org/{z}/{x}/{y}.png", zoom: 17, france: false,
    credit: `${OSM}, SRTM · <a href="https://opentopomap.org" target="_blank" rel="noreferrer">OpenTopoMap</a> (CC-BY-SA)`,
  },
  ign: { label: "IGN", url: IGN("GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2", "png"), zoom: 19, credit: IGN_CREDIT, france: true },
  satellite: { label: "Satellite", url: IGN("ORTHOIMAGERY.ORTHOPHOTOS", "jpeg"), zoom: 19, credit: IGN_CREDIT, france: true },
} satisfies Record<string, MapBase>;
export type BaseKey = keyof typeof BASES;

/** Altitudes du terrain pour la vue 3D : gratuites et sans clé, à 5 m près en France, 30 m ailleurs dans le monde. */
export const TERRAIN = {
  url: "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp",
  credit: 'Relief : <a href="https://mapterhorn.com/attribution" target="_blank" rel="noreferrer">Mapterhorn</a>',
};

// Contour simplifié de la France métropolitaine [lon, lat]
const FRANCE = [
  [2.5, 51.1], [4.2, 50.0], [5.8, 49.55], [8.2, 48.98], [7.55, 47.55], [6.1, 46.55], [6.0, 46.1], [6.8, 46.4], [7.05, 45.9], [6.65, 45.1], [7.0, 44.2],
  [7.6, 43.75], [9.7, 43.2], [9.6, 41.3], [8.5, 41.3], [6.0, 42.7], [3.2, 42.4], [1.7, 42.45], [-0.6, 42.75], [-1.9, 43.35], [-1.8, 45.5], [-5.3, 47.9],
  [-4.9, 48.8], [-1.9, 49.8], [1.4, 50.3], [1.6, 51.0],
];

export function inFrance(lat: number, lon: number): boolean {
  let inside = false;
  for (let i = 0, j = FRANCE.length - 1; i < FRANCE.length; j = i++) {
    const [xi, yi] = FRANCE[i];
    const [xj, yj] = FRANCE[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Ce qu'il faut dessiner, le même en 2D et en 3D. Chaque ligne : [lat, lon][]. */
export interface MapLines {
  track: { color: string; line: [number, number][] }[];
  outline: [number, number][][];
  removed: [number, number][][];
  highlight: [number, number][][];
}

export interface PlacedPoint {
  i: number;
  at: [number, number];
}

export const HIGHLIGHT = "#1d4ed8";   // portion choisie : absente des rampes et des zones
export const START = "#059669";
export const END = "#0f172a";
