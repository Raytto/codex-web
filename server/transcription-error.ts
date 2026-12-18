export class TranscriptionError extends Error {
  constructor(message: string, readonly status = 502, readonly canSwitch = true) { super(message); }
}
