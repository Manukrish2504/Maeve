import { describe, expect, test } from 'bun:test';
import { EventBus } from './bus.ts';

describe('EventBus (PROTOCOL §5.2–§5.3)', () => {
  test('seq is strictly increasing and shared; control frames carry seq 0', () => {
    const bus = new EventBus();
    const seen: number[] = [];
    bus.subscribe((f) => seen.push(f.seq));
    const a = bus.emit('thread.deleted', { id: 'x' });
    const b = bus.emit('rule.deleted', { id: 'y' });
    expect([a.seq, b.seq]).toEqual([1, 2]);
    expect(seen).toEqual([1, 2]);
    expect(bus.head).toBe(2);
    expect(bus.control('pong', { t: 'x', server_time: new Date().toISOString() }).seq).toBe(0);
    expect(() => bus.emit('ack' as never, {} as never)).toThrow();
  });

  test('replay: partial / none / reset', () => {
    const bus = new EventBus();
    for (let i = 0; i < 5; i++) bus.emit('thread.deleted', { id: String(i) });
    expect(bus.replay(2)).toMatchObject({ replay: 'partial', replay_from: 2 });
    expect(bus.replay(2).events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(bus.replay(5).replay).toBe('none');
    expect(bus.replay(0).replay).toBe('partial'); // everything is still buffered
    expect(bus.replay(undefined).replay).toBe('reset');
    expect(bus.replay(3, 'some-other-epoch').replay).toBe('reset');
    expect(bus.replay(3, bus.epoch).replay).toBe('partial');
  });

  test('waitFor resolves on a matching frame and times out otherwise', async () => {
    const bus = new EventBus();
    const p = bus.waitFor('goal.deleted', (d) => d.id === 'g2', 1000);
    bus.emit('goal.deleted', { id: 'g1' });
    bus.emit('goal.deleted', { id: 'g2' });
    expect((await p).data.id).toBe('g2');
    await expect(bus.waitFor('artifact.deleted', undefined, 20)).rejects.toThrow(/timed out/);
  });
});
