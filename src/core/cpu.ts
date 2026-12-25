import type { StateVisitor } from './state.ts';

/**
 * Everything around the CPU.
 *
 * RAM and PRG-ROM are plain arrays, since nearly all accesses go there and nothing
 * else can notice them. The other chips lag behind and get their time through `run`.
 */
export interface CpuBus {
  /** $0000-$1FFF, repeating every 2 KiB. */
  readonly ram: Uint8Array;
  /** $8000-$FFFF, in 8 KiB banks: `prgBanks` holds their offsets into `prg`. */
  readonly prg: Uint8Array;
  readonly prgBanks: Int32Array;
  readonly nmiLine: boolean;
  readonly irqLine: boolean;
  /** The address of a byte that the sound chip needs now, or -1. The CPU stops to pass it to `receiveSample`. */
  readonly sampleAddress: number;
  receiveSample(value: number): void;
  /** Reads $2000-$7FFF. `openBus` is the last value on the bus, seen where nothing answers. */
  read(addr: number, openBus: number): number;
  /** Writes $2000-$FFFF. */
  write(addr: number, value: number): void;
  /** Hands over time that has passed, without running anything yet. */
  addTime(cycles: number): void;
  /**
   * Runs whatever is due on the other chips. Returns the number of cycles, at least 1, until
   * an interrupt line or `sampleAddress` may change.
   */
  run(): number;
}

const C = 0x01;
const Z = 0x02;
const I = 0x04;
const D = 0x08;
const B = 0x10;
const U = 0x20;
const V = 0x40;
const N = 0x80;

const BRK = 0x00;

const CYCLE_MASK = 0x3fffffff;

const OAM_DMA = 0x4014;
const OAM_DATA = 0x2004;
const PAD_1 = 0x4016;
const PAD_2 = 0x4017;

/** How long the CPU must have been stopped before it can fetch a sample. */
const SAMPLE_WAIT = 2;

const NMI_VECTOR = 0xfffa;
const RESET_VECTOR = 0xfffc;
const IRQ_VECTOR = 0xfffe;

/**
 * Ricoh 2A03 core: a 6502 without decimal mode.
 *
 * Every cycle is a bus access, dummy ones included, so other chips see registers
 * touched at the right moment.
 */
export class Cpu {
  a = 0;
  x = 0;
  y = 0;
  sp = 0;
  pc = 0;
  /** Status flags. Bit 5 is always set, bit 4 (B) exists only on the stack. */
  p = U | I;
  /** Set by a KIL opcode; only a reset recovers. */
  jammed = false;

  private readonly bus: CpuBus;
  private readonly ram: Uint8Array;
  private readonly prg: Uint8Array;
  private readonly prgBanks: Int32Array;
  private openBus = 0;

  // Time is a countdown to the next moment the other chips need attention, so
  // that a cycle costs one decrement.
  private cyclesLeft = 1;
  private countdown = 1;
  /** Cycles before the current countdown. Wraps at 2^30, about ten minutes, to stay a small integer. */
  private cyclesBefore = 0;

  /** Set when the loop has more to do after an instruction than start the next one. */
  private attention = false;
  private stopping = false;

  // Both kinds of DMA stop the CPU as soon as it reads something.
  /** The page being copied to sprite memory, or -1. */
  private dmaPage = -1;
  /** Cycles to stay stopped before the sample fetch, or -1 if none is due. */
  private sampleWait = -1;
  private isStopped = false;

  // An instruction is followed by an interrupt if there was one before its last cycle.
  private nmiLine = false;
  private nmiPending = false;
  /** The cycle in which the pending NMI arrived. */
  private nmiCycle = 0;
  private irqLine = false;
  /** The cycle in which `irqLine` last changed, or -1 if that no longer matters. */
  private irqCycle = -1;
  /** The flags before an instruction that changes I too late for its own interrupt check, or -1. */
  private flagsForIrq = -1;

  constructor(bus: CpuBus) {
    this.bus = bus;
    this.ram = bus.ram;
    this.prg = bus.prg;
    this.prgBanks = bus.prgBanks;
  }

  get cycles(): number {
    return this.cyclesBefore + this.countdown - this.cyclesLeft;
  }

  reset(): void {
    this.jammed = false;
    this.attention = false;
    this.dmaPage = this.sampleWait = -1;
    this.nmiLine = this.nmiPending = this.irqLine = false;
    this.irqCycle = this.flagsForIrq = -1;
    this.read(this.pc);
    this.read(this.pc);
    // Reset runs the interrupt sequence with writes disabled: SP moves, nothing is stored.
    for (let i = 0; i < 3; i++) {
      this.readRam(0x100 | this.sp);
      this.sp = (this.sp - 1) & 0xff;
    }
    this.p |= I;
    this.pc = this.read16(RESET_VECTOR);
    this.synchronize();
  }

  /** Runs one instruction, then the interrupt sequence if one is due. */
  step(): void {
    this.stopping = true;
    this.loop();
  }

  /** Runs until `stop` is called, which usually happens from inside `CpuBus.run`. */
  run(): void {
    this.stopping = false;
    this.loop();
  }

  /** Makes `run` return after the current instruction. */
  stop(): void {
    this.stopping = true;
  }

  /** Only between instructions. */
  visitState(state: StateVisitor): void {
    this.a = state.int(this.a);
    this.x = state.int(this.x);
    this.y = state.int(this.y);
    this.sp = state.int(this.sp);
    this.pc = state.int(this.pc);
    this.p = state.int(this.p);
    this.openBus = state.int(this.openBus);
    this.cyclesLeft = state.int(this.cyclesLeft);
    this.countdown = state.int(this.countdown);
    this.cyclesBefore = state.int(this.cyclesBefore);
    this.dmaPage = state.int(this.dmaPage);
    this.sampleWait = state.int(this.sampleWait);
    this.nmiCycle = state.int(this.nmiCycle);
    this.irqCycle = state.int(this.irqCycle);
    this.flagsForIrq = state.int(this.flagsForIrq);
    this.jammed = state.flag(this.jammed);
    this.attention = state.flag(this.attention);
    this.nmiLine = state.flag(this.nmiLine);
    this.nmiPending = state.flag(this.nmiPending);
    this.irqLine = state.flag(this.irqLine);
  }

  // --- Time and interrupts ---

  /** Tells the bus how much time has passed, and asks to be called back when this cycle ends. */
  private passTime(): void {
    const elapsed = this.countdown - this.cyclesLeft;
    this.bus.addTime(elapsed);
    this.cyclesBefore = (this.cyclesBefore + elapsed) & CYCLE_MASK;
    this.countdown = this.cyclesLeft = 1;
  }

  /** Brings the other chips up to date and looks at the interrupt lines. */
  private synchronize(): void {
    this.passTime();
    const cyclesToEvent = this.bus.run();
    // The very next read has to notice that it should start a DMA.
    this.countdown = this.cyclesLeft = this.dmaPage >= 0 && !this.isStopped ? 1 : cyclesToEvent;

    const { nmiLine, irqLine, sampleAddress } = this.bus;
    if (sampleAddress < 0) this.sampleWait = -1;
    else if (this.sampleWait < 0) this.sampleWait = SAMPLE_WAIT;
    if (nmiLine !== this.nmiLine) {
      this.nmiLine = nmiLine;
      if (nmiLine && !this.nmiPending) {
        this.nmiPending = true;
        this.nmiCycle = this.cyclesBefore;
        this.attention = true;
      }
    }
    if (irqLine !== this.irqLine) {
      this.irqLine = irqLine;
      // A line that a branch did not notice in time and that falls right away was never there.
      const unnoticed = !irqLine && this.irqCycle === this.cyclesBefore;
      this.irqCycle = unnoticed ? -1 : this.cyclesBefore;
      this.attention = true;
    }
  }

  private afterInstruction(opcode: number): void {
    const flags = this.flagsForIrq >= 0 ? this.flagsForIrq : this.p;
    this.flagsForIrq = -1;
    const now = this.cycles;
    const nmi = this.nmiPending && this.nmiCycle !== now;
    const irq = (this.irqLine ? this.irqCycle !== now : this.irqCycle === now) && (flags & I) === 0;

    if (!this.irqLine) this.irqCycle = -1;

    // The first instruction of a BRK handler always runs before another interrupt.
    if ((nmi || irq) && opcode !== BRK && !this.jammed) this.interrupt();
    this.attention = this.nmiPending || (this.irqLine && (this.p & I) === 0);
  }

  private interrupt(): void {
    this.read(this.pc);
    this.read(this.pc);
    this.enterHandler(U);
  }

  private enterHandler(pushedBits: number): void {
    this.push(this.pc >> 8);
    this.push(this.pc & 0xff);
    // An NMI arriving this late steals the vector from an IRQ or BRK.
    const vector = this.nmiPending ? NMI_VECTOR : IRQ_VECTOR;
    this.nmiPending = false;
    this.push(this.p | pushedBits);
    this.p |= I;
    this.pc = this.read16(vector);
  }

  /** For CLI, SEI and PLP: the interrupt check of the same instruction still sees the old flags. */
  private setFlagsLate(flags: number): void {
    this.flagsForIrq = this.p;
    this.p = flags;
    this.attention = true;
  }

  // --- DMA ---

  /**
   * Ends a read cycle in which the other chips were due. If a DMA was waiting for a read, it has just
   * stopped the CPU, which does the same read once more when the DMA is over.
   */
  private finishRead(addr: number, value: number): number {
    if (this.isStopped || (this.dmaPage < 0 && this.sampleWait < 0)) {
      this.synchronize();
      return value;
    }
    this.isStopped = true;
    if (this.sampleWait > 0) this.sampleWait--;
    this.synchronize();
    this.runDma(addr);
    this.isStopped = false;
    return this.read(addr);
  }

  /**
   * Copies a page to sprite memory, fetches a sample, or both at once. Reads happen in even cycles
   * and writes in odd ones. A sample takes over a read, and the copy continues two cycles later.
   */
  private runDma(addr: number): void {
    let copied = 0;
    let value = 0;
    let hasValue = false;
    while (this.dmaPage >= 0 || this.sampleWait >= 0) {
      const canRead = (this.cycles & 1) === 0;
      const { sampleWait } = this;
      if (sampleWait > 0) this.sampleWait--;
      if (canRead && sampleWait === 0) {
        const sample = this.read(this.bus.sampleAddress);
        this.bus.receiveSample(sample);
        this.sampleWait = -1;
      } else if (canRead && this.dmaPage >= 0) {
        value = this.read((this.dmaPage << 8) | copied);
        hasValue = true;
      } else if (hasValue) {
        hasValue = false;
        if (++copied === 0x100) this.dmaPage = -1;
        this.write(OAM_DATA, value);
      } else {
        this.repeatRead(addr);
      }
    }
  }

  /** A stopped CPU keeps reading the same address, but the pads take that for a single long read. */
  private repeatRead(addr: number): void {
    if (addr !== PAD_1 && addr !== PAD_2) this.read(addr);
    else if (--this.cyclesLeft === 0) this.synchronize();
  }

  // --- Bus access: each call is one cycle ---

  private read(addr: number): number {
    let value: number;
    if (addr >= 0x8000) value = this.prg[this.prgBanks[(addr >> 13) & 3] + (addr & 0x1fff)];
    else if (addr < 0x2000) value = this.ram[addr & 0x7ff];
    else value = this.readBus(addr);
    this.openBus = value;
    return --this.cyclesLeft === 0 ? this.finishRead(addr, value) : value;
  }

  private write(addr: number, value: number): void {
    this.openBus = value;
    if (addr < 0x2000) this.ram[addr & 0x7ff] = value;
    else this.writeBus(addr, value);
    if (--this.cyclesLeft === 0) this.synchronize();
  }

  /** `read` for the zero page and the stack. */
  private readRam(addr: number): number {
    const value = this.ram[addr];
    this.openBus = value;
    return --this.cyclesLeft === 0 ? this.finishRead(addr, value) : value;
  }

  /** `write` for the zero page and the stack. */
  private writeRam(addr: number, value: number): void {
    this.ram[addr] = value;
    this.openBus = value;
    if (--this.cyclesLeft === 0) this.synchronize();
  }

  private readBus(addr: number): number {
    // Memory on the cartridge is nobody else's business. Registers belong to chips that must be up to date.
    if (addr < 0x6000) this.passTime();
    return this.bus.read(addr, this.openBus);
  }

  private writeBus(addr: number, value: number): void {
    if (addr < 0x6000 || addr >= 0x8000) this.passTime();
    this.bus.write(addr, value);
    if (addr === OAM_DMA) this.dmaPage = value;
  }

  private fetch(): number {
    const { pc } = this;
    this.pc = (pc + 1) & 0xffff;
    if (pc < 0x8000) return this.read(pc);
    const value = this.prg[this.prgBanks[(pc >> 13) & 3] + (pc & 0x1fff)];
    this.openBus = value;
    return --this.cyclesLeft === 0 ? this.finishRead(pc, value) : value;
  }

  private read16(addr: number): number {
    const lo = this.read(addr);
    return lo | (this.read(addr + 1) << 8);
  }

  private push(value: number): void {
    this.writeRam(0x100 | this.sp, value);
    this.sp = (this.sp - 1) & 0xff;
  }

  private pull(): number {
    this.sp = (this.sp + 1) & 0xff;
    return this.readRam(0x100 | this.sp);
  }

  // --- Addressing modes: each returns the effective address ---

  private zp(): number {
    return this.fetch();
  }

  private zpIndexed(index: number): number {
    const base = this.fetch();
    this.readRam(base);
    return (base + index) & 0xff;
  }

  private abs(): number {
    const lo = this.fetch();
    return lo | (this.fetch() << 8);
  }

  /** Reads skip the address fix-up cycle when no page is crossed. */
  private indexedForRead(base: number, index: number): number {
    const addr = (base + index) & 0xffff;
    if ((addr ^ base) & 0xff00) this.read((base & 0xff00) | (addr & 0xff));
    return addr;
  }

  /** Writes and read-modify-writes always take the fix-up cycle. */
  private indexedForWrite(base: number, index: number): number {
    const addr = (base + index) & 0xffff;
    this.read((base & 0xff00) | (addr & 0xff));
    return addr;
  }

  private indX(): number {
    const ptr = this.zpIndexed(this.x);
    const lo = this.readRam(ptr);
    return lo | (this.readRam((ptr + 1) & 0xff) << 8);
  }

  /** The pointer of (zp),Y before Y is added. */
  private indYBase(): number {
    const ptr = this.fetch();
    const lo = this.readRam(ptr);
    return lo | (this.readRam((ptr + 1) & 0xff) << 8);
  }

  private absXRead(): number {
    return this.indexedForRead(this.abs(), this.x);
  }

  private absYRead(): number {
    return this.indexedForRead(this.abs(), this.y);
  }

  private indYRead(): number {
    return this.indexedForRead(this.indYBase(), this.y);
  }

  private absXWrite(): number {
    return this.indexedForWrite(this.abs(), this.x);
  }

  private absYWrite(): number {
    return this.indexedForWrite(this.abs(), this.y);
  }

  private indYWrite(): number {
    return this.indexedForWrite(this.indYBase(), this.y);
  }

  /** The unused operand fetch of one-byte instructions. */
  private implied(): void {
    this.read(this.pc);
  }

  // --- Operations ---

  private setNZ(value: number): number {
    this.p = (this.p & ~(N | Z)) | (value & N) | (value === 0 ? Z : 0);
    return value;
  }

  private setCarry(on: boolean): void {
    this.p = on ? this.p | C : this.p & ~C;
  }

  private lda(value: number): void {
    this.a = this.setNZ(value);
  }

  private ldx(value: number): void {
    this.x = this.setNZ(value);
  }

  private ldy(value: number): void {
    this.y = this.setNZ(value);
  }

  private lax(value: number): void {
    this.a = this.x = this.setNZ(value);
  }

  private ora(value: number): void {
    this.a = this.setNZ(this.a | value);
  }

  private and(value: number): void {
    this.a = this.setNZ(this.a & value);
  }

  private eor(value: number): void {
    this.a = this.setNZ(this.a ^ value);
  }

  private adc(value: number): void {
    const sum = this.a + value + (this.p & C);
    this.p &= ~(C | V);
    if (sum > 0xff) this.p |= C;
    if (~(this.a ^ value) & (this.a ^ sum) & 0x80) this.p |= V;
    this.a = this.setNZ(sum & 0xff);
  }

  private sbc(value: number): void {
    this.adc(value ^ 0xff);
  }

  private compare(register: number, value: number): void {
    this.setCarry(register >= value);
    this.setNZ((register - value) & 0xff);
  }

  private bit(value: number): void {
    this.p = (this.p & ~(N | V | Z)) | (value & (N | V)) | ((value & this.a) === 0 ? Z : 0);
  }

  private asl(value: number): number {
    this.setCarry((value & 0x80) !== 0);
    return this.setNZ((value << 1) & 0xff);
  }

  private lsr(value: number): number {
    this.setCarry((value & 1) !== 0);
    return this.setNZ(value >> 1);
  }

  private rol(value: number): number {
    const carry = this.p & C;
    this.setCarry((value & 0x80) !== 0);
    return this.setNZ(((value << 1) & 0xff) | carry);
  }

  private ror(value: number): number {
    const carry = (this.p & C) << 7;
    this.setCarry((value & 1) !== 0);
    return this.setNZ((value >> 1) | carry);
  }

  /** Reads a value for a read-modify-write, which first writes it back unchanged. */
  private readForModify(addr: number): number {
    const value = this.read(addr);
    this.write(addr, value);
    return value;
  }

  private aslAt(addr: number): void {
    this.write(addr, this.asl(this.readForModify(addr)));
  }

  private lsrAt(addr: number): void {
    this.write(addr, this.lsr(this.readForModify(addr)));
  }

  private rolAt(addr: number): void {
    this.write(addr, this.rol(this.readForModify(addr)));
  }

  private rorAt(addr: number): void {
    this.write(addr, this.ror(this.readForModify(addr)));
  }

  private incAt(addr: number): void {
    this.write(addr, this.setNZ((this.readForModify(addr) + 1) & 0xff));
  }

  private decAt(addr: number): void {
    this.write(addr, this.setNZ((this.readForModify(addr) - 1) & 0xff));
  }

  private slo(addr: number): void {
    const value = this.asl(this.readForModify(addr));
    this.write(addr, value);
    this.ora(value);
  }

  private rla(addr: number): void {
    const value = this.rol(this.readForModify(addr));
    this.write(addr, value);
    this.and(value);
  }

  private sre(addr: number): void {
    const value = this.lsr(this.readForModify(addr));
    this.write(addr, value);
    this.eor(value);
  }

  private rra(addr: number): void {
    const value = this.ror(this.readForModify(addr));
    this.write(addr, value);
    this.adc(value);
  }

  private dcp(addr: number): void {
    const value = (this.readForModify(addr) - 1) & 0xff;
    this.write(addr, value);
    this.compare(this.a, value);
  }

  private isc(addr: number): void {
    const value = (this.readForModify(addr) + 1) & 0xff;
    this.write(addr, value);
    this.sbc(value);
  }

  /**
   * SHA, SHX, SHY and TAS store `register & (high byte of base + 1)`.
   * When indexing crosses a page, that value also replaces the high address byte.
   */
  private storeAndHigh(base: number, index: number, register: number): void {
    const addr = this.indexedForWrite(base, index);
    const value = register & ((base >> 8) + 1);
    const crossed = ((addr ^ base) & 0xff00) !== 0;
    this.write(crossed ? (value << 8) | (addr & 0xff) : addr, value);
  }

  private branch(taken: boolean): void {
    const offset = (this.fetch() << 24) >> 24;
    if (!taken) return;
    // A taken branch does not poll on its extra cycle, so an IRQ that has only just arrived waits.
    if (this.irqLine && this.irqCycle === this.cycles) this.irqCycle++;
    this.read(this.pc);
    const target = (this.pc + offset) & 0xffff;
    if ((target ^ this.pc) & 0xff00) this.read((this.pc & 0xff00) | (target & 0xff));
    this.pc = target;
  }

  // --- Instructions ---

  /** One big function: a call per instruction would cost more than most instructions do. */
  private loop(): void {
    do {
      const opcode = this.fetch();
      switch (opcode) {
        // Load
        case 0xa9: this.lda(this.fetch()); break;
        case 0xa5: this.lda(this.readRam(this.zp())); break;
        case 0xb5: this.lda(this.readRam(this.zpIndexed(this.x))); break;
        case 0xad: this.lda(this.read(this.abs())); break;
        case 0xbd: this.lda(this.read(this.absXRead())); break;
        case 0xb9: this.lda(this.read(this.absYRead())); break;
        case 0xa1: this.lda(this.read(this.indX())); break;
        case 0xb1: this.lda(this.read(this.indYRead())); break;
        case 0xa2: this.ldx(this.fetch()); break;
        case 0xa6: this.ldx(this.readRam(this.zp())); break;
        case 0xb6: this.ldx(this.readRam(this.zpIndexed(this.y))); break;
        case 0xae: this.ldx(this.read(this.abs())); break;
        case 0xbe: this.ldx(this.read(this.absYRead())); break;
        case 0xa0: this.ldy(this.fetch()); break;
        case 0xa4: this.ldy(this.readRam(this.zp())); break;
        case 0xb4: this.ldy(this.readRam(this.zpIndexed(this.x))); break;
        case 0xac: this.ldy(this.read(this.abs())); break;
        case 0xbc: this.ldy(this.read(this.absXRead())); break;

        // Store
        case 0x85: this.writeRam(this.zp(), this.a); break;
        case 0x95: this.writeRam(this.zpIndexed(this.x), this.a); break;
        case 0x8d: this.write(this.abs(), this.a); break;
        case 0x9d: this.write(this.absXWrite(), this.a); break;
        case 0x99: this.write(this.absYWrite(), this.a); break;
        case 0x81: this.write(this.indX(), this.a); break;
        case 0x91: this.write(this.indYWrite(), this.a); break;
        case 0x86: this.writeRam(this.zp(), this.x); break;
        case 0x96: this.writeRam(this.zpIndexed(this.y), this.x); break;
        case 0x8e: this.write(this.abs(), this.x); break;
        case 0x84: this.writeRam(this.zp(), this.y); break;
        case 0x94: this.writeRam(this.zpIndexed(this.x), this.y); break;
        case 0x8c: this.write(this.abs(), this.y); break;

        // Transfer
        case 0xaa: this.implied(); this.ldx(this.a); break;
        case 0xa8: this.implied(); this.ldy(this.a); break;
        case 0xba: this.implied(); this.ldx(this.sp); break;
        case 0x8a: this.implied(); this.lda(this.x); break;
        case 0x98: this.implied(); this.lda(this.y); break;
        case 0x9a: this.implied(); this.sp = this.x; break;

        // Stack
        case 0x48: this.implied(); this.push(this.a); break;
        case 0x08: this.implied(); this.push(this.p | B | U); break;
        case 0x68: this.implied(); this.readRam(0x100 | this.sp); this.lda(this.pull()); break;
        case 0x28: this.implied(); this.readRam(0x100 | this.sp); this.setFlagsLate((this.pull() & ~B) | U); break;

        // Logic
        case 0x09: this.ora(this.fetch()); break;
        case 0x05: this.ora(this.readRam(this.zp())); break;
        case 0x15: this.ora(this.readRam(this.zpIndexed(this.x))); break;
        case 0x0d: this.ora(this.read(this.abs())); break;
        case 0x1d: this.ora(this.read(this.absXRead())); break;
        case 0x19: this.ora(this.read(this.absYRead())); break;
        case 0x01: this.ora(this.read(this.indX())); break;
        case 0x11: this.ora(this.read(this.indYRead())); break;
        case 0x29: this.and(this.fetch()); break;
        case 0x25: this.and(this.readRam(this.zp())); break;
        case 0x35: this.and(this.readRam(this.zpIndexed(this.x))); break;
        case 0x2d: this.and(this.read(this.abs())); break;
        case 0x3d: this.and(this.read(this.absXRead())); break;
        case 0x39: this.and(this.read(this.absYRead())); break;
        case 0x21: this.and(this.read(this.indX())); break;
        case 0x31: this.and(this.read(this.indYRead())); break;
        case 0x49: this.eor(this.fetch()); break;
        case 0x45: this.eor(this.readRam(this.zp())); break;
        case 0x55: this.eor(this.readRam(this.zpIndexed(this.x))); break;
        case 0x4d: this.eor(this.read(this.abs())); break;
        case 0x5d: this.eor(this.read(this.absXRead())); break;
        case 0x59: this.eor(this.read(this.absYRead())); break;
        case 0x41: this.eor(this.read(this.indX())); break;
        case 0x51: this.eor(this.read(this.indYRead())); break;
        case 0x24: this.bit(this.readRam(this.zp())); break;
        case 0x2c: this.bit(this.read(this.abs())); break;

        // Arithmetic
        case 0x69: this.adc(this.fetch()); break;
        case 0x65: this.adc(this.readRam(this.zp())); break;
        case 0x75: this.adc(this.readRam(this.zpIndexed(this.x))); break;
        case 0x6d: this.adc(this.read(this.abs())); break;
        case 0x7d: this.adc(this.read(this.absXRead())); break;
        case 0x79: this.adc(this.read(this.absYRead())); break;
        case 0x61: this.adc(this.read(this.indX())); break;
        case 0x71: this.adc(this.read(this.indYRead())); break;
        case 0xe9: case 0xeb: this.sbc(this.fetch()); break;
        case 0xe5: this.sbc(this.readRam(this.zp())); break;
        case 0xf5: this.sbc(this.readRam(this.zpIndexed(this.x))); break;
        case 0xed: this.sbc(this.read(this.abs())); break;
        case 0xfd: this.sbc(this.read(this.absXRead())); break;
        case 0xf9: this.sbc(this.read(this.absYRead())); break;
        case 0xe1: this.sbc(this.read(this.indX())); break;
        case 0xf1: this.sbc(this.read(this.indYRead())); break;
        case 0xc9: this.compare(this.a, this.fetch()); break;
        case 0xc5: this.compare(this.a, this.readRam(this.zp())); break;
        case 0xd5: this.compare(this.a, this.readRam(this.zpIndexed(this.x))); break;
        case 0xcd: this.compare(this.a, this.read(this.abs())); break;
        case 0xdd: this.compare(this.a, this.read(this.absXRead())); break;
        case 0xd9: this.compare(this.a, this.read(this.absYRead())); break;
        case 0xc1: this.compare(this.a, this.read(this.indX())); break;
        case 0xd1: this.compare(this.a, this.read(this.indYRead())); break;
        case 0xe0: this.compare(this.x, this.fetch()); break;
        case 0xe4: this.compare(this.x, this.readRam(this.zp())); break;
        case 0xec: this.compare(this.x, this.read(this.abs())); break;
        case 0xc0: this.compare(this.y, this.fetch()); break;
        case 0xc4: this.compare(this.y, this.readRam(this.zp())); break;
        case 0xcc: this.compare(this.y, this.read(this.abs())); break;

        // Increment and decrement
        case 0xe6: this.incAt(this.zp()); break;
        case 0xf6: this.incAt(this.zpIndexed(this.x)); break;
        case 0xee: this.incAt(this.abs()); break;
        case 0xfe: this.incAt(this.absXWrite()); break;
        case 0xc6: this.decAt(this.zp()); break;
        case 0xd6: this.decAt(this.zpIndexed(this.x)); break;
        case 0xce: this.decAt(this.abs()); break;
        case 0xde: this.decAt(this.absXWrite()); break;
        case 0xe8: this.implied(); this.ldx((this.x + 1) & 0xff); break;
        case 0xc8: this.implied(); this.ldy((this.y + 1) & 0xff); break;
        case 0xca: this.implied(); this.ldx((this.x - 1) & 0xff); break;
        case 0x88: this.implied(); this.ldy((this.y - 1) & 0xff); break;

        // Shift
        case 0x0a: this.implied(); this.a = this.asl(this.a); break;
        case 0x06: this.aslAt(this.zp()); break;
        case 0x16: this.aslAt(this.zpIndexed(this.x)); break;
        case 0x0e: this.aslAt(this.abs()); break;
        case 0x1e: this.aslAt(this.absXWrite()); break;
        case 0x4a: this.implied(); this.a = this.lsr(this.a); break;
        case 0x46: this.lsrAt(this.zp()); break;
        case 0x56: this.lsrAt(this.zpIndexed(this.x)); break;
        case 0x4e: this.lsrAt(this.abs()); break;
        case 0x5e: this.lsrAt(this.absXWrite()); break;
        case 0x2a: this.implied(); this.a = this.rol(this.a); break;
        case 0x26: this.rolAt(this.zp()); break;
        case 0x36: this.rolAt(this.zpIndexed(this.x)); break;
        case 0x2e: this.rolAt(this.abs()); break;
        case 0x3e: this.rolAt(this.absXWrite()); break;
        case 0x6a: this.implied(); this.a = this.ror(this.a); break;
        case 0x66: this.rorAt(this.zp()); break;
        case 0x76: this.rorAt(this.zpIndexed(this.x)); break;
        case 0x6e: this.rorAt(this.abs()); break;
        case 0x7e: this.rorAt(this.absXWrite()); break;

        // Flags
        case 0x18: this.implied(); this.p &= ~C; break;
        case 0x38: this.implied(); this.p |= C; break;
        case 0x58: this.implied(); this.setFlagsLate(this.p & ~I); break;
        case 0x78: this.implied(); this.setFlagsLate(this.p | I); break;
        case 0xb8: this.implied(); this.p &= ~V; break;
        case 0xd8: this.implied(); this.p &= ~D; break;
        case 0xf8: this.implied(); this.p |= D; break;

        // Branch
        case 0x10: this.branch((this.p & N) === 0); break;
        case 0x30: this.branch((this.p & N) !== 0); break;
        case 0x50: this.branch((this.p & V) === 0); break;
        case 0x70: this.branch((this.p & V) !== 0); break;
        case 0x90: this.branch((this.p & C) === 0); break;
        case 0xb0: this.branch((this.p & C) !== 0); break;
        case 0xd0: this.branch((this.p & Z) === 0); break;
        case 0xf0: this.branch((this.p & Z) !== 0); break;

        // Jump
        case 0x4c: this.pc = this.abs(); break;
        case 0x6c: {
          // The pointer's high byte is read from the same page: JMP ($10FF) uses $10FF and $1000.
          const ptr = this.abs();
          const lo = this.read(ptr);
          this.pc = lo | (this.read((ptr & 0xff00) | ((ptr + 1) & 0xff)) << 8);
          break;
        }
        case 0x20: {
          const lo = this.fetch();
          this.readRam(0x100 | this.sp);
          this.push(this.pc >> 8);
          this.push(this.pc & 0xff);
          this.pc = lo | (this.read(this.pc) << 8);
          break;
        }
        case 0x60: {
          this.implied();
          this.readRam(0x100 | this.sp);
          const lo = this.pull();
          this.pc = lo | (this.pull() << 8);
          this.fetch();
          break;
        }
        case 0x40: {
          this.implied();
          this.readRam(0x100 | this.sp);
          this.p = (this.pull() & ~B) | U;
          this.attention = true;
          const lo = this.pull();
          this.pc = lo | (this.pull() << 8);
          break;
        }
        case BRK:
          this.fetch();
          this.enterHandler(B | U);
          break;

        // NOP, documented and not. The ones with an operand still read it.
        case 0xea: case 0x1a: case 0x3a: case 0x5a: case 0x7a: case 0xda: case 0xfa:
          this.implied();
          break;
        case 0x80: case 0x82: case 0x89: case 0xc2: case 0xe2:
          this.fetch();
          break;
        case 0x04: case 0x44: case 0x64:
          this.readRam(this.zp());
          break;
        case 0x14: case 0x34: case 0x54: case 0x74: case 0xd4: case 0xf4:
          this.readRam(this.zpIndexed(this.x));
          break;
        case 0x0c:
          this.read(this.abs());
          break;
        case 0x1c: case 0x3c: case 0x5c: case 0x7c: case 0xdc: case 0xfc:
          this.read(this.absXRead());
          break;

        // Undocumented: load and store
        case 0xa7: this.lax(this.readRam(this.zp())); break;
        case 0xb7: this.lax(this.readRam(this.zpIndexed(this.y))); break;
        case 0xaf: this.lax(this.read(this.abs())); break;
        case 0xbf: this.lax(this.read(this.absYRead())); break;
        case 0xa3: this.lax(this.read(this.indX())); break;
        case 0xb3: this.lax(this.read(this.indYRead())); break;
        case 0x87: this.writeRam(this.zp(), this.a & this.x); break;
        case 0x97: this.writeRam(this.zpIndexed(this.y), this.a & this.x); break;
        case 0x8f: this.write(this.abs(), this.a & this.x); break;
        case 0x83: this.write(this.indX(), this.a & this.x); break;

        // Undocumented: read-modify-write combined with an accumulator operation
        case 0x07: this.slo(this.zp()); break;
        case 0x17: this.slo(this.zpIndexed(this.x)); break;
        case 0x0f: this.slo(this.abs()); break;
        case 0x1f: this.slo(this.absXWrite()); break;
        case 0x1b: this.slo(this.absYWrite()); break;
        case 0x03: this.slo(this.indX()); break;
        case 0x13: this.slo(this.indYWrite()); break;
        case 0x27: this.rla(this.zp()); break;
        case 0x37: this.rla(this.zpIndexed(this.x)); break;
        case 0x2f: this.rla(this.abs()); break;
        case 0x3f: this.rla(this.absXWrite()); break;
        case 0x3b: this.rla(this.absYWrite()); break;
        case 0x23: this.rla(this.indX()); break;
        case 0x33: this.rla(this.indYWrite()); break;
        case 0x47: this.sre(this.zp()); break;
        case 0x57: this.sre(this.zpIndexed(this.x)); break;
        case 0x4f: this.sre(this.abs()); break;
        case 0x5f: this.sre(this.absXWrite()); break;
        case 0x5b: this.sre(this.absYWrite()); break;
        case 0x43: this.sre(this.indX()); break;
        case 0x53: this.sre(this.indYWrite()); break;
        case 0x67: this.rra(this.zp()); break;
        case 0x77: this.rra(this.zpIndexed(this.x)); break;
        case 0x6f: this.rra(this.abs()); break;
        case 0x7f: this.rra(this.absXWrite()); break;
        case 0x7b: this.rra(this.absYWrite()); break;
        case 0x63: this.rra(this.indX()); break;
        case 0x73: this.rra(this.indYWrite()); break;
        case 0xc7: this.dcp(this.zp()); break;
        case 0xd7: this.dcp(this.zpIndexed(this.x)); break;
        case 0xcf: this.dcp(this.abs()); break;
        case 0xdf: this.dcp(this.absXWrite()); break;
        case 0xdb: this.dcp(this.absYWrite()); break;
        case 0xc3: this.dcp(this.indX()); break;
        case 0xd3: this.dcp(this.indYWrite()); break;
        case 0xe7: this.isc(this.zp()); break;
        case 0xf7: this.isc(this.zpIndexed(this.x)); break;
        case 0xef: this.isc(this.abs()); break;
        case 0xff: this.isc(this.absXWrite()); break;
        case 0xfb: this.isc(this.absYWrite()); break;
        case 0xe3: this.isc(this.indX()); break;
        case 0xf3: this.isc(this.indYWrite()); break;

        // Undocumented: immediate
        case 0x0b: case 0x2b: // ANC
          this.and(this.fetch());
          this.setCarry((this.a & 0x80) !== 0);
          break;
        case 0x4b: // ALR
          this.a = this.lsr(this.a & this.fetch());
          break;
        case 0x6b: { // ARR
          this.a = this.setNZ(((this.a & this.fetch()) >> 1) | ((this.p & C) << 7));
          this.setCarry((this.a & 0x40) !== 0);
          this.p = (this.p & ~V) | ((this.a ^ (this.a << 1)) & V);
          break;
        }
        case 0xcb: { // AXS
          const value = this.fetch();
          const masked = this.a & this.x;
          this.compare(masked, value);
          this.x = (masked - value) & 0xff;
          break;
        }
        // XAA and LXA mix in a constant that varies between chips; these are the values common on the NES.
        case 0x8b: this.lda((this.a | 0xee) & this.x & this.fetch()); break;
        case 0xab: this.lax(this.fetch()); break;

        // Undocumented: unstable stores and LAS
        case 0x9f: this.storeAndHigh(this.abs(), this.y, this.a & this.x); break;
        case 0x93: this.storeAndHigh(this.indYBase(), this.y, this.a & this.x); break;
        case 0x9e: this.storeAndHigh(this.abs(), this.y, this.x); break;
        case 0x9c: this.storeAndHigh(this.abs(), this.x, this.y); break;
        case 0x9b:
          this.sp = this.a & this.x;
          this.storeAndHigh(this.abs(), this.y, this.sp);
          break;
        case 0xbb:
          this.lax(this.read(this.absYRead()) & this.sp);
          this.sp = this.a;
          break;

        // KIL: 02 12 22 32 42 52 62 72 92 B2 D2 F2
        default:
          // Stays on the same opcode, so that time goes on.
          this.jammed = true;
          this.pc = (this.pc - 1) & 0xffff;
          break;
      }
      if (this.attention) this.afterInstruction(opcode);
    } while (!this.stopping);
    this.synchronize();
  }
}
