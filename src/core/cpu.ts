/** Memory as the CPU sees it. Each call takes one CPU cycle. */
export interface CpuBus {
  readonly nmiLine: boolean;
  readonly irqLine: boolean;
  read(addr: number): number;
  write(addr: number, value: number): void;
}

const C = 0x01;
const Z = 0x02;
const I = 0x04;
const D = 0x08;
const B = 0x10;
const U = 0x20;
const V = 0x40;
const N = 0x80;

const OAM_DMA = 0x4014;
const OAM_DATA = 0x2004;

const NMI_VECTOR = 0xfffa;
const RESET_VECTOR = 0xfffc;
const IRQ_VECTOR = 0xfffe;

/**
 * Ricoh 2A03 core: a 6502 without decimal mode.
 *
 * Every cycle is a real bus access, dummy ones included, so other chips can
 * be clocked from the bus and see registers touched at the right moment.
 */
export class Cpu {
  a = 0;
  x = 0;
  y = 0;
  sp = 0;
  pc = 0;
  /** Status flags. Bit 5 is always set, bit 4 (B) exists only on the stack. */
  p = U | I;
  cycles = 0;
  /** Set by a KIL opcode; only a reset recovers. */
  jammed = false;

  // Interrupts are polled before the last cycle of an instruction, so the
  // `prev` values, one cycle old, decide whether one is taken.
  private nmiPending = false;
  private prevNmiPending = false;
  private prevNmiLine = false;
  private irqPending = false;
  private prevIrqPending = false;

  /** The page waiting to be copied to sprite memory, or -1. */
  private dmaPage = -1;

  private readonly bus: CpuBus;

  constructor(bus: CpuBus) {
    this.bus = bus;
  }

  reset(): void {
    this.jammed = false;
    this.nmiPending = this.prevNmiPending = this.prevNmiLine = false;
    this.irqPending = this.prevIrqPending = false;
    this.dmaPage = -1;
    this.read(this.pc);
    this.read(this.pc);
    // Reset runs the interrupt sequence with writes disabled: SP moves, nothing is stored.
    for (let i = 0; i < 3; i++) {
      this.read(0x100 | this.sp);
      this.sp = (this.sp - 1) & 0xff;
    }
    this.p |= I;
    this.pc = this.read16(RESET_VECTOR);
  }

  /** Runs one instruction, then the interrupt sequence if one is due. */
  step(): void {
    if (this.jammed) {
      this.read(this.pc);
      return;
    }
    this.execute(this.fetch());
    if (this.prevNmiPending || this.prevIrqPending) this.interrupt();
  }

  // --- Bus access ---

  private read(addr: number): number {
    // DMA can only stop the CPU on a read.
    if (this.dmaPage >= 0) this.runOamDma(addr);
    return this.readCycle(addr);
  }

  private readCycle(addr: number): number {
    this.cycles++;
    const value = this.bus.read(addr);
    this.pollInterrupts();
    return value;
  }

  private write(addr: number, value: number): void {
    this.cycles++;
    this.bus.write(addr, value);
    if (addr === OAM_DMA) this.dmaPage = value;
    this.pollInterrupts();
  }

  /** Copies a page to sprite memory in 513 cycles, or 514 when it has to wait for a read cycle. */
  private runOamDma(haltedAddr: number): void {
    const base = this.dmaPage << 8;
    this.dmaPage = -1;
    this.readCycle(haltedAddr);
    if (this.cycles & 1) this.readCycle(haltedAddr);
    for (let i = 0; i < 0x100; i++) this.write(OAM_DATA, this.readCycle(base | i));
  }

  private pollInterrupts(): void {
    const nmiLine = this.bus.nmiLine;
    this.prevNmiPending = this.nmiPending;
    if (nmiLine && !this.prevNmiLine) this.nmiPending = true;
    this.prevNmiLine = nmiLine;
    this.prevIrqPending = this.irqPending;
    this.irqPending = this.bus.irqLine && (this.p & I) === 0;
  }

  private fetch(): number {
    const value = this.read(this.pc);
    this.pc = (this.pc + 1) & 0xffff;
    return value;
  }

  private read16(addr: number): number {
    const lo = this.read(addr);
    return lo | (this.read(addr + 1) << 8);
  }

  private push(value: number): void {
    this.write(0x100 | this.sp, value);
    this.sp = (this.sp - 1) & 0xff;
  }

  private pull(): number {
    this.sp = (this.sp + 1) & 0xff;
    return this.read(0x100 | this.sp);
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
    if (this.nmiPending) this.nmiPending = false;
    this.push(this.p | pushedBits);
    this.p |= I;
    this.pc = this.read16(vector);
  }

  // --- Addressing modes: each returns the effective address ---

  private zp(): number {
    return this.fetch();
  }

  private zpIndexed(index: number): number {
    const base = this.fetch();
    this.read(base);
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
    const lo = this.read(ptr);
    return lo | (this.read((ptr + 1) & 0xff) << 8);
  }

  /** The pointer of (zp),Y before Y is added. */
  private indYBase(): number {
    const ptr = this.fetch();
    const lo = this.read(ptr);
    return lo | (this.read((ptr + 1) & 0xff) << 8);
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
    if (this.irqPending && !this.prevIrqPending) this.irqPending = false;
    this.read(this.pc);
    const target = (this.pc + offset) & 0xffff;
    if ((target ^ this.pc) & 0xff00) this.read((this.pc & 0xff00) | (target & 0xff));
    this.pc = target;
  }

  private execute(opcode: number): void {
    switch (opcode) {
      // Load
      case 0xa9: this.lda(this.fetch()); break;
      case 0xa5: this.lda(this.read(this.zp())); break;
      case 0xb5: this.lda(this.read(this.zpIndexed(this.x))); break;
      case 0xad: this.lda(this.read(this.abs())); break;
      case 0xbd: this.lda(this.read(this.absXRead())); break;
      case 0xb9: this.lda(this.read(this.absYRead())); break;
      case 0xa1: this.lda(this.read(this.indX())); break;
      case 0xb1: this.lda(this.read(this.indYRead())); break;
      case 0xa2: this.ldx(this.fetch()); break;
      case 0xa6: this.ldx(this.read(this.zp())); break;
      case 0xb6: this.ldx(this.read(this.zpIndexed(this.y))); break;
      case 0xae: this.ldx(this.read(this.abs())); break;
      case 0xbe: this.ldx(this.read(this.absYRead())); break;
      case 0xa0: this.ldy(this.fetch()); break;
      case 0xa4: this.ldy(this.read(this.zp())); break;
      case 0xb4: this.ldy(this.read(this.zpIndexed(this.x))); break;
      case 0xac: this.ldy(this.read(this.abs())); break;
      case 0xbc: this.ldy(this.read(this.absXRead())); break;

      // Store
      case 0x85: this.write(this.zp(), this.a); break;
      case 0x95: this.write(this.zpIndexed(this.x), this.a); break;
      case 0x8d: this.write(this.abs(), this.a); break;
      case 0x9d: this.write(this.absXWrite(), this.a); break;
      case 0x99: this.write(this.absYWrite(), this.a); break;
      case 0x81: this.write(this.indX(), this.a); break;
      case 0x91: this.write(this.indYWrite(), this.a); break;
      case 0x86: this.write(this.zp(), this.x); break;
      case 0x96: this.write(this.zpIndexed(this.y), this.x); break;
      case 0x8e: this.write(this.abs(), this.x); break;
      case 0x84: this.write(this.zp(), this.y); break;
      case 0x94: this.write(this.zpIndexed(this.x), this.y); break;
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
      case 0x68: this.implied(); this.read(0x100 | this.sp); this.lda(this.pull()); break;
      case 0x28: this.implied(); this.read(0x100 | this.sp); this.p = (this.pull() & ~B) | U; break;

      // Logic
      case 0x09: this.ora(this.fetch()); break;
      case 0x05: this.ora(this.read(this.zp())); break;
      case 0x15: this.ora(this.read(this.zpIndexed(this.x))); break;
      case 0x0d: this.ora(this.read(this.abs())); break;
      case 0x1d: this.ora(this.read(this.absXRead())); break;
      case 0x19: this.ora(this.read(this.absYRead())); break;
      case 0x01: this.ora(this.read(this.indX())); break;
      case 0x11: this.ora(this.read(this.indYRead())); break;
      case 0x29: this.and(this.fetch()); break;
      case 0x25: this.and(this.read(this.zp())); break;
      case 0x35: this.and(this.read(this.zpIndexed(this.x))); break;
      case 0x2d: this.and(this.read(this.abs())); break;
      case 0x3d: this.and(this.read(this.absXRead())); break;
      case 0x39: this.and(this.read(this.absYRead())); break;
      case 0x21: this.and(this.read(this.indX())); break;
      case 0x31: this.and(this.read(this.indYRead())); break;
      case 0x49: this.eor(this.fetch()); break;
      case 0x45: this.eor(this.read(this.zp())); break;
      case 0x55: this.eor(this.read(this.zpIndexed(this.x))); break;
      case 0x4d: this.eor(this.read(this.abs())); break;
      case 0x5d: this.eor(this.read(this.absXRead())); break;
      case 0x59: this.eor(this.read(this.absYRead())); break;
      case 0x41: this.eor(this.read(this.indX())); break;
      case 0x51: this.eor(this.read(this.indYRead())); break;
      case 0x24: this.bit(this.read(this.zp())); break;
      case 0x2c: this.bit(this.read(this.abs())); break;

      // Arithmetic
      case 0x69: this.adc(this.fetch()); break;
      case 0x65: this.adc(this.read(this.zp())); break;
      case 0x75: this.adc(this.read(this.zpIndexed(this.x))); break;
      case 0x6d: this.adc(this.read(this.abs())); break;
      case 0x7d: this.adc(this.read(this.absXRead())); break;
      case 0x79: this.adc(this.read(this.absYRead())); break;
      case 0x61: this.adc(this.read(this.indX())); break;
      case 0x71: this.adc(this.read(this.indYRead())); break;
      case 0xe9: case 0xeb: this.sbc(this.fetch()); break;
      case 0xe5: this.sbc(this.read(this.zp())); break;
      case 0xf5: this.sbc(this.read(this.zpIndexed(this.x))); break;
      case 0xed: this.sbc(this.read(this.abs())); break;
      case 0xfd: this.sbc(this.read(this.absXRead())); break;
      case 0xf9: this.sbc(this.read(this.absYRead())); break;
      case 0xe1: this.sbc(this.read(this.indX())); break;
      case 0xf1: this.sbc(this.read(this.indYRead())); break;
      case 0xc9: this.compare(this.a, this.fetch()); break;
      case 0xc5: this.compare(this.a, this.read(this.zp())); break;
      case 0xd5: this.compare(this.a, this.read(this.zpIndexed(this.x))); break;
      case 0xcd: this.compare(this.a, this.read(this.abs())); break;
      case 0xdd: this.compare(this.a, this.read(this.absXRead())); break;
      case 0xd9: this.compare(this.a, this.read(this.absYRead())); break;
      case 0xc1: this.compare(this.a, this.read(this.indX())); break;
      case 0xd1: this.compare(this.a, this.read(this.indYRead())); break;
      case 0xe0: this.compare(this.x, this.fetch()); break;
      case 0xe4: this.compare(this.x, this.read(this.zp())); break;
      case 0xec: this.compare(this.x, this.read(this.abs())); break;
      case 0xc0: this.compare(this.y, this.fetch()); break;
      case 0xc4: this.compare(this.y, this.read(this.zp())); break;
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
      case 0x58: this.implied(); this.p &= ~I; break;
      case 0x78: this.implied(); this.p |= I; break;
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
        this.read(0x100 | this.sp);
        this.push(this.pc >> 8);
        this.push(this.pc & 0xff);
        this.pc = lo | (this.read(this.pc) << 8);
        break;
      }
      case 0x60: {
        this.implied();
        this.read(0x100 | this.sp);
        const lo = this.pull();
        this.pc = lo | (this.pull() << 8);
        this.fetch();
        break;
      }
      case 0x40: {
        this.implied();
        this.read(0x100 | this.sp);
        this.p = (this.pull() & ~B) | U;
        const lo = this.pull();
        this.pc = lo | (this.pull() << 8);
        break;
      }
      case 0x00:
        this.fetch();
        this.enterHandler(B | U);
        // The handler's first instruction always runs before another interrupt.
        this.prevNmiPending = false;
        break;

      // NOP, documented and not. The ones with an operand still read it.
      case 0xea: case 0x1a: case 0x3a: case 0x5a: case 0x7a: case 0xda: case 0xfa:
        this.implied();
        break;
      case 0x80: case 0x82: case 0x89: case 0xc2: case 0xe2:
        this.fetch();
        break;
      case 0x04: case 0x44: case 0x64:
        this.read(this.zp());
        break;
      case 0x14: case 0x34: case 0x54: case 0x74: case 0xd4: case 0xf4:
        this.read(this.zpIndexed(this.x));
        break;
      case 0x0c:
        this.read(this.abs());
        break;
      case 0x1c: case 0x3c: case 0x5c: case 0x7c: case 0xdc: case 0xfc:
        this.read(this.absXRead());
        break;

      // Undocumented: load and store
      case 0xa7: this.lax(this.read(this.zp())); break;
      case 0xb7: this.lax(this.read(this.zpIndexed(this.y))); break;
      case 0xaf: this.lax(this.read(this.abs())); break;
      case 0xbf: this.lax(this.read(this.absYRead())); break;
      case 0xa3: this.lax(this.read(this.indX())); break;
      case 0xb3: this.lax(this.read(this.indYRead())); break;
      case 0x87: this.write(this.zp(), this.a & this.x); break;
      case 0x97: this.write(this.zpIndexed(this.y), this.a & this.x); break;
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
        this.jammed = true;
        break;
    }
  }
}
