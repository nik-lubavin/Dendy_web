import type { StateVisitor } from './state.ts';

/** Counts CPU cycles down to the next clock of a channel. */
class Timer {
  /** Cycles until the next clock, at least 1. */
  left: number;
  /** Cycles between clocks. A new value counts from the next clock on. */
  period: number;

  constructor(period: number) {
    this.period = this.left = period;
  }

  /** Lets time pass and returns the number of clocks in it. */
  run(cycles: number): number {
    this.left -= cycles;
    if (this.left > 0) return 0;
    const clocks = 1 + Math.floor(-this.left / this.period);
    this.left += clocks * this.period;
    return clocks;
  }

  visitState(state: StateVisitor): void {
    this.left = state.int(this.left);
    this.period = state.int(this.period);
  }
}

const LENGTHS = [
  10, 254, 20, 2, 40, 4, 80, 6, 160, 8, 60, 10, 14, 12, 26, 14,
  12, 16, 24, 18, 48, 20, 96, 22, 192, 24, 72, 26, 16, 28, 32, 30,
];

/** Turns a channel off when its note is over. Writes to it need a `commit` one cycle later. */
class LengthCounter {
  value = 0;
  private enabled = false;
  private halted = false;
  private nextHalted = false;
  private loaded = 0;
  private valueAtLoad = 0;

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) this.value = 0;
  }

  setHalted(halted: boolean): void {
    this.nextHalted = halted;
  }

  load(index: number): void {
    if (!this.enabled) return;
    this.loaded = LENGTHS[index];
    this.valueAtLoad = this.value;
  }

  clock(): void {
    if (this.value > 0 && !this.halted) this.value--;
  }

  commit(): void {
    this.halted = this.nextHalted;
    // A clock that got in between wins, and the new value is lost.
    if (this.loaded > 0 && this.value === this.valueAtLoad) this.value = this.loaded;
    this.loaded = 0;
  }

  visitState(state: StateVisitor): void {
    this.value = state.int(this.value);
    this.loaded = state.int(this.loaded);
    this.valueAtLoad = state.int(this.valueAtLoad);
    this.enabled = state.flag(this.enabled);
    this.halted = state.flag(this.halted);
    this.nextHalted = state.flag(this.nextHalted);
  }
}

/** Volume: either fixed or fading from 15 to 0. */
class Envelope {
  private started = false;
  private loops = false;
  private isConstant = false;
  /** The fixed volume, or how slowly it fades. */
  private setting = 0;
  private divider = 0;
  private decay = 0;

  get volume(): number {
    return this.isConstant ? this.setting : this.decay;
  }

  write(value: number): void {
    this.loops = (value & 0x20) !== 0;
    this.isConstant = (value & 0x10) !== 0;
    this.setting = value & 0x0f;
  }

  restart(): void {
    this.started = true;
  }

  clock(): void {
    if (this.started) {
      this.started = false;
      this.decay = 15;
      this.divider = this.setting;
    } else if (this.divider > 0) {
      this.divider--;
    } else {
      this.divider = this.setting;
      if (this.decay > 0) this.decay--;
      else if (this.loops) this.decay = 15;
    }
  }

  visitState(state: StateVisitor): void {
    this.setting = state.int(this.setting);
    this.divider = state.int(this.divider);
    this.decay = state.int(this.decay);
    this.started = state.flag(this.started);
    this.loops = state.flag(this.loops);
    this.isConstant = state.flag(this.isConstant);
  }
}

/** One bit per step. The sequencer counts down from 7. */
const DUTIES = [0b1000_0000, 0b1100_0000, 0b1111_0000, 0b0011_1111];
const MAX_PERIOD = 0x7ff;

/**
 * Every channel has the same shape: `run` lets time pass, `output` is what goes to the
 * mixer now, and `steadyFor` is how many cycles it will stay the same for certain.
 */
export class Pulse {
  readonly length = new LengthCounter();
  readonly envelope = new Envelope();
  private readonly timer = new Timer(2);
  private period = 0;
  private duty = 0;
  private step = 0;

  private sweepEnabled = false;
  private sweepNegates = false;
  private sweepShift = 0;
  private sweepPeriod = 0;
  private sweepDivider = 0;
  private sweepReloads = false;
  /** The first pulse channel subtracts one more than the second. */
  private readonly negateExtra: number;

  constructor(negateExtra: number) {
    this.negateExtra = negateExtra;
  }

  write(register: number, value: number): void {
    switch (register) {
      case 0:
        this.duty = value >> 6;
        this.length.setHalted((value & 0x20) !== 0);
        this.envelope.write(value);
        break;
      case 1:
        this.sweepEnabled = (value & 0x80) !== 0;
        this.sweepPeriod = (value >> 4) & 7;
        this.sweepNegates = (value & 0x08) !== 0;
        this.sweepShift = value & 7;
        this.sweepReloads = true;
        break;
      case 2:
        this.setPeriod((this.period & 0x700) | value);
        break;
      case 3:
        this.setPeriod((this.period & 0xff) | ((value & 7) << 8));
        this.length.load(value >> 3);
        this.envelope.restart();
        this.step = 0;
        break;
    }
  }

  clockSweep(): void {
    if (this.sweepDivider === 0 && this.sweepEnabled && this.sweepShift > 0 && !this.isMuted) {
      this.setPeriod(this.sweepTarget);
    }
    if (this.sweepDivider === 0 || this.sweepReloads) this.sweepDivider = this.sweepPeriod;
    else this.sweepDivider--;
    this.sweepReloads = false;
  }

  run(cycles: number): void {
    this.step = (this.step - this.timer.run(cycles)) & 7;
  }

  get output(): number {
    return this.isSilent || ((DUTIES[this.duty] >> this.step) & 1) === 0 ? 0 : this.envelope.volume;
  }

  get steadyFor(): number {
    return this.isSilent ? Infinity : this.timer.left;
  }

  visitState(state: StateVisitor): void {
    this.length.visitState(state);
    this.envelope.visitState(state);
    this.timer.visitState(state);
    this.period = state.int(this.period);
    this.duty = state.int(this.duty);
    this.step = state.int(this.step);
    this.sweepShift = state.int(this.sweepShift);
    this.sweepPeriod = state.int(this.sweepPeriod);
    this.sweepDivider = state.int(this.sweepDivider);
    this.sweepEnabled = state.flag(this.sweepEnabled);
    this.sweepNegates = state.flag(this.sweepNegates);
    this.sweepReloads = state.flag(this.sweepReloads);
  }

  private get isSilent(): boolean {
    return this.length.value === 0 || this.envelope.volume === 0 || this.isMuted;
  }

  /** Periods out of range silence the channel, even when the sweep is off. */
  private get isMuted(): boolean {
    return this.period < 8 || this.sweepTarget > MAX_PERIOD;
  }

  private get sweepTarget(): number {
    const change = this.period >> this.sweepShift;
    return this.sweepNegates ? this.period - change - this.negateExtra : this.period + change;
  }

  private setPeriod(period: number): void {
    this.period = period;
    this.timer.period = (period + 1) * 2;
  }
}

export class Triangle {
  readonly length = new LengthCounter();
  private readonly timer = new Timer(1);
  private period = 0;
  private step = 0;

  /** A second length counter with a finer resolution. */
  private linear = 0;
  private linearSetting = 0;
  private linearReloads = false;
  private control = false;

  write(register: number, value: number): void {
    switch (register) {
      case 0:
        this.control = (value & 0x80) !== 0;
        this.length.setHalted(this.control);
        this.linearSetting = value & 0x7f;
        break;
      case 2:
        this.setPeriod((this.period & 0x700) | value);
        break;
      case 3:
        this.setPeriod((this.period & 0xff) | ((value & 7) << 8));
        this.length.load(value >> 3);
        this.linearReloads = true;
        break;
    }
  }

  clockLinear(): void {
    if (this.linearReloads) this.linear = this.linearSetting;
    else if (this.linear > 0) this.linear--;
    if (!this.control) this.linearReloads = false;
  }

  run(cycles: number): void {
    const clocks = this.timer.run(cycles);
    if (this.isMoving) this.step = (this.step + clocks) & 31;
  }

  /** Goes 15, 14 ... 0, 0, 1 ... 15. When the note ends it stays where it is. */
  get output(): number {
    if (this.isMoving && this.isInaudible) return 7.5;
    return this.step < 16 ? 15 - this.step : this.step - 16;
  }

  get steadyFor(): number {
    return this.isMoving && !this.isInaudible ? this.timer.left : Infinity;
  }

  visitState(state: StateVisitor): void {
    this.length.visitState(state);
    this.timer.visitState(state);
    this.period = state.int(this.period);
    this.step = state.int(this.step);
    this.linear = state.int(this.linear);
    this.linearSetting = state.int(this.linearSetting);
    this.linearReloads = state.flag(this.linearReloads);
    this.control = state.flag(this.control);
  }

  private get isMoving(): boolean {
    return this.length.value > 0 && this.linear > 0;
  }

  /** Above 27 kHz only the average is left. Games use this to silence the channel. */
  private get isInaudible(): boolean {
    return this.period < 2;
  }

  private setPeriod(period: number): void {
    this.period = period;
    this.timer.period = period + 1;
  }
}

const NOISE_PERIODS = [4, 8, 16, 32, 64, 96, 128, 160, 202, 254, 380, 508, 762, 1016, 2034, 4068];

export class Noise {
  readonly length = new LengthCounter();
  readonly envelope = new Envelope();
  private readonly timer = new Timer(NOISE_PERIODS[0]);
  /** 15 bits of a feedback shift register. */
  private shift = 1;
  private feedbackBit = 1;

  write(register: number, value: number): void {
    switch (register) {
      case 0:
        this.length.setHalted((value & 0x20) !== 0);
        this.envelope.write(value);
        break;
      case 2:
        // The short mode repeats after 93 steps and sounds metallic.
        this.feedbackBit = value & 0x80 ? 6 : 1;
        this.timer.period = NOISE_PERIODS[value & 0x0f];
        break;
      case 3:
        this.length.load(value >> 3);
        this.envelope.restart();
        break;
    }
  }

  run(cycles: number): void {
    const { feedbackBit } = this;
    let { shift } = this;
    for (let clocks = this.timer.run(cycles); clocks > 0; clocks--) {
      shift = (shift >> 1) | (((shift ^ (shift >> feedbackBit)) & 1) << 14);
    }
    this.shift = shift;
  }

  get output(): number {
    return this.isSilent || this.shift & 1 ? 0 : this.envelope.volume;
  }

  get steadyFor(): number {
    return this.isSilent ? Infinity : this.timer.left;
  }

  visitState(state: StateVisitor): void {
    this.length.visitState(state);
    this.envelope.visitState(state);
    this.timer.visitState(state);
    this.shift = state.int(this.shift);
    this.feedbackBit = state.int(this.feedbackBit);
  }

  private get isSilent(): boolean {
    return this.length.value === 0 || this.envelope.volume === 0;
  }
}

const DMC_PERIODS = [428, 380, 340, 320, 286, 254, 226, 214, 190, 160, 142, 128, 106, 84, 72, 54];

/** Plays samples from cartridge memory, one bit at a time. The CPU has to fetch every byte for it. */
export class Dmc {
  irq = false;
  /** Where to fetch the next byte. */
  address = 0;
  /** Whether that byte is needed now. */
  isWaiting = false;

  private readonly timer = new Timer(DMC_PERIODS[0]);
  private irqEnabled = false;
  private loops = false;
  private startAddress = 0xc000;
  private sampleLength = 1;
  private bytesLeft = 0;
  /** Cycles until a newly started sample asks for its first byte, or 0. */
  private startDelay = 0;

  private buffer = 0;
  private isBufferFull = false;
  private shift = 0;
  private bitsLeft = 8;
  private isSilent = true;
  private level = 0;

  constructor() {
    // Puts fetches on the right half of the CPU's read/write rhythm.
    this.timer.left--;
  }

  get isActive(): boolean {
    return this.bytesLeft > 0;
  }

  write(register: number, value: number): void {
    switch (register) {
      case 0:
        this.irqEnabled = (value & 0x80) !== 0;
        if (!this.irqEnabled) this.irq = false;
        this.loops = (value & 0x40) !== 0;
        this.timer.period = DMC_PERIODS[value & 0x0f];
        break;
      case 1:
        this.level = value & 0x7f;
        break;
      case 2:
        this.startAddress = 0xc000 | (value << 6);
        break;
      case 3:
        this.sampleLength = (value << 4) | 1;
        break;
    }
  }

  setEnabled(enabled: boolean, startDelay: number): void {
    this.irq = false;
    if (!enabled) {
      this.bytesLeft = 0;
      this.isWaiting = false;
    } else if (this.bytesLeft === 0) {
      this.restart();
      this.startDelay = startDelay;
    }
  }

  receive(value: number): void {
    this.isWaiting = false;
    this.buffer = value;
    this.isBufferFull = true;
    this.address = this.address === 0xffff ? 0x8000 : this.address + 1;
    this.bytesLeft--;
    if (this.bytesLeft > 0) return;
    if (this.loops) this.restart();
    else if (this.irqEnabled) this.irq = true;
  }

  run(cycles: number): void {
    if (this.startDelay > 0) {
      this.startDelay = Math.max(0, this.startDelay - cycles);
      if (this.startDelay === 0) this.requestByte();
    }
    for (let clocks = this.timer.run(cycles); clocks > 0; clocks--) this.clock();
  }

  get output(): number {
    return this.level;
  }

  get steadyFor(): number {
    return this.isSilent && !this.isBufferFull ? Infinity : this.timer.left;
  }

  /** Cycles until the CPU will have something to do for this channel. */
  get cyclesToRequest(): number {
    if (this.isWaiting) return 1;
    if (this.startDelay > 0) return this.startDelay;
    return this.bytesLeft > 0 ? this.timer.left + (this.bitsLeft - 1) * this.timer.period : Infinity;
  }

  visitState(state: StateVisitor): void {
    this.timer.visitState(state);
    this.address = state.int(this.address);
    this.startAddress = state.int(this.startAddress);
    this.sampleLength = state.int(this.sampleLength);
    this.bytesLeft = state.int(this.bytesLeft);
    this.startDelay = state.int(this.startDelay);
    this.buffer = state.int(this.buffer);
    this.shift = state.int(this.shift);
    this.bitsLeft = state.int(this.bitsLeft);
    this.level = state.int(this.level);
    this.irq = state.flag(this.irq);
    this.isWaiting = state.flag(this.isWaiting);
    this.irqEnabled = state.flag(this.irqEnabled);
    this.loops = state.flag(this.loops);
    this.isBufferFull = state.flag(this.isBufferFull);
    this.isSilent = state.flag(this.isSilent);
  }

  private restart(): void {
    this.address = this.startAddress;
    this.bytesLeft = this.sampleLength;
  }

  private requestByte(): void {
    this.isWaiting = !this.isBufferFull && this.bytesLeft > 0;
  }

  private clock(): void {
    if (!this.isSilent) {
      const next = this.level + (this.shift & 1 ? 2 : -2);
      if (next >= 0 && next <= 127) this.level = next;
      this.shift >>= 1;
    }
    if (--this.bitsLeft > 0) return;
    this.bitsLeft = 8;
    this.isSilent = !this.isBufferFull;
    if (this.isSilent) return;
    this.shift = this.buffer;
    this.isBufferFull = false;
    this.requestByte();
  }
}
