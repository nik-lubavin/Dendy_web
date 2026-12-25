/**
 * Goes through the whole state of the console in a fixed order.
 *
 * Every chip lists its fields once, in `visitState`. The same list serves for saving and loading,
 * so the two cannot disagree. Only whole numbers are allowed: they are the same on every computer.
 */
export interface StateVisitor {
  /** Takes the current value and returns the one to keep: the same when saving, the stored one when loading. */
  int(value: number): number;
  flag(value: boolean): boolean;
  bytes(memory: Uint8Array): void;
  ints(values: Int32Array): void;
}

/** Finds out how much space a state takes. */
export class StateSizer implements StateVisitor {
  size = 0;

  int(value: number): number {
    this.size += 4;
    return value;
  }

  flag(value: boolean): boolean {
    this.size += 4;
    return value;
  }

  bytes(memory: Uint8Array): void {
    this.size += memory.length;
  }

  ints(values: Int32Array): void {
    this.size += values.length * 4;
  }
}

export class StateWriter implements StateVisitor {
  private readonly target: Uint8Array;
  private readonly view: DataView;
  private offset = 0;

  constructor(target: Uint8Array) {
    this.target = target;
    this.view = new DataView(target.buffer, target.byteOffset, target.byteLength);
  }

  int(value: number): number {
    this.view.setInt32(this.offset, value, true);
    this.offset += 4;
    return value;
  }

  flag(value: boolean): boolean {
    this.int(value ? 1 : 0);
    return value;
  }

  bytes(memory: Uint8Array): void {
    this.target.set(memory, this.offset);
    this.offset += memory.length;
  }

  ints(values: Int32Array): void {
    for (const value of values) this.int(value);
  }
}

export class StateReader implements StateVisitor {
  private readonly source: Uint8Array;
  private readonly view: DataView;
  private offset = 0;

  constructor(source: Uint8Array) {
    this.source = source;
    this.view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  }

  int(): number {
    const value = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return value;
  }

  flag(): boolean {
    return this.int() !== 0;
  }

  bytes(memory: Uint8Array): void {
    memory.set(this.source.subarray(this.offset, this.offset + memory.length));
    this.offset += memory.length;
  }

  ints(values: Int32Array): void {
    for (let i = 0; i < values.length; i++) values[i] = this.int();
  }
}

/** A 32-bit fingerprint of a saved state. Not for security: it only has to notice accidents. */
export function hashState(state: Uint8Array): number {
  const view = new DataView(state.buffer, state.byteOffset, state.byteLength);
  const wholeWords = state.length & ~3;
  let hash = state.length;
  const add = (word: number) => {
    hash ^= word;
    // Without the rotation the top bits of a word would never reach the others.
    hash = Math.imul((hash << 15) | (hash >>> 17), 0x9e3779b1);
  };
  for (let i = 0; i < wholeWords; i += 4) add(view.getInt32(i, true));
  for (let i = wholeWords; i < state.length; i++) add(state[i]);
  return hash >>> 0;
}
