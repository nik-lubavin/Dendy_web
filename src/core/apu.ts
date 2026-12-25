import { Dmc, Noise, Pulse, Triangle } from './channels.ts';
import { Mixer, mix } from './mixer.ts';
import type { Timing } from './region.ts';
import type { StateVisitor } from './state.ts';

const DEFAULT_SAMPLE_RATE = 48_000;
const CYCLE_MASK = 0x3fffffff;

// What a step of the frame counter does
const QUARTER = 0x01;
const HALF = 0x02;
const IRQ = 0x04;

interface Step {
  /** Cycles since the previous step. */
  after: number;
  actions: number;
}

const FOUR_STEPS: readonly Step[] = [
  { after: 7457, actions: QUARTER },
  { after: 7456, actions: QUARTER | HALF },
  { after: 7458, actions: QUARTER },
  { after: 7457, actions: IRQ },
  { after: 1, actions: QUARTER | HALF | IRQ },
  { after: 1, actions: IRQ },
];

const FIVE_STEPS: readonly Step[] = [
  { after: 7457, actions: QUARTER },
  { after: 7456, actions: QUARTER | HALF },
  { after: 7458, actions: QUARTER },
  { after: 14910, actions: QUARTER | HALF },
  { after: 1, actions: 0 },
];

/**
 * The sound half of the 2A03: five channels and the frame counter that drives their
 * envelopes, sweeps and lengths.
 *
 * Works like the PPU: time passes through `advance` and the work is put off until `catchUp`.
 */
export class Apu {
  /** Turns off making samples. Everything a game can observe still happens. */
  audioEnabled = false;
  readonly mixer: Mixer;

  /** Cycles that have passed but have not been run yet. */
  private debt = 0;
  /** How many cycles after the last `catchUp` the CPU may be needed next. */
  private cyclesToEvent = 1;
  /** Cycles since power-on. Some writes depend on whether this is even. */
  private cycle = 0;

  private readonly pulse1 = new Pulse(1);
  private readonly pulse2 = new Pulse(0);
  private readonly triangle = new Triangle();
  private readonly noise = new Noise();
  private readonly dmc = new Dmc();
  private readonly lengths = [this.pulse1.length, this.pulse2.length, this.triangle.length, this.noise.length];
  private lengthsWritten = false;

  // Frame counter
  private hasFiveSteps = false;
  private step = 0;
  /** The counter starts before the CPU does. */
  private cyclesToStep = FOUR_STEPS[0].after + 2;
  /** Cycles until a write to $4017 restarts the counter, or 0. The old mode goes on until then. */
  private restartDelay = 0;
  private restartsWithFiveSteps = false;
  private irqDisabled = false;
  private frameIrq = false;

  /** What was heard last before another state was loaded, or -1. */
  private levelBeforeLoad = -1;

  constructor(timing: Timing) {
    this.mixer = new Mixer(timing.cyclesPerSecond, DEFAULT_SAMPLE_RATE);
  }

  get irqLine(): boolean {
    return this.frameIrq || this.dmc.irq;
  }

  /** The address of a sample byte the CPU has to fetch now, or -1. */
  get sampleAddress(): number {
    return this.dmc.isWaiting ? this.dmc.address : -1;
  }

  receiveSample(value: number): void {
    this.catchUp();
    this.dmc.receive(value);
    this.scheduleEvent();
  }

  /** Lets time pass without running anything. A negative number takes some of it back. */
  advance(cycles: number): void {
    this.debt += cycles;
  }

  /** Catches up if the CPU may be needed. Returns the number of cycles until the next time. */
  run(): number {
    if (this.debt >= this.cyclesToEvent) this.catchUp();
    return this.cyclesToEvent - this.debt;
  }

  /** Runs everything that was put off. */
  catchUp(): void {
    if (this.debt <= 0) return;
    while (this.debt > 0) {
      let span = Math.min(this.debt, this.cyclesToStep);
      if (this.restartDelay > 0) span = Math.min(span, this.restartDelay);
      if (this.lengthsWritten) span = 1;

      if (this.audioEnabled) this.playChannels(span);
      else this.runChannels(span);
      this.debt -= span;
      this.cycle = (this.cycle + span) & CYCLE_MASK;

      this.cyclesToStep -= span;
      if (this.cyclesToStep === 0) this.runStep();
      if (this.restartDelay > 0) {
        this.restartDelay -= span;
        if (this.restartDelay === 0) this.restartFrameCounter();
      }
      if (this.lengthsWritten) {
        for (const length of this.lengths) length.commit();
        this.lengthsWritten = false;
      }
    }
    this.scheduleEvent();
  }

  private scheduleEvent(): void {
    this.cyclesToEvent = Math.min(this.cyclesToStep, this.dmc.cyclesToRequest);
  }

  /** Only after `catchUp`. */
  visitState(state: StateVisitor): void {
    this.pulse1.visitState(state);
    this.pulse2.visitState(state);
    this.triangle.visitState(state);
    this.noise.visitState(state);
    this.dmc.visitState(state);
    this.cyclesToEvent = state.int(this.cyclesToEvent);
    this.cycle = state.int(this.cycle);
    this.step = state.int(this.step);
    this.cyclesToStep = state.int(this.cyclesToStep);
    this.restartDelay = state.int(this.restartDelay);
    this.lengthsWritten = state.flag(this.lengthsWritten);
    this.hasFiveSteps = state.flag(this.hasFiveSteps);
    this.restartsWithFiveSteps = state.flag(this.restartsWithFiveSteps);
    this.irqDisabled = state.flag(this.irqDisabled);
    this.frameIrq = state.flag(this.frameIrq);
  }

  /**
   * Has to be called before another state is loaded. The sound then goes on from the new state, but
   * the difference between the two is not heard as a click.
   */
  prepareForLoad(): void {
    // After several loads in a row, what counts is still the last thing that was heard.
    if (this.levelBeforeLoad < 0) this.levelBeforeLoad = this.level;
  }

  // --- Registers ---

  /** Reads $4015. Bit 5 is not connected. */
  readStatus(): number {
    this.catchUp();
    let status = 0;
    for (let i = 0; i < 4; i++) if (this.lengths[i].value > 0) status |= 1 << i;
    if (this.dmc.isActive) status |= 0x10;
    if (this.frameIrq) status |= 0x40;
    if (this.dmc.irq) status |= 0x80;
    this.frameIrq = false;
    return status;
  }

  /** Writes $4000-$4013, $4015 or $4017. */
  writeRegister(addr: number, value: number): void {
    this.catchUp();
    const register = addr & 3;
    if (addr < 0x4004) this.pulse1.write(register, value);
    else if (addr < 0x4008) this.pulse2.write(register, value);
    else if (addr < 0x400c) this.triangle.write(register, value);
    else if (addr < 0x4010) this.noise.write(register, value);
    else if (addr < 0x4014) this.dmc.write(register, value);
    else if (addr === 0x4015) this.enableChannels(value);
    else this.writeFrameCounter(value);
    if (addr < 0x4010) this.lengthsWritten = true;
    this.scheduleEvent();
  }

  private enableChannels(value: number): void {
    for (let i = 0; i < 4; i++) this.lengths[i].setEnabled((value & (1 << i)) !== 0);
    this.dmc.setEnabled((value & 0x10) !== 0, this.cycle & 1 ? 3 : 2);
  }

  private writeFrameCounter(value: number): void {
    this.restartsWithFiveSteps = (value & 0x80) !== 0;
    this.irqDisabled = (value & 0x40) !== 0;
    if (this.irqDisabled) this.frameIrq = false;
    this.restartDelay = this.cycle & 1 ? 4 : 3;
  }

  // --- Frame counter ---

  private get steps(): readonly Step[] {
    return this.hasFiveSteps ? FIVE_STEPS : FOUR_STEPS;
  }

  private runStep(): void {
    const { actions } = this.steps[this.step];
    if (actions & QUARTER) this.clockQuarter();
    if (actions & HALF) this.clockHalf();
    if (actions & IRQ && !this.irqDisabled) this.frameIrq = true;
    this.step = (this.step + 1) % this.steps.length;
    this.cyclesToStep = this.steps[this.step].after;
  }

  private restartFrameCounter(): void {
    this.hasFiveSteps = this.restartsWithFiveSteps;
    this.step = 0;
    this.cyclesToStep = this.steps[0].after;
    if (this.hasFiveSteps) {
      this.clockQuarter();
      this.clockHalf();
    }
  }

  private clockQuarter(): void {
    this.pulse1.envelope.clock();
    this.pulse2.envelope.clock();
    this.triangle.clockLinear();
    this.noise.envelope.clock();
  }

  private clockHalf(): void {
    for (const length of this.lengths) length.clock();
    this.pulse1.clockSweep();
    this.pulse2.clockSweep();
  }

  // --- Channels ---

  private get level(): number {
    return mix(this.pulse1.output + this.pulse2.output, this.triangle.output, this.noise.output, this.dmc.output);
  }

  private runChannels(cycles: number): void {
    this.pulse1.run(cycles);
    this.pulse2.run(cycles);
    this.triangle.run(cycles);
    this.noise.run(cycles);
    this.dmc.run(cycles);
  }

  /** The same, but stops at every change to pass it on to the mixer. */
  private playChannels(cycles: number): void {
    const { pulse1, pulse2, triangle, noise, dmc, mixer } = this;
    if (this.levelBeforeLoad >= 0) {
      mixer.shiftLevel(this.level - this.levelBeforeLoad);
      this.levelBeforeLoad = -1;
    }
    while (cycles > 0) {
      mixer.setLevel(this.level);
      const span = Math.min(
        cycles,
        pulse1.steadyFor,
        pulse2.steadyFor,
        triangle.steadyFor,
        noise.steadyFor,
        dmc.steadyFor,
      );
      this.runChannels(span);
      mixer.advance(span);
      cycles -= span;
    }
  }
}
