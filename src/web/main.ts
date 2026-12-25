import { Nes } from '../core/nes.ts';
import { RomFormatError } from '../core/rom.ts';
import { GameLoop } from './game-loop.ts';
import { Keyboard } from './keyboard.ts';
import { extractRom } from './rom-file.ts';
import { Screen } from './screen.ts';

function find<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`There is no #${id} on the page`);
  return element as T;
}

const fileInput = find<HTMLInputElement>('file');
const pauseButton = find<HTMLButtonElement>('pause');
const message = find('message');
const title = find('title');

const screen = new Screen(find<HTMLCanvasElement>('screen'));
let loop: GameLoop | null = null;
let pausedByUser = false;
const keyboard = new Keyboard(window, () => loop?.isRunning ?? false);

async function open(file: File): Promise<void> {
  message.textContent = '';
  try {
    const nes = new Nes(await extractRom(new Uint8Array(await file.arrayBuffer())));
    title.textContent = file.name.replace(/\.(nes|zip)$/i, '');
    play(nes);
  } catch (error) {
    if (!(error instanceof RomFormatError)) console.error(error);
    const reason = error instanceof Error ? error.message : String(error);
    message.textContent = `Не получилось открыть «${file.name}»: ${reason}`;
  }
}

function play(nes: Nes): void {
  loop?.stop();
  loop = new GameLoop(nes.framesPerSecond, (isLast) => {
    nes.runFrame(keyboard.pad, 0, { video: isLast });
    if (isLast) screen.draw(nes.frame);
  });
  pausedByUser = false;
  document.body.classList.add('playing');
  updateLoop();
}

function updateLoop(): void {
  if (!loop) return;
  // Browsers throttle hidden tabs, so stop cleanly instead.
  if (pausedByUser || document.hidden) loop.stop();
  else loop.start();
  pauseButton.textContent = pausedByUser ? 'Продолжить' : 'Пауза';
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  // Lets the same file be chosen again.
  fileInput.value = '';
  fileInput.blur();
  if (file) void open(file);
});

pauseButton.addEventListener('click', () => {
  pausedByUser = !pausedByUser;
  updateLoop();
});

document.addEventListener('visibilitychange', updateLoop);

document.addEventListener('dragover', (event) => {
  event.preventDefault();
  document.body.classList.add('dragging');
});
document.addEventListener('dragleave', (event) => {
  if (!event.relatedTarget) document.body.classList.remove('dragging');
});
document.addEventListener('drop', (event) => {
  event.preventDefault();
  document.body.classList.remove('dragging');
  const file = event.dataTransfer?.files[0];
  if (file) void open(file);
});
