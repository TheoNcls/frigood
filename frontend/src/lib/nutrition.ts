import type { Ingredient, MealLog, Moment, Preparation, Recipe } from "../api/types";

export interface Macros {
  cal: number;
  prot: number;
  gluc: number;
  lip: number;
}

export const ZERO: Macros = { cal: 0, prot: 0, gluc: 0, lip: 0 };

export const MOMENTS: Moment[] = ["matin", "midi", "soir", "snack"];

export const MOMENT_LABELS: Record<Moment, string> = {
  matin: "Matin", midi: "Midi", soir: "Soir", snack: "Snack",
};

/** Moment proposé par défaut : matin avant 11 h, midi jusqu'à 16 h, soir ensuite (le snack se choisit à la main). */
export function defaultMoment(hour = new Date().getHours()): Moment {
  if (hour >= 4 && hour < 11) return "matin";
  if (hour >= 11 && hour < 16) return "midi";
  return "soir";
}

export function addMacros(a: Macros, b: Macros): Macros {
  return { cal: a.cal + b.cal, prot: a.prot + b.prot, gluc: a.gluc + b.gluc, lip: a.lip + b.lip };
}

function scale(m: Macros, f: number): Macros {
  return { cal: m.cal * f, prot: m.prot * f, gluc: m.gluc * f, lip: m.lip * f };
}

export function ingredientMacros(ing: Ingredient, grams: number): Macros {
  const f = grams / 100;
  return {
    cal: (ing.calories ?? 0) * f,
    prot: (ing.proteines ?? 0) * f,
    gluc: (ing.glucides ?? 0) * f,
    lip: (ing.lipides ?? 0) * f,
  };
}

/** Macros de la recette complète (toutes portions), sans les ingrédients en option. */
export function recipeMacros(recipe: Recipe): Macros {
  return recipe.ingredients.filter((ri) => ri.par_defaut).reduce((acc, ri) => {
    const grams = ri.type_mesure === "unite" ? ri.quantite * (ri.ingredient.quantite_defaut ?? 0) : ri.quantite;
    return addMacros(acc, ingredientMacros(ri.ingredient, grams));
  }, ZERO);
}

/** Ingrédients en g / ml (une préparation, ou la recette en cours d'adaptation). */
export function compositionMacros(items: { ingredient_id: number; quantite: number }[], ingredients: Map<number, Ingredient>): Macros {
  return items.reduce((acc, it) => {
    const ing = ingredients.get(it.ingredient_id);
    return ing ? addMacros(acc, ingredientMacros(ing, it.quantite)) : acc;
  }, ZERO);
}

/** Macros d'une portion d'un plat préparé. */
export function preparationPortionMacros(prep: Preparation, ingredients: Map<number, Ingredient>): Macros {
  return scale(compositionMacros(prep.ingredients, ingredients), 1 / (prep.portions || 1));
}

export function logMacros(
  log: Pick<MealLog, "recipe_id" | "ingredient_id" | "quantite" | "type_mesure"> & { preparation?: Preparation | null },
  ingredients: Map<number, Ingredient>,
  recipes: Map<number, Recipe>,
): Macros {
  const q = log.quantite ?? 0;
  // Part d'un plat préparé : ce qui a réellement été cuisiné
  if (log.preparation) return scale(preparationPortionMacros(log.preparation, ingredients), q || 1);
  if (log.recipe_id) {
    const recipe = recipes.get(log.recipe_id);
    if (!recipe) return ZERO;
    return scale(recipeMacros(recipe), (q || 1) / (recipe.portions || 1));
  }
  if (log.ingredient_id) {
    const ing = ingredients.get(log.ingredient_id);
    if (!ing) return ZERO;
    const grams = log.type_mesure === "unite" ? q * (ing.quantite_defaut ?? 0) : q;
    return ingredientMacros(ing, grams);
  }
  return ZERO;
}

export function totalMacros(logs: MealLog[], ingredients: Map<number, Ingredient>, recipes: Map<number, Recipe>): Macros {
  return logs.reduce((acc, log) => addMacros(acc, logMacros(log, ingredients, recipes)), ZERO);
}

/** Un repas noté, en deux morceaux : le nom et la quantité. */
export function logParts(log: MealLog, ingredients: Map<number, Ingredient>, recipes: Map<number, Recipe>): { nom: string; quantite: string } {
  const q = log.quantite ?? 0;
  if (log.recipe_id) {
    const r = recipes.get(log.recipe_id);
    return { nom: `${r?.nom ?? "?"}${log.preparation?.adaptee ? " (ma version)" : ""}`, quantite: `× ${fmt(q || 1, 1)} portion(s)` };
  }
  const ing = log.ingredient_id ? ingredients.get(log.ingredient_id) : undefined;
  return {
    nom: ing?.nom ?? "?",
    quantite: log.type_mesure === "unite" ? `× ${fmt(q, 1)} unité(s)` : `${fmt(q)} ${ing?.unite ?? "g"}`,
  };
}

export function describeLog(log: MealLog, ingredients: Map<number, Ingredient>, recipes: Map<number, Recipe>): string {
  const { nom, quantite } = logParts(log, ingredients, recipes);
  return `${nom} ${quantite}`;
}

export function fmt(n: number, decimals = 0): string {
  return n.toLocaleString("fr-FR", { maximumFractionDigits: decimals, minimumFractionDigits: 0 });
}
