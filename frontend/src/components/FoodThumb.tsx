import { useState } from "react";
import { usePreferences } from "../lib/preferences";
import { searchKey } from "../lib/text";

// Emoji de secours d'après la catégorie ou le nom (ingrédients sans photo : Claude, saisie manuelle).
// Texte sans accents ; mots entiers pour les plus courts (« eau » n'est pas dans « poireau », ni « riz » dans « chorizo »)
const EMOJI_RULES: [RegExp, string][] = [
  [/pommes? de terre|patates? douce|haricots? verts?|petits? pois|poireau|champignon/, "🥬"],
  [/boisson|\b(eau|eaux|jus|the|thes)\b|soda|sirop|\bcafe|lait (d'|de )?(amande|avoine|soja|riz|coco)/, "🥤"],
  [/fromage|yaourt|yogourt|skyr|creme|beurre|\blait/, "🧀"],
  [/oeuf/, "🥚"],
  [/\bpain|biscotte|brioche|viennoiserie/, "🍞"],
  [/\bpates\b|\briz\b|cereale|avoine|flocon|muesli|quinoa|\bble\b|semoule|farine/, "🌾"],
  [/lentille|\bpois\b|haricot|legumineuse|\bfeve|tofu|soja|tempeh|seitan/, "🫘"],
  [/\bnoix|amande|noisette|cacahu|graine|oleagineux|pate a tartiner/, "🥜"],
  [/huile|matieres? grasse|margarine/, "🫒"],
  [/chocolat|bonbon|confiserie|\bsucre|biscuit|gateau|dessert|\bbarre/, "🍫"],
  [/epice|\bsel\b|poivre\b|sauce|condiment|\bherbe/, "🌶️"],
  [/fruit|\bpomme|banane|orange|citron|fraise|\bpoire|raisin|\bbaie|agrume/, "🍎"],
  [/legume|salade|carotte|tomate|courgette|epinard|\bchou|oignon|poivron|brocoli/, "🥬"],
  [/sardine|\bthon|poisson|jambon|poulet|viande|\bporc|boeuf/, "🍖"],
];

const textOf = (nom: string, categorie?: string | null) => searchKey(`${categorie ?? ""} ${nom}`);

export function foodEmoji(nom: string, categorie?: string | null): string {
  const text = textOf(nom, categorie);
  return EMOJI_RULES.find(([re]) => re.test(text))?.[1] ?? "🥗";
}

/** Rayons du magasin, dans l'ordre où la liste de courses les montre. */
export const RAYONS = ["Fruits et légumes", "Frais", "Viande et poisson", "Boulangerie", "Épicerie", "Boissons", "Surgelés", "Autres"] as const;
const RAYON_EMOJI: Record<string, (typeof RAYONS)[number]> = {
  "🍎": "Fruits et légumes", "🥬": "Fruits et légumes", "🧀": "Frais", "🥚": "Frais", "🍖": "Viande et poisson", "🍞": "Boulangerie",
  "🌾": "Épicerie", "🫘": "Épicerie", "🥜": "Épicerie", "🫒": "Épicerie", "🍫": "Épicerie", "🌶️": "Épicerie", "🥤": "Boissons",
};

export function rayon(nom: string, categorie?: string | null): (typeof RAYONS)[number] {
  const text = textOf(nom, categorie);
  if (/surgele/.test(text)) return "Surgelés";
  if (/conserve|\bbocal|concasse|coulis|compote|lait de coco/.test(text)) return "Épicerie";
  if (/tofu|tempeh|seitan|\bfrais\b|\bfraiche/.test(text)) return "Frais";
  return RAYON_EMOJI[foodEmoji(nom, categorie)] ?? "Autres";
}

const SIZES = { sm: "h-9 w-9 text-lg", md: "h-12 w-12 text-2xl", lg: "h-28 w-28 text-5xl" } as const;

export default function FoodThumb({ nom, categorie, imageUrl, size = "sm", recipe = false }: {
  nom: string;
  categorie?: string | null;
  imageUrl?: string | null;
  size?: keyof typeof SIZES;
  recipe?: boolean;
}) {
  const { showPhotos } = usePreferences();
  const [status, setStatus] = useState<"loading" | "loaded" | "failed">("loading");
  // Photos désactivées : pas de balise <img>, donc rien n'est téléchargé
  const showImage = showPhotos && !!imageUrl && status !== "failed";

  // L'emoji reste visible tant que la photo n'est pas chargée : une image lente ou introuvable
  // (le serveur d'OpenFoodFacts ne répond parfois pas du tout) ne laisse jamais de case vide
  return (
    <span
      className={`${SIZES[size]} relative flex shrink-0 items-center justify-center overflow-hidden rounded-xl ${
        status === "loaded" && showImage ? "bg-white ring-1 ring-slate-200" : "bg-slate-100"
      }`}
    >
      <span aria-hidden className={status === "loaded" && showImage ? "invisible" : ""}>
        {recipe ? "🍽️" : foodEmoji(nom, categorie)}
      </span>
      {showImage && (
        <img
          src={imageUrl}
          alt=""
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          className={`absolute inset-0 h-full w-full object-contain transition-opacity duration-200 ${
            status === "loaded" ? "opacity-100" : "opacity-0"
          }`}
          onLoad={() => setStatus("loaded")}
          onError={() => setStatus("failed")}
        />
      )}
    </span>
  );
}
