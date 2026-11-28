import { EventEmitter } from 'node:events';

/** Single process-wide event bus, fanned out to every SSE client. */
export const bus = new EventEmitter();
bus.setMaxListeners(0);

export function emit(type, payload = {}) {
  bus.emit('event', { type, at: Date.now(), ...payload });
}

/** Append a line to one instance's live console stream. */
export function logLine(id, line, stream = 'stdout') {
  emit('log', { id, line, stream });
}
