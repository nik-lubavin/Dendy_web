import { Nes } from '../core/nes.ts';
import { RomFormatError } from '../core/rom.ts';
import type { EmulatorCommand } from './emulator.ts';
import { GameLoop } from './game-loop.ts';
import { extractRom } from './rom-file.ts';
import { FRAMES_TO_MIX, Screen } from './screen.ts';
import { SoundFeed } from './sound-feed.ts';

/** The thread of the emulator. See `Emulator` for the page's end. */

const sound = new SoundFeed();
let screen: Screen;
let loop: GameLoop | null = null;
let pad = 0;

globalThis.onmessage = ({ data: command }: MessageEvent<EmulatorCommand>) => {
  switch (command.type) {
    case 'start':
      screen = new Screen(command.canvas);
      break;
    case 'load':
      void load(command.file).then((error) => command.reply.postMessage(error));
      break;
    case 'run':
      if (command.isRunning) loop?.start();
      else loop?.stop();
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
  }
};

/** Replaces the game, but does not start the new one. Returns what is wrong with the file, or null. */
async function load(file: Uint8Array<ArrayBuffer>): Promise<string | null> {
  try {
    const nes = new Nes(await extractRom(file));
    loop?.stop();
    loop = new GameLoop(nes.framesPerSecond, (framesLeft) => runFrame(nes, framesLeft));
    return null;
  } catch (error) {
    if (!(error instanceof RomFormatError)) console.error(error);
    return error instanceof Error ? error.message : String(error);
  }
}

function runFrame(nes: Nes, framesLeft: number): void {
  const video = framesLeft < FRAMES_TO_MIX;
  nes.sampleRate = sound.sampleRate;
  nes.runFrame(pad, 0, { video, audio: true });
  sound.play(nes.samples);
  if (video) screen.add(nes.frame);
  if (framesLeft === 0) screen.show();
}
