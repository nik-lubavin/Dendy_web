import { Nes } from '../core/nes.ts';
import { RomFormatError } from '../core/rom.ts';
import { Match } from '../netcode/match.ts';
import { ChannelTransport } from './channel-transport.ts';
import type { EmulatorCommand, EmulatorEvent } from './emulator.ts';
import { GameLoop } from './game-loop.ts';
import { extractRom } from './rom-file.ts';
import { FRAMES_TO_MIX, Screen } from './screen.ts';
import { SoundFeed } from './sound-feed.ts';

/** The thread of the emulator. See `Emulator` for the page's end. */

/** Put in by Vite. */
declare const __SHARED_CODE_VERSION__: number;

interface Cartridge {
  nes: Nes;
  rom: Uint8Array<ArrayBuffer>;
  name: string;
}

const sound = new SoundFeed();
let screen: Screen;
let cartridge: Cartridge | null = null;
let loop: GameLoop | null = null;
let isPaused = false;
let isHidden = false;
let pad = 0;
/** Only while we are in a room. */
let match: Match | null = null;

globalThis.onmessage = ({ data: command }: MessageEvent<EmulatorCommand>) => {
  switch (command.type) {
    case 'start':
      screen = new Screen(command.canvas);
      break;
    case 'load':
      void load(command.file, command.name).then((error) => command.reply.postMessage(error));
      break;
    case 'pause':
      // In a match, the match decides, and tells us.
      if (match) match.setPaused(command.isPaused);
      else onPause(command.isPaused);
      break;
    case 'hidden':
      isHidden = command.isHidden;
      if (loop) loop.isHidden = isHidden;
      break;
    case 'pad':
      pad = command.pad;
      break;
    case 'sound':
      sound.connect(command.port);
      break;
    case 'audible':
      sound.isAudible = command.isAudible;
      break;
    case 'join':
      join(command.isHost);
      break;
    case 'connect':
      connect(command.fast, command.reliable);
      break;
    case 'leave':
      match = null;
      break;
  }
};

/** Replaces the game. Returns what is wrong with the file, or null. */
async function load(file: Uint8Array<ArrayBuffer>, name: string): Promise<string | null> {
  try {
    const rom = await extractRom(file);
    const nes = new Nes(rom);
    loop?.stop();
    cartridge = { nes, rom, name };
    loop = new GameLoop(nes.framesPerSecond, (framesLeft) => runFrame(nes, framesLeft));
    loop.isHidden = isHidden;
    if (!isPaused) loop.start();
    await showCartridge();
    return null;
  } catch (error) {
    if (!(error instanceof RomFormatError)) console.error(error);
    return error instanceof Error ? error.message : String(error);
  }
}

function onPause(next: boolean): void {
  isPaused = next;
  if (isPaused) loop?.stop();
  else loop?.start();
  tell({ type: 'pause', isPaused });
}

function tell(event: EmulatorEvent): void {
  globalThis.postMessage(event);
}

function runFrame(nes: Nes, framesLeft: number): void {
  const video = framesLeft < FRAMES_TO_MIX;
  const speed = match?.speed ?? 1;
  loop!.speed = speed;
  nes.sampleRate = sound.sampleRate / speed;
  if (advance(nes, video)) {
    sound.play(nes.samples);
    if (video) screen.add(nes.frame);
  }
  if (framesLeft === 0) screen.show();
}

/** Returns false if there is no new frame, because the other player is not that far yet. */
function advance(nes: Nes, video: boolean): boolean {
  if (match) return match.advance(pad, { video });
  nes.runFrame(pad, 0, { video, audio: true });
  return true;
}

// --- Playing with somebody ---

function join(isHost: boolean): void {
  match = new Match({
    isHost,
    version: __SHARED_CODE_VERSION__,
    isPaused,
    onPause,
    onReport: (report) => tell({ type: 'report', report }),
    onDesync: (frame) => console.warn(`The two consoles differ at frame ${frame}`),
  });
  showCartridge().catch((error: unknown) => console.error(error));
}

/** Tells the match which game we have. */
async function showCartridge(): Promise<void> {
  const [shown, to] = [cartridge, match];
  if (!shown || !to) return;
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', shown.rom));
  // Both may have been replaced in the meantime.
  if (shown === cartridge && to === match) to.setGame(shown.nes, { hash, name: shown.name });
}

function connect(fast: RTCDataChannel, reliable: RTCDataChannel): void {
  const player = match;
  const transport = new ChannelTransport(
    fast,
    reliable,
    () => player?.connect(transport),
    () => player?.disconnect(transport),
  );
}
