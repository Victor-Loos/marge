import {
  PluginSettingTab,
  Setting,
  setIcon,
  Platform,
  type App,
  type Plugin,
} from "obsidian";
import {
  OpenAIEditorialClient,
  type FetchImplementation,
} from "../openai-client/OpenAIEditorialClient";
import { THINKING_MODES, THINKING_FORMATS, type StyleProfile } from "../types";
import { THINKING_MODE_LABELS } from "../ui/thinkingLabels";
import { appendBuiltInCommandSettings } from "./builtInCommands";
import {
  isValidAdditionalHeaders,
  isValidContextTokens,
  isValidMaxEnrichmentCharacters,
  isValidMaxExpansionPercent,
  isValidTimeoutMs,
  MAX_TIMEOUT_MS,
  type MargeSettings,
} from "./settings";

export interface MargeSettingsHost {
  settings: MargeSettings;
  saveSettings(): Promise<void>;
  manageCustomCommands?(): void;
  createCustomCommand?(): void;
  refreshEditorialCommands?(): void;
}

type SettingsPlugin = Plugin & MargeSettingsHost;

function addSettingsSection(
  containerEl: HTMLElement,
  title: string,
  description: string,
) {
  const section = containerEl.createDiv({ cls: "marge-settings-section" });
  section.createEl("h3", { text: title });
  section.createEl("p", { cls: "marge-settings-note", text: description });
  return section;
}

function addSettingsDetails(
  containerEl: HTMLElement,
  title: string,
  description: string,
) {
  const details = containerEl.createEl("details", {
    cls: "marge-settings-details",
  });
  details.createEl("summary", { text: title });
  details.createEl("p", { cls: "marge-settings-note", text: description });
  return details;
}

function formatTimeoutDuration(timeoutMs: number) {
  const hours = Math.floor(timeoutMs / 3_600_000);
  const minutes = Math.floor((timeoutMs % 3_600_000) / 60_000);
  const seconds = Math.floor((timeoutMs % 60_000) / 1_000);
  const milliseconds = timeoutMs % 1_000;
  return [
    hours > 0 ? `${hours} h` : "",
    minutes > 0 ? `${minutes} min` : "",
    seconds > 0 ? `${seconds} s` : "",
    milliseconds > 0 ? `${milliseconds} ms` : "",
  ]
    .filter((part) => part.length > 0)
    .join(" ");
}

function addOptionalTextSetting(
  containerEl: HTMLElement,
  name: string,
  description: string,
  value: string | undefined,
  update: (value: string | undefined) => void,
  save: () => Promise<void>,
): void {
  new Setting(containerEl)
    .setName(name)
    .setDesc(description)
    .addText((text) =>
      text.setValue(value ?? "").onChange(async (nextValue) => {
        const trimmed = nextValue.trim();
        update(trimmed.length > 0 ? trimmed : undefined);
        await save();
      }),
    );
}

function addOptionalTextAreaSetting(
  containerEl: HTMLElement,
  name: string,
  description: string,
  value: string | undefined,
  update: (value: string | undefined) => void,
  save: () => Promise<void>,
): void {
  new Setting(containerEl)
    .setName(name)
    .setDesc(description)
    .addTextArea((textArea) => {
      textArea.inputEl.rows = 3;
      return textArea.setValue(value ?? "").onChange(async (nextValue) => {
        const trimmed = nextValue.trim();
        update(trimmed.length > 0 ? trimmed : undefined);
        await save();
      });
    });
}

function setOptionalProfileText<K extends keyof StyleProfile>(
  profile: StyleProfile,
  key: K,
  value: StyleProfile[K] | undefined,
): void {
  if (value === undefined) {
    delete profile[key];
  } else {
    profile[key] = value;
  }
}

export class MargeSettingTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly margePlugin: SettingsPlugin,
    private readonly fetchImplementation?: FetchImplementation,
  ) {
    super(app, margePlugin);
  }

  display(): void {
    const { containerEl } = this;
    const { settings } = this.margePlugin;
    const save = (): Promise<void> => this.margePlugin.saveSettings();
    containerEl.empty();
    containerEl.addClass("marge-settings");

    const intro = containerEl.createDiv({ cls: "marge-settings-intro" });
    intro.createEl("h2", { text: "Marge" });
    intro.createEl("p", {
      text: "Connectez votre service IA et définissez vos préférences d’écriture. Vous validez chaque modification avant son application.",
    });

    const connection = addSettingsSection(
      containerEl,
      "Connexion",
      "Service compatible OpenAI. Aucune note n’est envoyée depuis ces réglages.",
    );

    new Setting(connection)
      .setName("URL de base")
      .setDesc(
        "Aucun service IA n’est contacté si ce champ est vide. Une URL sans chemin utilise /v1 ; un chemin explicite est conservé comme racine de l’API. Les redirections HTTP sont refusées.",
      )
      .addText((text) =>
        text
          .setPlaceholder("http://localhost:11434/v1")
          .setValue(settings.openAI.baseUrl)
          .onChange(async (value) => {
            settings.openAI.baseUrl = value.trim();
            await save();
          }),
      );

    new Setting(connection)
      .setName("Modèle")
      .setDesc("Nom du modèle exposé par l’endpoint configuré.")
      .addText((text) =>
        text.setValue(settings.openAI.model).onChange(async (value) => {
          settings.openAI.model = value.trim();
          await save();
        }),
      );

    new Setting(connection)
      .setName("Raisonnement par défaut (thinking)")
      .setDesc(
        "Désactivez-le pour les demandes simples et une réponse souvent plus rapide. Ce choix reste modifiable à chaque demande. Le serveur et le modèle doivent permettre ce contrôle.",
      )
      .addDropdown((dropdown) => {
        for (const mode of THINKING_MODES)
          dropdown.addOption(mode, THINKING_MODE_LABELS[mode]);
        return dropdown
          .setValue(settings.openAI.thinking ?? "default")
          .onChange(async (value) => {
            const mode = THINKING_MODES.find((entry) => entry === value);
            if (mode === undefined) return;
            settings.openAI.thinking = mode;
            await save();
          });
      });

    new Setting(connection)
      .setName("Clé d’API")
      .setDesc(
        "Facultative pour un serveur local. La clé est stockée dans les données locales du plugin par Obsidian, sans coffre-fort système.",
      )
      .addText((text) => {
        text.inputEl.type = "password";
        return text
          .setValue(settings.openAI.apiKey ?? "")
          .onChange(async (value) => {
            const apiKey = value.trim();
            if (apiKey.length > 0) {
              settings.openAI.apiKey = apiKey;
            } else {
              delete settings.openAI.apiKey;
            }
            await save();
          });
      });

    const connectionTest = new Setting(connection).setName(
      "Tester la connexion",
    );
    const connectionStatus = connectionTest.descEl.createEl("p", {
      cls: "marge-settings-note marge-settings-connection-status",
      attr: { role: "status", "aria-live": "polite", "aria-atomic": "true" },
    });
    connectionStatus.hidden = true;
    const connectionIcon = document.createElement("span");
    connectionIcon.className = "marge-settings-connection-icon";
    connectionIcon.setAttribute("aria-hidden", "true");
    connectionIcon.hidden = true;
    connectionTest.controlEl.append(connectionIcon);
    const showConnectionStatus = (
      state: "pending" | "success" | "error",
      message: string,
    ) => {
      connectionStatus.hidden = false;
      connectionStatus.setText(message);
      connectionIcon.dataset.state = state;
      connectionIcon.hidden = state === "pending";
      connectionIcon.replaceChildren();
      if (state !== "pending")
        setIcon(connectionIcon, state === "success" ? "check" : "x");
    };
    connectionTest.addButton((button) =>
      button
        .setButtonText("Tester")
        .setCta()
        .onClick(async () => {
          if (
            settings.openAI.baseUrl.trim().length === 0 ||
            settings.openAI.model.trim().length === 0
          ) {
            showConnectionStatus(
              "error",
              "Renseignez l’URL de base et le modèle.",
            );
            return;
          }

          button.setDisabled(true).setButtonText("Test en cours…");
          showConnectionStatus("pending", "Test de connexion en cours…");
          try {
            await new OpenAIEditorialClient(
              settings.openAI,
              this.fetchImplementation,
            ).testConnection();
            showConnectionStatus("success", "Connexion réussie.");
          } catch {
            showConnectionStatus(
              "error",
              "Échec de la connexion. Vérifiez l’URL, l’authentification et la disponibilité du service.",
            );
          } finally {
            button.setDisabled(false).setButtonText("Tester");
          }
        }),
    );

    const advanced = addSettingsDetails(
      connection,
      "Réglages avancés",
      "Compatibilité du raisonnement, en-têtes, streaming, budget de contexte et délai des requêtes.",
    );

    new Setting(advanced)
      .setName("Compatibilité du raisonnement")
      .setDesc(
        "Choisissez le contrôle accepté par votre serveur : enable_thinking pour llama.cpp/vLLM, ou reasoning_effort (none/medium) pour les API qui le prennent en charge. Certains modèles imposent leur raisonnement. En mode par défaut, aucun paramètre n’est envoyé.",
      )
      .addDropdown((dropdown) =>
        dropdown
          .addOption("chat-template", "llama.cpp / vLLM · enable_thinking")
          .addOption("reasoning-effort", "API · reasoning_effort")
          .setValue(settings.openAI.thinkingFormat ?? "chat-template")
          .onChange(async (value) => {
            const format = THINKING_FORMATS.find((entry) => entry === value);
            if (format === undefined) return;
            settings.openAI.thinkingFormat = format;
            await save();
          }),
      );

    new Setting(advanced)
      .setName("En-têtes supplémentaires")
      .setDesc(
        "Objet JSON facultatif : noms HTTP valides, valeurs textuelles sans retours à la ligne.",
      )
      .addTextArea((textArea) => {
        textArea.inputEl.rows = 4;
        return textArea
          .setPlaceholder('{"X-Header": "valeur"}')
          .setValue(JSON.stringify(settings.openAI.additionalHeaders, null, 2))
          .onChange(async (value) => {
            try {
              const parsed: unknown = JSON.parse(value.trim() || "{}");
              if (!isValidAdditionalHeaders(parsed)) {
                throw new TypeError(
                  "Les en-têtes doivent associer des noms à des chaînes.",
                );
              }
              textArea.inputEl.setCustomValidity("");
              settings.openAI.additionalHeaders = parsed;
              await save();
            } catch {
              textArea.inputEl.setCustomValidity(
                "Saisir un objet JSON d’en-têtes HTTP valides, sans retours à la ligne.",
              );
            }
          });
      });

    new Setting(advanced)
      .setName("Génération en streaming")
      .setDesc(
        Platform.isMobileApp
          ? "Sur mobile, la réponse est reçue en une fois. Ce réglage est conservé pour vos sessions sur ordinateur."
          : "Affiche un aperçu pendant la génération. Seule une réponse complète et validée peut être appliquée. Désactivez cette option si votre serveur refuse le streaming ; une réponse JSON complète reste acceptée.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(settings.openAI.stream ?? true)
          .setDisabled(Platform.isMobileApp)
          .onChange(async (value) => {
            settings.openAI.stream = value;
            await save();
          }),
      );

    new Setting(advanced)
      .setName("Contexte maximal")
      .setDesc(
        "Budget prudent du contexte : taille UTF-8 de la requête complète, schéma inclus, plus une marge. Ce n’est pas un comptage exact du tokenizer du modèle.",
      )
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "1";
        text.inputEl.max = String(Number.MAX_SAFE_INTEGER);
        text.inputEl.step = "1";
        return text
          .setValue(String(settings.openAI.maxContextTokens))
          .onChange(async (value) => {
            const maxContextTokens = Number(value);
            if (isValidContextTokens(maxContextTokens)) {
              settings.openAI.maxContextTokens = maxContextTokens;
              await save();
            }
          });
      });

    const timeoutSetting = new Setting(advanced)
      .setName("Délai maximal (ms)")
      .setDesc(
        `Entier de 1 à ${MAX_TIMEOUT_MS} millisecondes. 1 000 ms = 1 s ; 300 000 ms = 5 min.`,
      );
    const timeoutNote = timeoutSetting.descEl.createEl("p", {
      cls: "marge-settings-note marge-settings-timeout-note",
      attr: {
        id: "marge-settings-timeout-note",
        role: "status",
        "aria-live": "polite",
        "aria-atomic": "true",
      },
    });
    const updateTimeoutNote = (valid = true) => {
      timeoutNote.setText(
        `${valid ? "Délai configuré" : "Valeur invalide, délai conservé"} : ${settings.openAI.timeoutMs.toLocaleString("fr-FR")} ms = ${formatTimeoutDuration(settings.openAI.timeoutMs)}.`,
      );
    };
    updateTimeoutNote();
    timeoutSetting.addText((text) => {
      text.inputEl.type = "number";
      text.inputEl.min = "1";
      text.inputEl.max = String(MAX_TIMEOUT_MS);
      text.inputEl.step = "1";
      text.inputEl.setAttribute("aria-describedby", timeoutNote.id);
      return text
        .setValue(String(settings.openAI.timeoutMs))
        .onChange(async (value) => {
          const timeoutMs = Number(value);
          if (isValidTimeoutMs(timeoutMs)) {
            settings.openAI.timeoutMs = timeoutMs;
            updateTimeoutNote();
            await save();
          } else {
            updateTimeoutNote(false);
          }
        });
    });

    const scope = addSettingsSection(
      containerEl,
      "Périmètre",
      "Zone proposée par défaut au lancement d’une commande.",
    );

    new Setting(scope).setName("Périmètre par défaut").addDropdown((dropdown) =>
      dropdown
        .addOption("selection", "Sélection")
        .addOption("section", "Section")
        .addOption("note", "Note courante")
        .setValue(settings.defaultScope)
        .onChange(async (value) => {
          if (
            value === "selection" ||
            value === "section" ||
            value === "note"
          ) {
            settings.defaultScope = value;
            await save();
          }
        }),
    );

    const commands = addSettingsSection(
      containerEl,
      "Mes commandes",
      "Choisissez les commandes actives, leurs préférences et leur mode d’application : vérification ou mode auto. Disponibles par menu contextuel, palette et raccourcis.",
    );
    new Setting(commands)
      .setName("Commandes personnalisées")
      .addButton((button) =>
        button
          .setButtonText("Gérer mes commandes…")
          .onClick(() => this.margePlugin.manageCustomCommands?.()),
      )
      .addButton((button) =>
        button
          .setButtonText("Créer une commande")
          .onClick(() => this.margePlugin.createCustomCommand?.()),
      );

    appendBuiltInCommandSettings(commands, this.margePlugin);

    const writing = addSettingsSection(
      containerEl,
      "Profil de style · Écriture",
      "Langues, ton et concision des propositions. Les champs vides laissent le choix au modèle.",
    );

    addOptionalTextSetting(
      writing,
      "Langue principale",
      "Langue utilisée par défaut.",
      settings.styleProfile.primaryLanguage,
      (value) =>
        setOptionalProfileText(settings.styleProfile, "primaryLanguage", value),
      save,
    );

    addOptionalTextAreaSetting(
      writing,
      "Langues secondaires",
      "Une langue par ligne.",
      settings.styleProfile.secondaryLanguages?.join("\n"),
      (value) => {
        const languages = value
          ?.split("\n")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
        setOptionalProfileText(
          settings.styleProfile,
          "secondaryLanguages",
          languages !== undefined && languages.length > 0
            ? languages
            : undefined,
        );
      },
      save,
    );

    addOptionalTextSetting(
      writing,
      "Ton",
      "Par exemple : direct, académique, chaleureux.",
      settings.styleProfile.tone,
      (value) => setOptionalProfileText(settings.styleProfile, "tone", value),
      save,
    );

    addOptionalTextSetting(
      writing,
      "Densité souhaitée",
      "Règle libre sur le niveau de détail.",
      settings.styleProfile.desiredDensity,
      (value) =>
        setOptionalProfileText(settings.styleProfile, "desiredDensity", value),
      save,
    );

    new Setting(writing)
      .setName("Concision")
      .setDesc("Niveau de concision privilégié.")
      .addDropdown((dropdown) =>
        dropdown
          .addOption("", "Non défini")
          .addOption("compact", "Compact")
          .addOption("balanced", "Équilibré")
          .addOption("expanded", "Développé")
          .setValue(settings.styleProfile.concision ?? "")
          .onChange(async (value) => {
            if (
              value === "" ||
              value === "compact" ||
              value === "balanced" ||
              value === "expanded"
            ) {
              setOptionalProfileText(
                settings.styleProfile,
                "concision",
                value || undefined,
              );
              await save();
            }
          }),
      );

    const lengthLimits = addSettingsSection(
      containerEl,
      "Limites de longueur",
      "La consigne prime sur le style libre, jamais sur les plafonds. Condenser doit toujours produire un texte plus court.",
    );

    addOptionalTextSetting(
      lengthLimits,
      "Longueur souhaitée",
      "Règle libre sur la longueur des propositions.",
      settings.styleProfile.desiredLength,
      (value) =>
        setOptionalProfileText(settings.styleProfile, "desiredLength", value),
      save,
    );
    new Setting(lengthLimits)
      .setName("Correction / reformulation · Hausse maximale (%)")
      .setDesc(
        "Plafond de longueur : 15 % par défaut. 0 interdit toute augmentation.",
      )
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.max = String(Number.MAX_SAFE_INTEGER);
        text.inputEl.step = "any";
        return text
          .setValue(String(settings.styleProfile.maxExpansionPercent ?? 15))
          .onChange(async (value) => {
            const limit = value.trim() === "" ? undefined : Number(value);
            if (isValidMaxExpansionPercent(limit)) {
              settings.styleProfile.maxExpansionPercent = limit;
              await save();
            }
          });
      });

    new Setting(lengthLimits)
      .setName("Enrichissement · Ajout maximal (caractères)")
      .setDesc(
        "Plafond d’ajout : 2 000 caractères Unicode (points de code) par défaut, espaces et Markdown inclus. 0 interdit tout allongement.",
      )
      .addText((text) => {
        text.inputEl.type = "number";
        text.inputEl.min = "0";
        text.inputEl.max = String(Number.MAX_SAFE_INTEGER);
        text.inputEl.step = "1";
        return text
          .setValue(
            String(settings.styleProfile.maxEnrichmentCharacters ?? 2_000),
          )
          .onChange(async (value) => {
            const limit = value.trim() === "" ? undefined : Number(value);
            if (isValidMaxEnrichmentCharacters(limit)) {
              settings.styleProfile.maxEnrichmentCharacters = limit;
              await save();
            }
          });
      });

    const markdownSection = addSettingsSection(
      containerEl,
      "Conventions Markdown",
      "Règles de mise en forme propres à vos notes.",
    );
    const markdown = addSettingsDetails(
      markdownSection,
      "Personnaliser les conventions",
      "Titres, listes, liens, propriétés, mathématiques et code.",
    );

    const profileTextAreas: ReadonlyArray<
      readonly [
        name: string,
        description: string,
        key: Extract<
          keyof StyleProfile,
          | "headingStructure"
          | "paragraphConventions"
          | "listConventions"
          | "tableConventions"
          | "spacingConventions"
          | "calloutConventions"
          | "internalLinkConventions"
          | "yamlPropertyConventions"
        >,
      ]
    > = [
      [
        "Structure des titres",
        "Niveaux et conventions de titres.",
        "headingStructure",
      ],
      [
        "Paragraphes",
        "Longueur et organisation des paragraphes.",
        "paragraphConventions",
      ],
      ["Listes", "Puces, numérotation et tâches.", "listConventions"],
      [
        "Tableaux",
        "Conventions de présentation des tableaux.",
        "tableConventions",
      ],
      [
        "Espacement",
        "Règles de lignes vides et d’espaces.",
        "spacingConventions",
      ],
      [
        "Callouts",
        "Types et syntaxe des callouts Obsidian.",
        "calloutConventions",
      ],
      [
        "Liens internes",
        "Conventions pour [[Note]] et les alias.",
        "internalLinkConventions",
      ],
      [
        "Propriétés YAML",
        "Règles applicables aux propriétés de tête.",
        "yamlPropertyConventions",
      ],
    ];

    for (const [name, description, key] of profileTextAreas) {
      addOptionalTextAreaSetting(
        markdown,
        name,
        description,
        settings.styleProfile[key],
        (value) => setOptionalProfileText(settings.styleProfile, key, value),
        save,
      );
    }

    addOptionalTextSetting(
      markdown,
      "LaTeX en ligne",
      "Délimiteurs et conventions des expressions en ligne.",
      settings.styleProfile.latexConventions?.inline,
      (value) => {
        const conventions = { ...settings.styleProfile.latexConventions };
        if (value === undefined) {
          delete conventions.inline;
        } else {
          conventions.inline = value;
        }
        if (
          conventions.inline === undefined &&
          conventions.block === undefined
        ) {
          delete settings.styleProfile.latexConventions;
        } else {
          settings.styleProfile.latexConventions = conventions;
        }
      },
      save,
    );
    addOptionalTextSetting(
      markdown,
      "LaTeX en bloc",
      "Délimiteurs et conventions des équations en bloc.",
      settings.styleProfile.latexConventions?.block,
      (value) => {
        const conventions = { ...settings.styleProfile.latexConventions };
        if (value === undefined) {
          delete conventions.block;
        } else {
          conventions.block = value;
        }
        if (
          conventions.inline === undefined &&
          conventions.block === undefined
        ) {
          delete settings.styleProfile.latexConventions;
        } else {
          settings.styleProfile.latexConventions = conventions;
        }
      },
      save,
    );

    addOptionalTextSetting(
      markdown,
      "Blocs de code",
      "Règles de clôture et de formatage.",
      settings.styleProfile.codeBlockConventions?.formatting,
      (value) => {
        const conventions = { ...settings.styleProfile.codeBlockConventions };
        if (value === undefined) {
          delete conventions.formatting;
        } else {
          conventions.formatting = value;
        }
        if (
          conventions.formatting === undefined &&
          conventions.requireLanguage === undefined
        ) {
          delete settings.styleProfile.codeBlockConventions;
        } else {
          settings.styleProfile.codeBlockConventions = conventions;
        }
      },
      save,
    );
    new Setting(markdown)
      .setName("Langage des blocs de code")
      .setDesc(
        "Exiger l’identifiant de langage après les triples accents graves.",
      )
      .addToggle((toggle) =>
        toggle
          .setValue(
            settings.styleProfile.codeBlockConventions?.requireLanguage ??
              false,
          )
          .onChange(async (value) => {
            settings.styleProfile.codeBlockConventions = {
              ...settings.styleProfile.codeBlockConventions,
              requireLanguage: value,
            };
            await save();
          }),
      );

    const terminology = addSettingsSection(
      containerEl,
      "Terminologie et exemples",
      "Précisez les formulations à éviter et les exemples à suivre.",
    );

    addOptionalTextAreaSetting(
      terminology,
      "Mots ou formulations à éviter",
      "Une entrée par ligne.",
      settings.styleProfile.avoidedTerms?.join("\n"),
      (value) => {
        const terms = value
          ?.split("\n")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
        setOptionalProfileText(
          settings.styleProfile,
          "avoidedTerms",
          terms !== undefined && terms.length > 0 ? terms : undefined,
        );
      },
      save,
    );
    addOptionalTextAreaSetting(
      terminology,
      "Exemples conformes",
      "Un exemple court par ligne.",
      settings.styleProfile.compliantExamples?.join("\n"),
      (value) => {
        const examples = value
          ?.split("\n")
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
        setOptionalProfileText(
          settings.styleProfile,
          "compliantExamples",
          examples !== undefined && examples.length > 0 ? examples : undefined,
        );
      },
      save,
    );
  }
}
