import type { Transport } from '../netcode/transport.ts';

/** When this many bytes are waiting to be sent, the network does not keep up, and more would only be later still. */
const MAX_WAITING = 4096;

/** A pair of WebRTC channels as the netcode wants them. */
export class ChannelTransport implements Transport {
  onMessage: (message: Uint8Array) => void = () => {};
  private readonly fast: RTCDataChannel;
  private readonly reliable: RTCDataChannel;

  /** `onOpen` is called when both channels can send, `onClose` when one of them no longer can. */
  constructor(fast: RTCDataChannel, reliable: RTCDataChannel, onOpen: () => void, onClose: () => void) {
    this.fast = fast;
    this.reliable = reliable;
    for (const channel of [fast, reliable]) {
      channel.binaryType = 'arraybuffer';
      channel.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => this.onMessage(new Uint8Array(data));
      channel.onopen = () => {
        if (fast.readyState === 'open' && reliable.readyState === 'open') onOpen();
      };
      channel.onclose = onClose;
    }
  }

  send(message: Uint8Array): void {
    if (this.fast.bufferedAmount < MAX_WAITING) send(this.fast, message);
  }

  sendReliable(message: Uint8Array): void {
    send(this.reliable, message);
  }
}

/** A channel that has just closed throws, but there is nobody to hear us anyway. */
function send(channel: RTCDataChannel, message: Uint8Array): void {
  if (channel.readyState === 'open') channel.send(message as Uint8Array<ArrayBuffer>);
}
