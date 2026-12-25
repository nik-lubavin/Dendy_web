/** From the page to the thread of the emulator. */
export type EmulatorCommand =
  /** Always the first one. */
  | { type: 'start'; canvas: OffscreenCanvas }
  /** `reply` gets what is wrong with the file, or null. */
  | { type: 'load'; file: Uint8Array<ArrayBuffer>; reply: MessagePort }
  | { type: 'run'; isRunning: boolean }
  | { type: 'pad'; pad: number }
  | { type: 'sound'; port: MessagePort }
  | { type: 'audible'; isAudible: boolean };

/**
 * The console, on a thread of its own.
 *
 * To save energy, Chrome lets pages draw only 30 times per second. That does not apply to a worker that
 * draws by itself. The console has to be there too: sending every picture over would delay it by a frame.
 */
export class Emulator {
  private readonly worker: Worker;
  private readonly brokenDown: Promise<never>;

  /** Takes over the canvas: from now on the page cannot draw on it. */
  constructor(canvas: HTMLCanvasElement) {
    this.worker = new Worker(new URL('./emulator-worker.ts', import.meta.url), { type: 'module' });
    this.brokenDown = new Promise((_, reject) => {
      this.worker.addEventListener('error', (event) => {
        // Mistakes in the code come as an ErrorEvent, and Chrome logs them.
        if (!(event instanceof ErrorEvent)) reject(new Error('страница загрузилась не полностью, обновите её'));
      });
    });
    // It matters only to those who wait for an answer.
    this.brokenDown.catch(() => {});
    const offscreen = canvas.transferControlToOffscreen();
    this.send({ type: 'start', canvas: offscreen }, [offscreen]);
  }

  /** Puts in a new game, stopped at the beginning. Fails if the file is not a game we can run. */
  async load(file: Uint8Array<ArrayBuffer>): Promise<void> {
    const { port1, port2 } = new MessageChannel();
    const reply = new Promise<string | null>((resolve) => {
      port1.onmessage = ({ data }: MessageEvent<string | null>) => resolve(data);
    });
    this.send({ type: 'load', file, reply: port2 }, [file.buffer, port2]);
    const error = await Promise.race([reply, this.brokenDown]);
    port1.close();
    if (error !== null) throw new Error(error);
  }

  run(isRunning: boolean): void {
    this.send({ type: 'run', isRunning });
  }

  setPad(pad: number): void {
    this.send({ type: 'pad', pad });
  }

  /** `port` leads to the sound worklet. */
  connectSound(port: MessagePort): void {
    this.send({ type: 'sound', port }, [port]);
  }

  setAudible(isAudible: boolean): void {
    this.send({ type: 'audible', isAudible });
  }

  private send(command: EmulatorCommand, transfer: Transferable[] = []): void {
    this.worker.postMessage(command, transfer);
  }
}
