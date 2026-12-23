// browser.ts — the ctx `BrowserSupervisor` (SPEC §4.7, PROTOCOL §3.13): process lifecycle and the session MCP config come from the one
// shared Playwright child in `tools/browser.ts`; page state is computed by the sessions module (agent.ts emits `browser.status`), so
// `status()` is simply the last emitted `browser.status` with this module's `owner_driving` flag (10-min idle auto-clear).
import type { BrowserSupervisor, Ctx } from './ctx.ts';
import { nowIso } from './db.ts';
import type { BrowserStatus } from './protocol.ts';

export const OWNER_DRIVING_IDLE_MS = 10 * 60_000;

export function createBrowser(ctx: Ctx): BrowserSupervisor {
  let last: BrowserStatus = { state: 'idle', thread_id: null, url: null, host: null, title: null, favicon: null, owner_driving: false, card_message_id: null, cart: null, updated_at: nowIso() };
  let ownerDriving = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  ctx.bus.subscribe((f) => { if (f.type === 'browser.status') last = f.data as BrowserStatus; });

  const status = (): BrowserStatus => ({ ...last, owner_driving: ownerDriving, state: ownerDriving ? 'owner_driving' : last.state === 'owner_driving' ? 'running' : last.state });
  const setOwnerDriving = (driving: boolean, threadId?: string | null): BrowserStatus => {
    ownerDriving = driving;
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = driving ? setTimeout(() => setOwnerDriving(false), OWNER_DRIVING_IDLE_MS) : null;
    idleTimer?.unref?.();
    ctx.bus.emit('browser.status', { ...status(), thread_id: threadId ?? last.thread_id, updated_at: nowIso() });
    return status();
  };
  return {
    ensureRunning: () => ctx.tools.playwright.ensureRunning(),
    mcpConfig: () => ctx.tools.playwright.mcpConfig(),
    status,
    setOwnerDriving,
  };
}
