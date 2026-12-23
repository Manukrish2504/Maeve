// index.ts — the only wiring point: config → workspace → db → bus → ctx → http(+ws) → background. `bun run src/index.ts`.
import { startBackground } from './background/index.ts';
import { EventBus } from './bus.ts';
import { VERSION, ensureWorkspace, loadConfig, wsPath } from './config.ts';
import { buildCtx } from './ctx.ts';
import type { Ctx } from './ctx.ts';
import { openDb } from './db.ts';
import { startHttp } from './http.ts';
import type { HttpHandle } from './http.ts';

export interface Running { ctx: Ctx; http: HttpHandle; stop(): Promise<void> }

export async function start(): Promise<Running> {
  const config = loadConfig();
  ensureWorkspace(config);
  const db = openDb(wsPath('maeve.db'));
  const bus = new EventBus();
  const ctx = buildCtx(config, db, bus);
  const cancelled = ctx.approvals.cancelForegroundOnBoot();
  if (cancelled) console.log(`[boot] ${cancelled} pending approval(s)/input(s) cancelled (server_restart)`);
  const stale = ctx.approvals.sweepExpired(); // stale background 'Needs you' rows (> 24 h) clear at boot, not at the first scheduler tick
  if (stale) console.log(`[boot] ${stale} stale pending approval(s)/input(s) expired`);
  const http = startHttp(ctx);
  void ctx.vault.load().catch((e) => console.warn('[boot] vault redaction list not loaded:', e instanceof Error ? e.message : e)); // §4.15b scrub list (Keychain reads)
  const stopBackground = startBackground(ctx);
  // SPEC §4.7 startup ordering: the shared Playwright MCP child first (≤ 30 s), then sessions. Port-0 test servers skip it (fixed browser ports).
  if (config.port !== 0) await ctx.browser.ensureRunning().catch((e) => console.warn('[boot] browser not started:', e instanceof Error ? e.message : e));
  await ctx.sessions.start().catch((e) => console.warn('[boot] sessions not started:', e instanceof Error ? e.message : e));
  let stopped = false;
  return {
    ctx, http,
    async stop() {
      if (stopped) return;
      stopped = true;
      stopBackground();
      await ctx.sessions.shutdown().catch(() => {});
      await ctx.tools.playwright.stop().catch(() => {});
      await ctx.channels.whatsapp.shutdown().catch(() => {});
      http.stop();
      db.close();
    },
  };
}

if (import.meta.main) {
  const running = await start();
  console.log(`Maeve Core ${VERSION} · ${running.http.url} · workspace ${wsPath()}`);
  const shutdown = (sig: string) => { console.log(`[boot] ${sig} — stopping`); running.stop().finally(() => process.exit(0)); };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
