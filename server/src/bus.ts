// bus.ts — the event bus of PROTOCOL §5.2–§5.5: one global event log per server process (`seq` strictly increasing,
// shared by every connection), a new `epoch` per boot, a 10,000-event / 24 h replay ring for `?since=` reconnects (§5.3),
// control frames with `seq: 0` (§5.2). Thread scoping is the `thread_id` inside `data`: every connection receives every
// frame (§5.2 "nothing is per-connection except control frames"); the §5.5 per-thread order holds because `emit()` is
// synchronous and the emitting module emits in the documented order.
import { nowIso } from './config.ts';
import { CONTROL_EVENT_TYPES } from './contracts.ts';
import type { Envelope, ReplayMode, ServerEventData, ServerEventType } from './contracts.ts';

export const RING_MAX_EVENTS = 10_000;
export const RING_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export type ControlEventType = (typeof CONTROL_EVENT_TYPES)[number];
export type Listener = (frame: Envelope) => void;

export class EventBus {
  /** `hello.epoch`: `seq` is only meaningful within one epoch (§11). */
  readonly epoch = nowIso();
  private seq = 0;
  private ring: Envelope[] = [];
  private listeners = new Set<Listener>();

  /** Current head (`hello.seq`, `replay.done.seq`). */
  get head(): number {
    return this.seq;
  }

  /** Oldest replayable seq, or null when the ring is empty. */
  get bufferStart(): number | null {
    return this.ring[0]?.seq ?? null;
  }

  /** Appends a live event to the log and fans it out to every listener (every connection). */
  emit<T extends ServerEventType>(type: T, data: ServerEventData<T>): Envelope<T> {
    if ((CONTROL_EVENT_TYPES as readonly string[]).includes(type)) throw new Error(`${type} is a control frame; use control()`);
    const frame = { seq: ++this.seq, ts: nowIso(), type, data } as Envelope<T>;
    this.ring.push(frame as Envelope);
    this.trim();
    for (const l of this.listeners) {
      try {
        l(frame as Envelope);
      } catch (e) {
        console.error('[bus] listener threw', e);
      }
    }
    return frame;
  }

  /** A control frame (`hello`, `replay.done`, `ack`, `pong`): `seq: 0`, never stored, sent by the one connection it answers. */
  control<T extends ControlEventType>(type: T, data: ServerEventData<T>): Envelope<T> {
    return { seq: 0, ts: nowIso(), type, data } as Envelope<T>;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /**
   * §5.3: what a connection gets for `?since=`. `partial` → the events with `seq > since` (in order); `none` → nothing to
   * replay; `reset` → no `since`, foreign epoch, or `since` older than the buffer (the client refetches over HTTP).
   */
  replay(since?: number | null, epoch?: string | null): { replay: ReplayMode; events: Envelope[]; replay_from?: number } {
    if (since == null || !Number.isFinite(since) || since < 0) return { replay: 'reset', events: [] };
    if (epoch != null && epoch !== this.epoch) return { replay: 'reset', events: [] };
    if (since >= this.seq) return { replay: 'none', events: [] };
    const start = this.bufferStart;
    // everything after `since` must still be buffered: the first buffered seq may be at most since + 1
    if (start === null || start > since + 1) return { replay: 'reset', events: [] };
    return { replay: 'partial', replay_from: since, events: this.ring.filter((e) => e.seq > since) };
  }

  /** Resolves with the first frame of `type` whose data satisfies `predicate` (default: any) within `timeoutMs`. */
  waitFor<T extends ServerEventType>(type: T, predicate?: (data: ServerEventData<T>) => boolean, timeoutMs = 5_000): Promise<Envelope<T>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`timed out after ${timeoutMs} ms waiting for ${type}`));
      }, timeoutMs);
      const off = this.subscribe((frame) => {
        if (frame.type !== type) return;
        if (predicate && !predicate(frame.data as ServerEventData<T>)) return;
        clearTimeout(timer);
        off();
        resolve(frame as Envelope<T>);
      });
    });
  }

  private trim(): void {
    while (this.ring.length > RING_MAX_EVENTS) this.ring.shift();
    const cutoff = Date.now() - RING_MAX_AGE_MS;
    while (this.ring.length && Date.parse(this.ring[0]!.ts) < cutoff) this.ring.shift();
  }
}
