/** Sent every frame. Repeats all pads the other side has not confirmed, so a lost message costs nothing. */
export interface InputMessage {
  type: 'input';
  /** The next frame the sender is going to run. */
  frame: number;
  /** How many frames the sender was ahead of the receiver, as far as it knew. */
  lead: number;
  /** The first frame for which the sender does not have the receiver's pad yet. */
  needed: number;
  /** The last frame both can be compared at, and the hash of the sender's console before it. */
  checkFrame: number;
  checkHash: number;
  /** The sender's pads from `firstFrame` on. */
  firstFrame: number;
  pads: Uint8Array;
}

/** The host's console before `frame`, for a guest that went a different way. */
export interface StateMessage {
  type: 'state';
  frame: number;
  state: Uint8Array;
}

export type Message = InputMessage | StateMessage;

const INPUT = 1;
const STATE = 2;
const INPUT_HEADER = 25;
const STATE_HEADER = 5;
/** Enough for the longest wait there can be. */
const MAX_PADS = 64;
/** Frame numbers beyond this, about ten weeks of play, can only be garbage. */
const MAX_FRAME = 0x1fffffff;

export function encodeInput(message: Omit<InputMessage, 'type'>): Uint8Array {
  const bytes = new Uint8Array(INPUT_HEADER + message.pads.length);
  const view = new DataView(bytes.buffer);
  bytes[0] = INPUT;
  view.setUint32(1, message.frame);
  view.setInt32(5, message.lead);
  view.setUint32(9, message.needed);
  view.setUint32(13, message.checkFrame);
  view.setUint32(17, message.checkHash);
  view.setUint32(21, message.firstFrame);
  bytes.set(message.pads, INPUT_HEADER);
  return bytes;
}

export function encodeState({ frame, state }: Omit<StateMessage, 'type'>): Uint8Array {
  const bytes = new Uint8Array(STATE_HEADER + state.length);
  bytes[0] = STATE;
  new DataView(bytes.buffer).setUint32(1, frame);
  bytes.set(state, STATE_HEADER);
  return bytes;
}

/** Returns null for anything that is not a valid message. */
export function decode(bytes: Uint8Array): Message | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] === INPUT && bytes.length >= INPUT_HEADER && bytes.length <= INPUT_HEADER + MAX_PADS) {
    const message: InputMessage = {
      type: 'input',
      frame: view.getUint32(1),
      lead: view.getInt32(5),
      needed: view.getUint32(9),
      checkFrame: view.getUint32(13),
      checkHash: view.getUint32(17),
      firstFrame: view.getUint32(21),
      pads: bytes.slice(INPUT_HEADER),
    };
    const { frame, needed, checkFrame, firstFrame } = message;
    return Math.max(frame, needed, checkFrame, firstFrame) <= MAX_FRAME ? message : null;
  }
  if (bytes[0] === STATE && bytes.length > STATE_HEADER) {
    const frame = view.getUint32(1);
    return frame <= MAX_FRAME ? { type: 'state', frame, state: bytes.slice(STATE_HEADER) } : null;
  }
  return null;
}
