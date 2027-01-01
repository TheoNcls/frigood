export const euros = (n: number) => `${n.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
/** Sans les centimes, pour une somme ou une estimation. */
export const eurosRound = (n: number) => `${Math.round(n).toLocaleString("fr-FR")} €`;
export const prixLabel = (prix: number, unite: string) => `${euros(prix)}${unite === "kg" ? "/kg" : ""}`;
