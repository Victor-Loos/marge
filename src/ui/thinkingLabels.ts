import type { ThinkingMode } from "../types";

export const THINKING_MODE_LABELS: Readonly<Record<ThinkingMode, string>> = {
  default: "Par défaut du modèle",
  disabled: "Désactivé : réponse rapide",
  enabled: "Activé",
};

export const THINKING_MODE_HINTS: Readonly<Record<ThinkingMode, string>> = {
  default: "Laisse le serveur choisir le raisonnement, sans paramètre supplémentaire.",
  disabled: "Demande une réponse sans raisonnement pour réduire l’attente, si le modèle le permet.",
  enabled: "Demande du raisonnement, utile pour les tâches complexes. La génération peut prendre plus de temps.",
};
