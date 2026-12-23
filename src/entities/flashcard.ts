import { Card, CardContent, modelNameFor } from "src/entities/card";

export class Flashcard extends Card {
  constructor(content: CardContent) {
    super(
      content,
      modelNameFor(
        content.reversed ? "Obsidian-basic-reversed" : "Obsidian-basic",
        content
      )
    );
  }

  public getIdFormat(): string {
    return `^${this.id}\n`;
  }
}
