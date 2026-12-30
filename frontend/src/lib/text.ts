/** Texte comparable pour une recherche : sans majuscules ni accents (« pate » trouve « Pâte », « boeuf » trouve « Bœuf »). */
export function searchKey(s: string): string {
  return s.toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").normalize("NFD").replace(/\p{Diacritic}/gu, "").trim();
}
