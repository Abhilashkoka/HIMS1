export class UndoRedoManager<T> {
  private past: T[] = [];
  private present: T | null = null;
  private future: T[] = [];
  private maxHistory: number;

  constructor(maxHistory = 30) {
    this.maxHistory = maxHistory;
  }

  push(state: T) {
    if (this.present !== null) {
      this.past.push(this.present);
      if (this.past.length > this.maxHistory) {
        this.past.shift();
      }
    }
    this.present = JSON.parse(JSON.stringify(state));
    this.future = [];
  }

  undo(): T | null {
    if (this.past.length === 0) return this.present;
    const prev = this.past.pop()!;
    this.future.unshift(this.present!);
    this.present = prev;
    return this.present;
  }

  redo(): T | null {
    if (this.future.length === 0) return this.present;
    const next = this.future.shift()!;
    this.past.push(this.present!);
    this.present = next;
    return this.present;
  }

  canUndo(): boolean { return this.past.length > 0; }
  canRedo(): boolean { return this.future.length > 0; }

  init(state: T) {
    this.present = JSON.parse(JSON.stringify(state));
    this.past = [];
    this.future = [];
  }
}
