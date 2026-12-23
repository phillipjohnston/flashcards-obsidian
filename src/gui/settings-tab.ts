import { App, Notice, PluginSettingTab, Setting } from "obsidian";
import type ObsidianFlashcard from "main";
import { Anki } from "src/services/anki";
import { escapeRegExp, unescapeRegExp } from "src/utils";

export class SettingsTab extends PluginSettingTab {
  constructor(
    app: App,
    private readonly plugin: ObsidianFlashcard
  ) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl, plugin } = this;

    containerEl.empty();
    containerEl.createEl("h1", { text: "Flashcards" });

    const description = createFragment();
    description.append(
      "This needs to be done only one time. Open Anki and click the button to grant permission.",
      createEl("br"),
      "Be aware that AnkiConnect must be installed."
    );

    new Setting(containerEl)
      .setName("Give Permission")
      .setDesc(description)
      .addButton((button) => {
        button.setButtonText("Grant Permission").onClick(() => {
          new Anki()
            .requestPermission()
            .then((result) => {
              if (result.permission === "granted") {
                plugin.settings.ankiConnectPermission = true;
                plugin.saveData(plugin.settings);
                new Notice("Anki Connect permission granted");
              } else {
                new Notice("AnkiConnect permission not granted");
              }
            })
            .catch((error) => {
              new Notice("Something went wrong, is Anki open?");
              console.error(error);
            });
        });
      });

    new Setting(containerEl)
      .setName("Start Anki automatically")
      .setDesc(
        "If AnkiConnect does not answer when generating cards, launch Anki and wait up to a minute for it. Click the waiting notice to cancel."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(plugin.settings.autoStartAnki ?? true)
          .onChange((value) => {
            plugin.settings.autoStartAnki = value;
            plugin.saveData(plugin.settings);
          })
      );

    new Setting(containerEl)
      .setName("Ask before deleting cards")
      .setDesc(
        "Confirm before deleting Anki notes whose card content was removed from the note. Declining keeps the notes and leaves their IDs in place."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(plugin.settings.confirmBeforeDelete ?? true)
          .onChange((value) => {
            plugin.settings.confirmBeforeDelete = value;
            plugin.saveData(plugin.settings);
          })
      );

    new Setting(containerEl)
      .setName("Test Anki")
      .setDesc("Test that connection between Anki and Obsidian actually works.")
      .addButton((text) => {
        text.setButtonText("Test").onClick(() => {
          new Anki()
            .ping()
            .then(() => new Notice("Anki works"))
            .catch(() => new Notice("Anki is not connected"));
        });
      });
    containerEl.createEl("h2", { text: "General Settings" });

    new Setting(containerEl)
      .setName("Context-aware mode")
      .setDesc("Add the ancestor headings to the question of the flashcard.")
      .addToggle((toggle) =>
        toggle.setValue(plugin.settings.contextAwareMode).onChange((value) => {
          plugin.settings.contextAwareMode = value;
          plugin.saveData(plugin.settings);
        })
      );

    new Setting(containerEl)
      .setName("Source support")
      .setDesc(
        "Add to every card the source, i.e. the link to the original card. NOTE: Old cards made without source support cannot be updated."
      )
      .addToggle((toggle) =>
        toggle.setValue(plugin.settings.sourceSupport).onChange((value) => {
          plugin.settings.sourceSupport = value;
          plugin.saveData(plugin.settings);
        })
      );

    new Setting(containerEl)
      .setName("Code highlight support")
      .setDesc("Add highlight of the code in Anki.")
      .addToggle((toggle) =>
        toggle
          .setValue(plugin.settings.codeHighlightSupport)
          .onChange((value) => {
            plugin.settings.codeHighlightSupport = value;
            plugin.saveData(plugin.settings);
          })
      );
    new Setting(containerEl)
      .setName("Inline ID support")
      .setDesc("Add ID to end of line for inline cards.")
      .addToggle((toggle) =>
        toggle.setValue(plugin.settings.inlineID).onChange((value) => {
          plugin.settings.inlineID = value;
          plugin.saveData(plugin.settings);
        })
      );

    new Setting(containerEl)
      .setName("Default deck")
      .setDesc(
        "The name of the default deck where the cards will be added when not specified."
      )
      .addText((text) => {
        text
          .setValue(plugin.settings.deck)
          .setPlaceholder("Deck::sub-deck")
          .onChange((value) => {
            if (value.length) {
              plugin.settings.deck = value;
              plugin.saveData(plugin.settings);
            } else {
              new Notice("The deck name must be at least 1 character long");
            }
          });
      });

    new Setting(containerEl)
      .setName("Flashcards #tag")
      .setDesc(
        "The tag to identify the flashcards in the notes (case-insensitive)."
      )
      .addText((text) => {
        text
          .setValue(plugin.settings.flashcardsTag)
          .setPlaceholder("Card")
          .onChange((value) => {
            if (value) {
              plugin.settings.flashcardsTag = value.toLowerCase();
              plugin.saveData(plugin.settings);
            } else {
              new Notice("The tag must be at least 1 character long");
            }
          });
      });

    this.addSeparatorSetting("inlineSeparator", "inlineSeparatorReverse", "::")
      .setName("Inline card separator")
      .setDesc("The separator to identify the inline cards in the notes.");

    this.addSeparatorSetting("inlineSeparatorReverse", "inlineSeparator", ":::")
      .setName("Inline reverse card separator")
      .setDesc(
        "The separator to identify the inline reverse cards in the notes."
      );

    new Setting(containerEl)
      .setName("Also use global tags")
      .setDesc(
        "When true, 'tags' in the frontmatter will be added to cards in addition to any cards-tags."
      )
      .addToggle((toggle) =>
        toggle.setValue(plugin.settings.includeGlobalTags).onChange((value) => {
          plugin.settings.includeGlobalTags = value;
          plugin.saveData(plugin.settings);
        })
      );

    new Setting(containerEl)
      .setName("Default Anki tag")
      .setDesc("This tag will be added to each generated card on Anki")
      .addText((text) => {
        text
          .setValue(plugin.settings.defaultAnkiTag)
          .setPlaceholder("Anki tag")
          .onChange((value) => {
            if (!value) new Notice("No default tags will be added");
            plugin.settings.defaultAnkiTag = value.toLowerCase();
            plugin.saveData(plugin.settings);
          });
      });

    containerEl.createEl("h2", { text: "Overlapping Cloze" });

    new Setting(containerEl)
      .setName("Overlapping cloze note type")
      .setDesc(
        "Existing Anki note type used for #<tag>/overlap cards. It must have the fields Text, Back Extra, and Before|After|OnlyContext|RevealAll|InactiveHints."
      )
      .addText((text) => {
        text
          .setValue(plugin.settings.overlapModelName)
          .setPlaceholder("Cloze (Modern Overlapping)")
          .onChange((value) => {
            plugin.settings.overlapModelName =
              value.trim() || "Cloze (Modern Overlapping)";
            plugin.saveData(plugin.settings);
          });
      });

    new Setting(containerEl)
      .setName("Default overlap settings")
      .setDesc(
        "Before,After,OnlyContext,RevealAll,InactiveHints. Override per note with the 'cards-overlap' frontmatter field, or per card with %%overlap: 2,1%% on the title line."
      )
      .addText((text) => {
        text
          .setValue(plugin.settings.overlapDefaults)
          .setPlaceholder("3,0,false,true,false")
          .onChange((value) => {
            plugin.settings.overlapDefaults =
              value.trim() || "3,0,false,true,false";
            plugin.saveData(plugin.settings);
          });
      });

    new Setting(containerEl)
      .setName("Add ask-all card")
      .setDesc(
        "Append a {{c99::ask-all}} cloze to overlapping cloze notes. Override with 'ask-all' or 'no-ask-all' in cards-overlap or %%overlap: ...%%."
      )
      .addToggle((toggle) =>
        toggle
          .setValue(plugin.settings.overlapAskAll ?? true)
          .onChange((value) => {
            plugin.settings.overlapAskAll = value;
            plugin.saveData(plugin.settings);
          })
      );
  }

  /** The separators are saved escaped for use in a regex, but shown as typed. */
  private addSeparatorSetting(
    key: "inlineSeparator" | "inlineSeparatorReverse",
    otherKey: "inlineSeparator" | "inlineSeparatorReverse",
    fallback: string
  ): Setting {
    const { settings } = this.plugin;
    return new Setting(this.containerEl).addText((text) => {
      text
        .setValue(unescapeRegExp(settings[key]))
        .setPlaceholder(fallback)
        .onChange((value) => {
          const separator = escapeRegExp(value.trim());
          if (separator && separator !== settings[otherKey]) {
            settings[key] = separator;
            new Notice("The separator has been changed");
          } else {
            new Notice(
              separator
                ? "The two inline separators must be different"
                : "The separator must be at least 1 character long"
            );
            // Back to the default, unless the other separator is using it
            if (settings[otherKey] !== fallback) settings[key] = fallback;
          }
          this.plugin.saveData(settings);
        });
    });
  }
}
