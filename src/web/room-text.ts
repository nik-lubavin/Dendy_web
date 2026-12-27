import type { MatchReport } from '../netcode/match.ts';
import type { RoomStatus } from './room.ts';

/** `present` means in the room, but not connected to us. */
export type Presence = 'away' | 'present' | 'connected';

/** One line about the other player. The name is null if they have never been here. */
export function describeOther(status: RoomStatus, isPresent: boolean, name: string | null): { presence: Presence; text: string } {
  if (!isPresent) return { presence: 'away', text: name === null ? 'Ждём второго игрока…' : `${name}: нет в комнате` };
  const who = name ?? 'Игрок';
  if (status === 'connected') return { presence: 'connected', text: `${who}: на связи` };
  return { presence: 'present', text: status === 'connecting' ? `${who}: соединяемся…` : `${who}: нет связи` };
}

/** What to tell the player about the room and the match in it. Empty if the list of players says it all. */
export function describeRoom(
  status: RoomStatus,
  isPresent: boolean,
  { status: match, otherGame }: MatchReport,
  isHost: boolean,
): string {
  // The room knows at once that somebody has closed the page. The connection takes seconds to notice.
  switch (status === 'connected' && !isPresent ? 'alone' : status) {
    case 'entering':
      return 'Заходим в комнату…';
    case 'offline':
      return 'Сервер комнат не отвечает, пробуем ещё раз…';
    case 'full':
      return 'В комнате уже двое. Ждём, пока освободится место…';
    case 'alone':
      // The match does not notice that somebody has closed the page.
      if (match !== 'alone') return 'Друг вышел. Ждём, пока вернётся…';
      return '';
    case 'connecting':
      return 'Друг зашёл, соединяемся…';
    case 'unreachable':
      return 'Не получилось соединиться: сеть одного из вас не пускает прямые соединения. Попробуйте другую, например раздачу с телефона';
    case 'unstable':
      return 'Связь с другом прервалась, ждём…';
  }
  switch (match) {
    case 'alone':
    case 'starting':
      return 'Друг зашёл, соединяемся…';
    case 'lost':
      return 'Связь с другом потеряна. Ждём, пока вернётся…';
    case 'different-version':
      return 'У вас с другом разные версии страницы. Обновите её у обоих';
    case 'choose-game':
      return otherGame === null ? 'Друг на связи. Выберите одну и ту же игру' : `Друг выбрал «${otherGame}». Выберите такой же файл`;
    case 'other-chooses':
      return 'Друг на связи. Ждём, пока он выберет такой же файл…';
    case 'different-game':
      return `Файлы игры отличаются. У друга «${otherGame}», нужен точно такой же`;
    case 'paused':
      return 'Пауза. Продолжить может любой из вас';
    case 'playing':
      return isHost ? 'Играете вдвоём, вы первый игрок' : 'Играете вдвоём, вы второй игрок';
  }
}
