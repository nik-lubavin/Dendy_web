import type { MatchReport } from '../netcode/match.ts';
import { CODE, createCode, type Role } from '../netcode/signaling.ts';
import { Emulator } from './emulator.ts';
import { Keyboard } from './keyboard.ts';
import { recallGame, rememberGame } from './last-game.ts';
import { cleanName } from './player-name.ts';
import { Room, type RoomStatus } from './room.ts';
import { describeOther, describeRoom } from './room-text.ts';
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
const inviteButton = find<HTMLButtonElement>('invite');
const copyButton = find<HTMLButtonElement>('copy');
const leaveButton = find<HTMLButtonElement>('leave');
const nameInput = find<HTMLInputElement>('player-name');
const roomPanel = find('room');
const roomCode = find('room-code');
const players = find('players');
const roomStatus = find('room-status');
const message = find('message');
const title = find('title');

const emulator = new Emulator(find<HTMLCanvasElement>('screen'), { onReport, onPause });
const sound = new Sound(emulator);
let hasGame = false;
/** What the emulator says. With a friend, the pause is the same for both. */
let isPaused = false;
/** The pause is there only because nobody could see the game. */
let isPausedUnseen = false;
let isLeaving = false;
let isMuted = false;
new Keyboard(window, () => hasGame && !isPaused, (pad) => emulator.setPad(pad));

/** Returns whether it is a game we can run. */
async function open(file: File): Promise<boolean> {
  message.textContent = '';
  startSound();
  try {
    const name = file.name.replace(/\.(nes|zip)$/i, '');
    await emulator.load(new Uint8Array(await file.arrayBuffer()), name);
    title.textContent = name;
    hasGame = true;
    document.body.classList.add('playing');
    onVisibility();
    return true;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    message.textContent = `Не получилось открыть «${file.name}»: ${reason}`;
    return false;
  }
}

/** Opens a file from the player and keeps it for the next visit. */
async function choose(file: File): Promise<void> {
  if (!(await open(file))) return;
  if (!other.isPresent) emulator.setPaused(false);
  // If it does not work, the player will have to choose again next time, as they just did.
  await rememberGame(file).catch((error: unknown) => console.error(error));
}

async function openLastGame(): Promise<void> {
  const file = await recallGame();
  // The player may have been faster.
  if (file && !hasGame) await open(file);
}

/** Without sound the game is still playable. */
function startSound(): void {
  sound.start().catch((error: unknown) => {
    console.error(error);
    message.textContent = `Звук не работает: ${error instanceof Error ? error.message : error}`;
  });
}

function onPause(next: boolean): void {
  isPaused = next;
  if (!isPaused) isPausedUnseen = false;
  pauseButton.textContent = isPaused ? 'Продолжить' : 'Пауза';
  document.body.classList.toggle('paused', isPaused);
}

/** Pauses the game while the page is hidden. The friend can still end the pause, and then it goes on unseen. */
function onVisibility(): void {
  // Before a page is gone, it is hidden. That is not a pause.
  if (isLeaving) return;
  emulator.setHidden(document.hidden);
  // Until the match, a guest has nothing to pause.
  const isRunning = hasGame && !isPaused && (!room || isHost || report.status === 'playing');
  if (document.hidden && isRunning) {
    isPausedUnseen = true;
    emulator.setPaused(true);
  } else if (!document.hidden && isPausedUnseen) {
    isPausedUnseen = false;
    // With a friend it goes on when one of the two says so, or somebody would be caught unprepared.
    if (!other.isPresent) emulator.setPaused(false);
  }
}

fileInput.addEventListener('change', () => {
  const file = fileInput.files?.[0];
  // Lets the same file be chosen again.
  fileInput.value = '';
  fileInput.blur();
  if (file) void choose(file);
});

pauseButton.addEventListener('click', () => {
  emulator.setPaused(!isPaused);
});

function updateVolume(): void {
  sound.setVolume(isMuted ? 0 : volumeInput.valueAsNumber);
  muteButton.classList.toggle('muted', isMuted);
  // The button shows only an icon.
  muteButton.title = muteButton.ariaLabel = isMuted ? 'Включить звук' : 'Выключить звук';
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

document.addEventListener('visibilitychange', onVisibility);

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
  if (file) void choose(file);
});

// --- The name of the player ---

/** Stays in the browser, like the last game. */
const PLAYER_NAME = 'player-name';

nameInput.value = cleanName(localStorage.getItem(PLAYER_NAME));

nameInput.addEventListener('focus', () => nameInput.select());

nameInput.addEventListener('keydown', (event) => {
  // Otherwise the game would take the letters for its buttons.
  event.stopPropagation();
  if (event.key === 'Enter') nameInput.blur();
});

nameInput.addEventListener('change', () => {
  nameInput.value = cleanName(nameInput.value);
  localStorage.setItem(PLAYER_NAME, nameInput.value);
  room?.setName(nameInput.value);
  showRoom();
});

// --- Playing with a friend ---

/** Remembers, until the tab is closed, which room we have opened: after a reload we are its host again. */
const OWN_ROOM = 'own-room';
const LINK = /^#room=(.*)$/;
const NOBODY: MatchReport = { status: 'alone', otherGame: null };

let room: Room | null = null;
let isHost = false;
let status: RoomStatus = 'entering';
let report = NOBODY;
let other: { isPresent: boolean; name: string | null } = { isPresent: false, name: null };

function enterRoom(code: string, wish: Role): void {
  room = new Room(code, wish, nameInput.value, {
    onStatus: (next) => {
      status = next;
      showRoom();
    },
    onOther: (isPresent, name) => {
      other = { isPresent, name };
      showRoom();
    },
    onRole: (role) => {
      isHost = role === 'host';
      report = NOBODY;
      emulator.join(isHost);
      showRoom();
    },
    onChannels: (fast, reliable) => emulator.connect(fast, reliable),
  });
  status = 'entering';
  isHost = wish === 'host';
  report = NOBODY;
  other = { isPresent: false, name: null };
  roomCode.textContent = code;
  showRoom();
}

function onReport(next: MatchReport): void {
  const hasStarted = next.status === 'playing' && report.status !== 'playing' && report.status !== 'paused';
  report = next;
  showRoom();
  // The link may have been opened in a tab that nobody has looked at yet.
  if (hasStarted && document.hidden) onVisibility();
}

function showRoom(): void {
  roomPanel.hidden = !room;
  inviteButton.hidden = !!room;
  if (!room) return;
  // They may lose the room for a moment and play on.
  const isPresent = other.isPresent || report.status === 'playing';
  roomStatus.textContent = describeRoom(status, isPresent, report, isHost);
  // Until we are in, we know neither our place nor who else is there.
  players.hidden = status === 'entering' || status === 'offline' || status === 'full';
  const me = { presence: 'connected', text: `${nameInput.value} (вы)` };
  const friend = describeOther(status, isPresent, other.name);
  for (const [i, { presence, text }] of (isHost ? [me, friend] : [friend, me]).entries()) {
    players.children[i].className = presence;
    players.children[i].textContent = text;
  }
}

function enterFromLink(): void {
  const code = LINK.exec(location.hash)?.[1];
  if (code === undefined) return;
  if (CODE.test(code)) enterRoom(code, sessionStorage.getItem(OWN_ROOM) === code ? 'host' : 'guest');
  else message.textContent = 'Ссылка на комнату неправильная. Попросите друга прислать её ещё раз';
}

inviteButton.addEventListener('click', () => {
  message.textContent = '';
  const code = createCode();
  sessionStorage.setItem(OWN_ROOM, code);
  // The address of the page is the link to the room.
  history.replaceState(null, '', `#room=${code}`);
  enterRoom(code, 'host');
});

copyButton.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(location.href);
    copyButton.classList.add('copied');
    setTimeout(() => copyButton.classList.remove('copied'), 2000);
  } catch {
    message.textContent = 'Не получилось скопировать ссылку. Скопируйте адрес страницы, это она и есть';
  }
});

leaveButton.addEventListener('click', () => {
  room?.leave();
  room = null;
  emulator.leave();
  history.replaceState(null, '', location.pathname);
  showRoom();
});

// The friend should know at once, not when the connection times out.
addEventListener('pagehide', () => {
  isLeaving = true;
  room?.leave();
});
// The browser has kept the page and shows it again.
addEventListener('pageshow', ({ persisted }) => {
  if (!persisted) return;
  isLeaving = false;
  if (room) location.reload();
});

// Another link was opened in this tab.
addEventListener('hashchange', () => location.reload());

enterFromLink();
openLastGame().catch((error: unknown) => console.error(error));
