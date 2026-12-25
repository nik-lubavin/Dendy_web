import { Emulator } from './emulator.ts';
import { Keyboard } from './keyboard.ts';
import { Sound } from './sound.ts';

function find<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`There is no #${id} on the page`);
  return element as T;
}

const fileInput = find<HTMLInputElement>('file');
const pauseButton = find<HTMLButtonElement>('pause');
const muteButton = find<HTMLButtonElement>('mute');
const volumeInput = find<HTMLInputElement>('volume');
const message = find('message');
const title = find('title');

const emulator = new Emulator(find<HTMLCanvasElement>('screen'));
const sound = new Sound(emulator);
let hasGame = false;
let pausedByUser = false;
let isMuted = false;
new Keyboard(window, isRunning, (pad) => emulator.setPad(pad));

async function open(file: File): Promise<void> {
  message.textContent = '';
  startSound();
  try {
    await emulator.load(new Uint8Array(await file.arrayBuffer()));
    title.textContent = file.name.replace(/\.(nes|zip)$/i, '');
    play();
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    message.textContent = `Не получилось открыть «${file.name}»: ${reason}`;
  }
}

/** Choosing a game is what lets the page make sounds. Without sound the game is still playable. */
function startSound(): void {
  sound.start().catch((error: unknown) => {
    console.error(error);
    message.textContent = `Звук не работает: ${error instanceof Error ? error.message : error}`;
  });
}

function play(): void {
  hasGame = true;
  pausedByUser = false;
  document.body.classList.add('playing');
  update();
}

function isRunning(): boolean {
  // Browsers throttle hidden tabs, so stop cleanly instead.
  return hasGame && !pausedByUser && !document.hidden;
}

function update(): void {
  emulator.run(isRunning());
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
  update();
});

function updateVolume(): void {
  sound.setVolume(isMuted ? 0 : volumeInput.valueAsNumber);
  muteButton.textContent = isMuted ? 'Включить звук' : 'Выключить звук';
}

muteButton.addEventListener('click', () => {
  isMuted = !isMuted;
  updateVolume();
});

volumeInput.addEventListener('input', () => {
  isMuted = false;
  updateVolume();
});

updateVolume();

document.addEventListener('visibilitychange', update);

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
