import { lazy, Suspense, type KeyboardEvent } from "react";
import { Pencil } from "lucide-react";
import { canEditItem } from "../admin/CatalogBits";
import { useIngredients } from "../api/queries";
import type { Ingredient } from "../api/types";
import { useCurrentUser } from "../auth/AuthContext";
import Modal from "./Modal";
import { Spinner } from "./ui";

// Formulaire chargé seulement quand on ouvre une fiche
const IngredientSheet = lazy(() => import("../admin/IngredientSheet"));

/** L'administration modifie tout, les autres seulement ce qu'ils ont ajouté (le serveur vérifie aussi). */
function useCanEdit() {
  const me = useCurrentUser();
  return (ing: Ingredient) => canEditItem(ing, me.is_admin ? "admin" : "user", me.id);
}

/**
 * Nom d'un aliment sur lequel on appuie pour ouvrir sa fiche ; le crayon dit qu'elle est modifiable.
 * Un « span » et pas un bouton : un nom long passe à la ligne au milieu du texte qui le suit.
 */
export function FoodName({ ingredient, onOpen }: { ingredient: Ingredient; onOpen: (ing: Ingredient) => void }) {
  const editable = useCanEdit()(ingredient);
  return (
    <span
      role="button"
      tabIndex={0}
      title={editable ? "Modifier la fiche" : "Voir la fiche"}
      className="cursor-pointer rounded py-1 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:text-brand-700 hover:decoration-brand-500"
      onClick={() => onOpen(ingredient)}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        onOpen(ingredient);
      }}
    >
      {ingredient.nom}
      {editable && <Pencil className="ml-1 inline h-3 w-3 align-baseline text-slate-400" aria-hidden />}
    </span>
  );
}

/** La fiche par-dessus la page : modifiable ou en lecture seule, refermée une fois enregistrée. */
export function FoodSheetModal({ ingredient, onClose }: { ingredient: Ingredient; onClose: () => void }) {
  const canEdit = useCanEdit();
  // Relue dans le catalogue : un nutriment ajouté dans la fiche s'y affiche tout de suite
  const current = useIngredients().byId.get(ingredient.id) ?? ingredient;
  const editable = canEdit(current);
  return (
    <Modal title={current.nom} onClose={onClose} wide>
      <Suspense fallback={<Spinner />}>
        {editable && (
          <p className="mb-4 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
            {current.valide
              ? "Fiche partagée par tout le monde : une correction change aussi les repas déjà notés, les tiens et ceux des autres."
              : "Une correction change aussi les repas déjà notés avec cet aliment."}
          </p>
        )}
        {/* Pas de suppression ici : un aliment déjà mangé ne peut pas être supprimé */}
        <IngredientSheet ingredient={current} editable={editable} onSaved={onClose} />
      </Suspense>
    </Modal>
  );
}
