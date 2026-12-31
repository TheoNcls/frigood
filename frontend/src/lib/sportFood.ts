import type { FridgeItem, Ingredient, Recipe } from "../api/types";
import { expiryInfo, fridgeItemName } from "./fridge";
import { fmt, ingredientMacros, preparationPortionMacros, recipeMacros, type Macros } from "./nutrition";

// Repères : position commune ACSM / Academy of Nutrition and Dietetics / Dietitians of Canada, 2016 (J Acad Nutr Diet 116:501)
const PROTEIN_G_KG = 0.3;                // après, dans les 2 h
export const AFTER_HOURS = 2;

/** Glucides avant l'effort (1 à 4 g/kg, 1 à 4 h avant, au-delà d'une heure) : le bas de la fourchette, le plus facile à digérer. */
export function carbsBefore(minutes: number, weight: number): number {
  if (minutes <= 60) return 0;
  return Math.round((weight * (minutes <= 90 ? 1 : 2)) / 5) * 5;
}

/** Glucides pendant l'effort ; rien sous 75 min. */
export function carbsDuring(minutes: number): string | null {
  if (minutes <= 75) return null;
  return minutes <= 150 ? "30 à 60 g de glucides par heure" : "jusqu'à 90 g de glucides par heure";
}

export const proteinAfter = (weight: number) => Math.round(weight * PROTEIN_G_KG);

export interface Suggestion {
  key: string;
  nom: string;
  quantite: string;
  grammes: number;
}

// Riches en glucides, mais pas une collation
const NOT_A_SNACK = /farine|sucre\b|f[ée]cule|ma[ïi]zena|amidon|levure|bouillon|chapelure|[ée]pice|poudre|sauce|moutarde|vinaigre|ketchup|\bail\b|oignon/i;

/** Ce qu'il y a au frigo pour couvrir ce besoin, du plus adapté au moins adapté (3 au plus). */
export function suggest(kind: "gluc" | "prot", need: number, fridge: FridgeItem[], ingredients: Map<number, Ingredient>, recipes: Map<number, Recipe>): Suggestion[] {
  // Avant l'effort : surtout des glucides et peu de gras, plus facile à digérer
  const fits = (m: Macros) => {
    const kcal = m.gluc * 4 + m.prot * 4 + m.lip * 9;
    if (kcal <= 0) return false;
    return kind === "gluc" ? (m.gluc * 4) / kcal >= 0.6 && (m.lip * 9) / kcal <= 0.2 : (m.prot * 4) / kcal >= 0.2;
  };
  const found: (Suggestion & { score: number })[] = [];
  for (const item of fridge) {
    const { days } = expiryInfo(item.date_peremption);
    if (item.quantite <= 0 || (days !== null && days < 0)) continue;
    const nom = fridgeItemName(item, ingredients, recipes);
    let grammes = 0;
    let quantite = "";
    if (item.recipe_id) {
      const recipe = recipes.get(item.recipe_id);
      const portion = item.preparation ? preparationPortionMacros(item.preparation, ingredients) : recipe ? recipeMacros(recipe) : null;
      if (!portion) continue;
      const share = item.preparation ? 1 : 1 / (recipe?.portions || 1);
      if (kind === "gluc" ? !fits(portion) : portion.prot * share < need * 0.6) continue;
      const count = Math.min(1, item.quantite);
      grammes = portion[kind] * share * count;
      quantite = count === 1 ? "1 portion" : `${fmt(count, 1)} portion`;
    } else {
      const ing = item.ingredient_id ? ingredients.get(item.ingredient_id) : undefined;
      if (!ing || NOT_A_SNACK.test(nom)) continue;
      const per100 = ingredientMacros(ing, 100);
      if (per100[kind] < (kind === "gluc" ? 8 : 4) || !fits(per100)) continue;
      const most = Math.min(item.quantite, per100.gluc + per100.prot > 45 ? 120 : 300);   // produit sec, ou frais
      let amount = Math.min(most, (need / per100[kind]) * 100);
      const unit = ing.quantite_defaut;
      if (unit && unit >= 20) {
        const units = Math.min(Math.max(1, Math.round(amount / unit)), Math.floor(item.quantite / unit));
        if (units < 1) continue;
        amount = units * unit;
        quantite = `× ${units}`;
      } else {
        amount = Math.round(amount / 5) * 5;
        quantite = `${fmt(amount)} ${ing.unite ?? "g"}`;
      }
      grammes = (per100[kind] * amount) / 100;
    }
    if (grammes < need * 0.25) continue;
    // Ce qui couvre le mieux le besoin, et ce qui périme bientôt d'abord
    const score = Math.min(1, grammes / need) + (days !== null && days <= 3 ? 0.3 : 0);
    const same = found.find((f) => f.nom === nom);
    if (same) { if (same.score >= score) continue; found.splice(found.indexOf(same), 1); }
    found.push({ key: `${kind}${item.id}`, nom, quantite, grammes: Math.round(grammes), score });
  }
  return found.sort((a, b) => b.score - a.score).slice(0, 3);
}
