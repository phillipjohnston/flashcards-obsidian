import { Card, CardContent, modelNameFor } from "src/entities/card";

export class Spacedcard extends Card {
  constructor(content: CardContent) {
    super(content, modelNameFor("Obsidian-spaced", content));
  }

  public getIdFormat(): string {
    return `^${this.id}\n`;
  }
}
