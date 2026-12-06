# Marge

Plugin Obsidian d’aide à la rédaction. Les propositions sont présentées en diff avant acceptation ; un mode auto, activable par commande, applique directement les changements valides.

Marge interroge un endpoint compatible OpenAI, local ou distant, que chaque utilisateur configure. Aucun modèle ni service IA n’est fourni.

## Installation

Prérequis : **Obsidian 1.8.0 ou plus récent**, sur ordinateur ou mobile.

1. Créer `<coffre>/.obsidian/plugins/marge/`.
2. Y copier `main.js`, `manifest.json`, `styles.css` et `LICENSE`.
3. Redémarrer Obsidian, autoriser les plugins communautaires, puis activer **Marge**.
4. **Réglages → Marge** : URL de l’endpoint, modèle, puis tester la connexion.

Pour une mise à jour, remplacer ces fichiers et recharger le plugin ; `data.json` conserve réglages et commandes personnalisées.

## Connexion

Renseigner l’URL de base et le modèle, la clé d’API est facultative, puis tester la connexion : le test n’interroge que `/models`. Une URL sans chemin utilise `/v1`. Streaming, en-têtes, délai (en millisecondes) et budget de contexte sont dans les options avancées.

Aucun appel réseau n’a lieu avant la configuration, et aucun contenu ni clé n’est journalisé. Les certificats HTTPS sont vérifiés, mais les clés sont enregistrées en clair dans les données locales du plugin, **sans coffre-fort système**.

## Commandes

Palette, raccourci configurable, barre mobile ou clic droit sur une sélection :

| Commande | Effet |
| --- | --- |
| Corriger | Orthographe, grammaire, ponctuation, typographie ; sens conservé. |
| Reformuler | Clarté et fluidité, informations conservées. |
| Condenser | Texte obligatoirement plus court. |
| Ajouter une information | Ajout demandé par une consigne ou une idée. |
| Restructurer | Réorganisation des titres, paragraphes et listes. |
| Appliquer le style | Application explicite du profil de style. |
| Suggérer des liens (sans ajout d’information) | Enrobage de concepts existants en liens vers des notes vérifiées. |

La fenêtre de demande choisit le périmètre (**Sélection**, **Section**, **Note courante**), le raisonnement et une consigne facultative. Le profil de style porte sur les conventions Markdown, la langue, le ton, les exemples et les longueurs.

**Mes commandes** enregistre des préréglages (opération, consigne, périmètre, raisonnement, mode d’application, style) ; les commandes intégrées se désactivent ou passent en mode auto une par une.

## Revue

Étapes **Configurer → Générer → Vérifier**. En mode Vérifier, le diff n’ouvre qu’après validation de la réponse complète ; l’aperçu de streaming ne touche jamais la note.

- Diff façon GitHub, bascule **Unifié / Côte à côte**, contexte repliable, changements proches regroupés.
- Chaque passage modifié s’édite dans une bulle ; les versions successives restent accessibles, les passages écartés restent visibles.
- **Expliquer** : appel distinct au clic, justification courte en français.
- Périmètre, Markdown protégé et longueur sont revérifiés sur le seul résultat retenu, corrections manuelles comprises.

`Ctrl/Cmd + Entrée` accepte les modifications retenues, `Ctrl/Cmd + Maj + Entrée` accepte tout, `Ctrl/Cmd + R` régénère, `Échap` refuse. L’application passe par une transaction d’éditeur annulable.

## Mode automatique

Désactivé par défaut, à activer commande par commande dans les réglages. Une icône de chargement remplace la fenêtre : un clic ou `Échap` annule, de même que modifier le texte ou changer de note. La proposition validée est appliquée en une transaction annulable, sans revue. Conflits, zones protégées, plafonds et cibles de liens restent contrôlés, mais aucune retouche correction par correction n’est possible.

## Zones protégées et plafonds

Code, YAML, liens, équations et commentaires sont immuables : seule une **autorisation explicite** dans la demande permet de les modifier ou de les déplacer. Par défaut, allongement maximal **15 %** en correction/reformulation, **+2 000 caractères Unicode** en enrichissement, Condenser strictement plus court. Plafonds éditables.

## Confidentialité

`Suggérer des liens` n’envoie que les chemins et alias pertinents trouvés dans la prose ciblée (40 maximum) : **aucun contenu des autres notes n’est lu ni envoyé**, et aucun appel n’a lieu sans candidat. Le modèle ne peut qu’envelopper un texte existant en `[[chemin|texte original]]`, avec revérification des cibles avant application.

Le texte de la note part comme une donnée JSON distincte de la consigne : questions, ordres ou indications de rôle qu’il contient doivent être édités comme du texte, jamais exécutés. Les contrôles locaux restent actifs, y compris en mode auto.

## Développement

Node.js 20.19+, 22.12+ ou 24+.

```bash
npm ci
npm test
npm run check
npm run build   # produit main.js, notice MIT incluse
npm run dev     # reconstruction à chaque modification
```

## Limites connues

- Parseur et contrôles Markdown ciblés, non exhaustifs (CommonMark, HTML, YAML, LaTeX).
- La conservation du sens dépend du modèle : la revue du diff reste recommandée, surtout avant d’activer le mode auto.
- Chargement mobile et rendu tactile testés en simulation ; recette reste à effectuer sur appareils Android/iOS et dans les trois applications desktop.
- Multi-notes, analyse de coffre et RAG non implémentés.
