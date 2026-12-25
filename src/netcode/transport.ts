/** The connection to the other player. */
export interface Transport {
  /** Fast, but messages may get lost, repeated or overtake each other. */
  send(message: Uint8Array): void;
  /** Slower, but everything arrives, in order. */
  sendReliable(message: Uint8Array): void;
  /** Called for messages of both kinds. */
  onMessage: (message: Uint8Array) => void;
}
