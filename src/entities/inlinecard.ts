import { Flashcard } from "src/entities/flashcard";

export class Inlinecard extends Flashcard {
  public getIdFormat(): string {
    return `^${this.id}`;
  }
}
