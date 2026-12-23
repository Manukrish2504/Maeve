// ws.ts — PROTOCOL §5–§7: bearer-only upgrade (never `?token=`), `hello` → replay from the bus ring (`?since=`) → `replay.done` → live frames,
// `ack`/`pong` control frames with `seq: 0`, 60 s idle close 4000, revoked device 4001, protocol mismatch 4002, ≤ 8 sockets per device,
// zod-validated client events (`user_message`, `stop`, `approval_decision`, `viewing`, `ping`), `viewing` → `threads.last_viewed_at` (unread).
import type { Server, ServerWebSocket, WebSocketHandler } from 'bun';
import { PROTOCOL_VERSION, VERSION, nowIso } from './config.ts';
import type { Ctx } from './ctx.ts';
import { countPending, getThread, threadToWire, updateThread } from './db.ts';
import { ApiError, apiError } from './errors.ts';
import { ClientEventPayloads, ClientFrame } from './contracts.ts';
import type { Ack, Envelope, ServerEventType } from './protocol.ts';

/** Maeve Control (SPEC §4.23b) speaks for the Mac app only: from another device a message is a plain app message, with no screen
 *  consent, selection or recording. */
export const macOnlyFields = (deviceId: string, d: { via?: 'app' | 'desktop'; selection?: import('./protocol.ts').UserMessageBody['selection']; recording?: string }) =>
  deviceId === 'mac' ? { via: d.via, selection: d.selection, recording: d.recording } : { via: d.via === 'desktop' ? 'app' as const : d.via };

export const IDLE_CLOSE_MS = 60_000;
export const MAX_SOCKETS_PER_DEVICE = 8;

export interface WsData {
  deviceId: string; deviceName: string; platform: 'mac' | 'ios'; viewing: string | null;
  /** the `viewing.tab` last sent: non-null while the app is in the foreground (apps send `{thread_id: null, tab: null}` when backgrounded) */
  tab: string | null;
  since: number | null; protocolMismatch: boolean; unsubscribe?: () => void; idle?: ReturnType<typeof setTimeout>;
}
export interface WsModule {
  /** `GET /ws`: authenticate the bearer, upgrade, send hello + replay; returns undefined once upgraded. */
  upgrade(req: Request, server: Server<WsData>): Response | undefined;
  handler: WebSocketHandler<WsData>;
  /** which thread any connection is viewing (unread bookkeeping) */
  viewers(threadId: string): number;
  /** live connections: device, platform and whether that app is in the foreground (push + the notification test) */
  clients(): { deviceId: string; platform: 'mac' | 'ios'; foreground: boolean }[];
}

const jsonError = (e: ApiError): Response => new Response(JSON.stringify(e.toJSON()), { status: e.status, headers: { 'content-type': 'application/json; charset=utf-8' } });

export function createWs(ctx: Ctx): WsModule {
  const sockets = new Set<ServerWebSocket<WsData>>();
  const send = (ws: ServerWebSocket<WsData>, frame: Envelope): void => { try { ws.send(JSON.stringify(frame)); } catch { /* closing */ } };
  const ack = (ws: ServerWebSocket<WsData>, data: Ack): void => send(ws, ctx.bus.control('ack', data) as Envelope);
  const armIdle = (ws: ServerWebSocket<WsData>): void => {
    if (ws.data.idle) clearTimeout(ws.data.idle);
    ws.data.idle = setTimeout(() => ws.close(4000, 'idle'), IDLE_CLOSE_MS);
  };
  const touchViewed = (threadId: string): void => {
    updateThread(ctx.db, threadId, { last_viewed_at: nowIso() });
  };
  const viewers = (threadId: string): number => [...sockets].filter((s) => s.data.viewing === threadId).length;

  // a viewed thread never accrues unread (§6.4); a revoked device loses its sockets with 4001 (§5.1)
  ctx.bus.subscribe((frame) => {
    if ((frame.type === 'message.created' || frame.type === 'message.completed') && (frame.data as { role: string }).role !== 'owner') {
      const threadId = (frame.data as { thread_id: string }).thread_id;
      if (viewers(threadId) > 0) touchViewed(threadId);
    } else if (frame.type === 'device.removed') {
      const id = (frame.data as { id: string }).id;
      for (const s of sockets) if (s.data.deviceId === id) s.close(4001, 'token revoked');
    }
  });

  async function handle(ws: ServerWebSocket<WsData>, id: string, type: string, raw: unknown): Promise<void> {
    const schema = (ClientEventPayloads as Record<string, { safeParse(v: unknown): { success: true; data: unknown } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }>)[type];
    if (!schema) { ack(ws, { id, ok: false, error: { code: 'invalid_request', message: `Unknown event type ${type}` } }); return; }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      ack(ws, { id, ok: false, error: { code: 'invalid_request', message: parsed.error.issues.map((i) => `${i.path.join('.') || 'data'}: ${i.message}`).join('; '), details: { field: String(first?.path[0] ?? 'data') } } });
      return;
    }
    const data = parsed.data as Record<string, unknown>;
    try {
      switch (type) {
        case 'ping':
          send(ws, ctx.bus.control('pong', { t: String(data.t), server_time: nowIso() }) as Envelope);
          return;
        case 'user_message': {
          const d = parsed.data as import('./protocol.ts').UserMessageBody;
          const r = await ctx.sessions.send(d.thread_id, { text: d.text, attachments: d.attachments, reply_to_message_id: d.reply_to_message_id ?? null, client_id: d.client_id ?? null, intent: d.intent ?? null, ...macOnlyFields(ws.data.deviceId, d) });
          ack(ws, { id, ok: true, result: r });
          return;
        }
        case 'stop': {
          const d = parsed.data as import('./protocol.ts').StopBody;
          ack(ws, { id, ok: true, result: await ctx.sessions.stop(d.thread_id, d.cancel_queued) });
          return;
        }
        case 'approval_decision': {
          const d = parsed.data as import('./protocol.ts').ApprovalDecisionEvent;
          const { approval_id, ...body } = d;
          const approval = ctx.approvals.decide(approval_id, body, { id: ws.data.deviceId, name: ws.data.deviceName });
          ack(ws, { id, ok: true, result: { approval } });
          return;
        }
        case 'viewing': {
          const d = parsed.data as import('./protocol.ts').ViewingBody;
          ws.data.viewing = d.thread_id;
          ws.data.tab = d.tab ?? null;
          if (d.thread_id) {
            const t = getThread(ctx.db, d.thread_id);
            if (!t) throw apiError('not_found', 'No such thread');
            touchViewed(d.thread_id);
            ctx.bus.emit('thread.updated', threadToWire(ctx.db, getThread(ctx.db, d.thread_id)!, ctx.settings.get().agent_name));
          }
          ack(ws, { id, ok: true, result: {} });
          return;
        }
        default:
          ack(ws, { id, ok: false, error: { code: 'invalid_request', message: `Unknown event type ${type}` } });
      }
    } catch (e) {
      if (e instanceof ApiError) ack(ws, { id, ok: false, error: e.toJSON().error });
      else { console.error('[ws]', e); ack(ws, { id, ok: false, error: { code: 'server_error', message: 'Internal error' } }); }
    }
  }

  return {
    viewers,
    clients: () => [...sockets].map((s) => ({ deviceId: s.data.deviceId, platform: s.data.platform, foreground: s.data.viewing !== null || s.data.tab !== null })),
    upgrade(req, server) {
      const url = new URL(req.url);
      if (url.searchParams.has('token')) return jsonError(apiError('unauthorized', 'Tokens travel in the Authorization header only'));
      const token = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1]?.trim() ?? '';
      const device = token ? ctx.pairing.authenticate(token) : null;
      if (!device) return jsonError(apiError('unauthorized', 'Missing or invalid bearer token'));
      if ([...sockets].filter((s) => s.data.deviceId === device.id).length >= MAX_SOCKETS_PER_DEVICE) return jsonError(apiError('rate_limited', `At most ${MAX_SOCKETS_PER_DEVICE} connections per device`));
      const sinceRaw = url.searchParams.get('since');
      const since = sinceRaw !== null && /^\d+$/.test(sinceRaw) ? Number(sinceRaw) : null;
      const proto = url.searchParams.get('protocol');
      const data: WsData = { deviceId: device.id, deviceName: device.name, platform: device.platform, viewing: null, tab: null, since, protocolMismatch: proto !== null && Number(proto) !== PROTOCOL_VERSION };
      return server.upgrade(req, { data }) ? undefined : jsonError(apiError('server_error', 'WebSocket upgrade failed'));
    },
    handler: {
      open(ws) {
        sockets.add(ws);
        if (ws.data.protocolMismatch) { ws.close(4002, 'protocol mismatch'); return; }
        // subscribe first so nothing emitted during the replay is lost; live frames are flushed after replay.done
        const buffered: Envelope[] = [];
        let replaying = true;
        ws.data.unsubscribe = ctx.bus.subscribe((frame) => (replaying ? buffered.push(frame) : send(ws, frame)));
        const replay = ctx.bus.replay(ws.data.since);
        const s = ctx.settings.get();
        const pending = countPending(ctx.db);
        send(ws, ctx.bus.control('hello', {
          protocol: PROTOCOL_VERSION, version: VERSION, server_id: ctx.config.serverId, epoch: ctx.bus.epoch, seq: ctx.bus.head, replay: replay.replay,
          ...(replay.replay === 'partial' ? { replay_from: replay.replay_from } : {}),
          device: { id: ws.data.deviceId, name: ws.data.deviceName, platform: ws.data.platform },
          pending_approvals: pending.approvals, pending_inputs: pending.inputs, mascot: ctx.sessions.info().mascot,
          settings: s, channels: [ctx.channels.whatsapp.status()], server_time: nowIso(),
        }) as Envelope);
        let last = 0;
        for (const e of replay.events) { send(ws, e); last = e.seq; }
        send(ws, ctx.bus.control('replay.done', { seq: ctx.bus.head, replayed: replay.events.length }) as Envelope);
        replaying = false;
        for (const e of buffered) if (e.seq > last) send(ws, e);
        armIdle(ws);
      },
      message(ws, raw) {
        armIdle(ws);
        let frame: { id: string; type: string; data: Record<string, unknown> };
        try {
          const parsed = ClientFrame.safeParse(JSON.parse(typeof raw === 'string' ? raw : Buffer.from(raw).toString('utf8')));
          if (!parsed.success) { ack(ws, { id: '', ok: false, error: { code: 'invalid_request', message: 'Frames are { id, type, data }' } }); return; }
          frame = parsed.data;
        } catch { ack(ws, { id: '', ok: false, error: { code: 'invalid_request', message: 'Not JSON' } }); return; }
        void handle(ws, frame.id, frame.type as ServerEventType, frame.data);
      },
      close(ws) {
        sockets.delete(ws);
        ws.data.unsubscribe?.();
        if (ws.data.idle) clearTimeout(ws.data.idle);
        ws.data.viewing = null;
        ws.data.tab = null;
      },
    },
  };
}
