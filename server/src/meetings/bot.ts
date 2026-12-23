// @ts-nocheck — mostly code that runs inside the meeting page (DOM), which the server tsconfig has no lib for.
// meetings/bot.ts — the meeting bot: Maeve's own Chrome for Testing joins Meet / Teams / Zoom as a guest.
// Camera = Maeve's mascot clips drawn on a canvas. Transcript = the platform's own live captions.
// Caption selectors are adapted from TranscripTonic (MIT, github.com/vivek-nexus/transcriptonic).
// ponytail: UI selectors break when a platform ships a redesign; fix them in PLATFORMS below.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { SERVER_PATH, findChromeForTesting, wsPath } from '../config.ts';

const ROLE_BUTTON = (root, name) => root.getByRole('button', { name }).or(root.getByRole('link', { name })).or(root.getByRole('menuitem', { name })).or(root.getByRole('menuitemcheckbox', { name })).first();

const PLATFORMS = [
  {
    kind: 'meet',
    host: /^meet\.google\.com$/,
    url: (u) => u,
    captions: 'div[role="region"][tabindex="0"]',
    chatLog: 'div[aria-live="polite"].Ge9Kpc',
    // Click order to turn captions on. Meet also has the "c" shortcut as a fallback.
    captionSteps: [],
    captionKey: 'c',
    // Meet (seen 2026-12-17): the toolbar's "Captions and translation" opens a tray whose "Turn on captions" button switches them on
    // ("Turn off live captions" once on). Buttons are matched by their own aria-label: matching innerText found the tray's wrapper,
    // which contains the button's words, clicked that, and nothing happened (the owner had to turn captions on by hand).
    enableCaptions: async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const shown = () => !!document.querySelector('div[role="region"][tabindex="0"]');
      const button = (re) => [...document.querySelectorAll('button')].find((e) => re.test(e.getAttribute('aria-label') ?? '') && e.offsetParent);
      if (shown()) return true;
      let on = button(/^turn on captions/i);
      if (!on) {
        const tray = button(/^captions and translation|^captions$/i);
        if (!tray) return 'no captions button';
        tray.click(); await wait(800);
        on = button(/^turn on captions/i);
      }
      if (!on) return 'no "Turn on captions" in the captions tray';
      on.click(); await wait(1500);
      return shown() || 'clicked "Turn on captions", no captions yet';
    },
    // Every participant tile (yours included) carries data-participant-id; presentations reuse the id.
    people: () => new Set([...document.querySelectorAll('[data-participant-id]')].map((e) => e.getAttribute('data-participant-id'))).size || null,
    afterJoin: [],
  },
  {
    kind: 'teams',
    host: /^teams\.(microsoft|live)\.com$/,
    url: (u) => u,
    // Launcher page: "Join meeting from this browser" (Teams free), "Continue on this browser" (work accounts).
    preJoin: [/join (meeting )?(on|from|in) (this|the) (browser|web)|continue on this browser|join on the web instead/i],
    captions: '[data-tid="closed-caption-v2-virtual-list-content"]',
    captionSteps: [],
    // More › Captions (Teams free / new Teams), or More › Language and speech › Turn on live captions (work accounts).
    enableCaptions: async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const items = () => [...document.querySelectorAll('[role^=menuitem]')];
      const find = (re) => items().find((e) => re.test((e.getAttribute('aria-label') || e.innerText || '').trim()));
      if (document.querySelector('[data-tid="closed-caption-v2-virtual-list-content"]')) return true;
      (document.getElementById('callingButtons-showMoreBtn') ?? [...document.querySelectorAll('button')].find((b) => /^more( actions)?$/i.test(b.getAttribute('aria-label') ?? '')))?.click();
      await wait(1000);
      let cc = document.getElementById('closed-captions-button') ?? find(/^(captions|(turn on|show) live captions)$/i);
      if (!cc) { find(/language and speech/i)?.click(); await wait(800); cc = find(/(turn on|show) live captions/i); }
      cc?.click();
      return !!cc;
    },
    people: () => { // roster button label, e.g. "People, 3 participants"
      const l = [...document.querySelectorAll('button[aria-label]')].map((b) => b.getAttribute('aria-label')).find((x) => /participant|people/i.test(x) && /\d/.test(x));
      return l ? Number(l.match(/\d+/)[0]) : null;
    },
    afterJoin: [],
  },
  {
    kind: 'zoom',
    host: /^([a-z0-9-]+\.)*zoom\.(us|com)$/,
    // Skip the invite page: it pops Chrome's native "Open Zoom?" dialog when the app is installed, which blocks clicks.
    // These are the params its "Join from browser" button uses; the browser client then loads in an iframe.
    url: (u) => {
      const x = new URL(u);
      const id = x.pathname.match(/\/(?:j|w|s|wc(?:\/join)?)\/(\d{9,})/)?.[1];
      return id ? `https://app.zoom.us/wc/join/${id}?ref_from=launch&fromPWA=1&pwd=${x.searchParams.get('pwd') ?? ''}` : u;
    },
    frame: '#webclient',
    captions: '.live-transcription-subtitle__box',
    captionSteps: [],
    // More › Show Captions › Save (first-time language dialog). DOM clicks: Zoom's hidden modals aria-hide the toolbar.
    enableCaptions: async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      if (document.querySelector('.live-transcription-subtitle__box')) return true;
      document.querySelector('[aria-label^="More meeting control"]')?.click(); await wait(800);
      const show = document.querySelector('button[aria-label="Show Captions"]');
      if (!show) { document.querySelector('[aria-label^="More meeting control"]')?.click(); return false; }
      show.click(); await wait(1500);
      [...document.querySelectorAll('.zm-modal-footer button')].find((b) => b.innerText.trim() === 'Save')?.click();
      return true;
    },
    chatBox: '.tiptap[contenteditable="true"]',
    chatOpen: /open the chat panel/i,
    people: () => { // "open the participants list pane,[2] particpants"
      const l = document.querySelector('[aria-label*="participants list" i]')?.getAttribute('aria-label') ?? '';
      return /\[(\d+)\]/.test(l) ? Number(l.match(/\[(\d+)\]/)[1]) : null;
    },
    chatLog: '.chat-container',
    afterJoin: [/^got it$/i, /join audio by computer/i],
  },
];

// Runs inside the meeting page before its own scripts: getUserMedia returns Maeve's tile + silence.
// The tile is her mascot (idle / thinking clips, fetched from Node through `maeveClip`) over brand blue, with her last reply as a caption.
export function installTile() {
  const md = navigator.mediaDevices;
  if (!md || window.__tile) return;
  const tile = (window.__tile = { caption: '', state: '' });
  let ready;
  const clip = async (state) => {
    const b64 = await window.maeveClip?.(state).catch(() => null);
    if (!b64) return null;
    const v = Object.assign(document.createElement('video'), { muted: true, loop: true, playsInline: true });
    v.src = URL.createObjectURL(new Blob([Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0))], { type: 'video/webm' }));
    v.play().catch(() => {});
    return v;
  };
  const make = async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });
    const g = c.getContext('2d');
    const clips = { '': await clip('idle'), thinking: await clip('thinking') };
    const wrap = (text) => {
      const lines = [''];
      for (const w of text.split(/\s+/)) {
        const next = lines.at(-1) ? `${lines.at(-1)} ${w}` : w;
        if (g.measureText(next).width > 1100 && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = next;
      }
      return lines.length > 3 ? [...lines.slice(0, 2), lines[2] + '…'] : lines;
    };
    const draw = () => {
      const bg = g.createLinearGradient(0, 0, 0, 720);
      bg.addColorStop(0, '#2A85FF'); bg.addColorStop(1, '#006BFD'); // brand blue
      g.fillStyle = bg; g.fillRect(0, 0, 1280, 720);
      g.font = '500 46px -apple-system, "Helvetica Neue", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top';
      const lines = tile.caption ? wrap(tile.caption) : [];
      const size = lines.length ? 500 : 680; // the mascot shrinks to make room for a caption
      const v = clips[tile.state] ?? clips[''];
      if (v?.readyState >= 2) g.drawImage(v, 640 - size / 2, lines.length ? 4 : 20, size, size);
      g.fillStyle = '#fff';
      lines.forEach((l, i) => g.fillText(l, 640, 520 + i * 60));
    };
    setInterval(draw, 1000 / 15); draw();
    const silence = new AudioContext().createMediaStreamDestination().stream.getAudioTracks()[0];
    return new MediaStream([c.captureStream(15).getVideoTracks()[0], silence]);
  };
  md.getUserMedia = async (want = {}) => {
    const stream = await (ready ??= make());
    const out = new MediaStream();
    if (want.video) out.addTrack(stream.getVideoTracks()[0].clone());
    if (want.audio) out.addTrack(stream.getAudioTracks()[0].clone());
    return out;
  };
}

// Runs in every page before its scripts. Meeting launch pages try to open the desktop app through a
// hidden iframe (msteams:, zoommtg:), which makes Chrome show an "Open Microsoft Teams?" dialog that
// blocks all clicks. Dropping those iframe URLs keeps everything in the browser.
export function blockAppLaunch() {
  const app = (v) => /^(?!https?:|about:|blob:|data:|javascript:)[a-z][\w+.-]*:/i.test(String(v ?? ''));
  const src = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
  Object.defineProperty(HTMLIFrameElement.prototype, 'src', { ...src, set(v) { if (!app(v)) src.set.call(this, v); } });
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (name, value) {
    if (this instanceof HTMLIFrameElement && String(name).toLowerCase() === 'src' && app(value)) return;
    return setAttribute.call(this, name, value);
  };
}

// Runs inside the meeting page once in the call: forwards caption + chat changes to Node.
function watchPage({ kind, captions, chatLog }) {
  const ids = new WeakMap();
  let n = 0;
  const speakerOf = (el) =>
    kind === 'meet' ? el.previousSibling?.textContent
      : kind === 'teams' ? el.parentElement?.previousSibling?.textContent
        : document.querySelector('.speaker-active-container__video-frame .video-avatar__avatar-footer')?.textContent; // zoom: active speaker
  const attach = () => {
    const root = document.querySelector(captions);
    if (root && !root.__mm) {
      root.__mm = true;
      new MutationObserver((muts) => {
        for (const m of muts) {
          const el = kind === 'zoom' ? [...root.querySelectorAll('.live-transcription-subtitle__item')].at(-1) // zoom swaps nodes
            : m.type === 'characterData' ? m.target.parentElement : null;
          if (!el?.textContent?.trim()) continue;
          const who = speakerOf(el);
          if (!who && kind !== 'zoom') continue; // the speaker-name label itself, not caption text
          if (!ids.has(el)) ids.set(el, ++n);
          window.maeveCaption(ids.get(el), who || '', el.textContent);
        }
      }).observe(root, { childList: true, subtree: true, characterData: true });
    }
    const chat = chatLog && document.querySelector(chatLog);
    if (chat && !chat.__mm) {
      chat.__mm = true;
      let last = '';
      new MutationObserver(() => {
        if (kind === 'zoom') {
          // ponytail: Zoom chat DOM guessed from class names; verify on a Zoom redesign.
          const items = chat.querySelectorAll('[class*="chat-message__container"], [class*="chat-item__chat-info"]');
          const it = items[items.length - 1];
          const text = it?.querySelector('[class*="text-content"], [class*="message__text"]')?.innerText?.trim();
          if (!text) return;
          const name = it.closest('[class*="chat-item"]')?.querySelector('[class*="sender"]')?.innerText?.trim() || '';
          if (name + text !== last) { last = name + text; window.maeveChat(name, text); }
          return;
        }
        // Meet chat DOM (from TranscripTonic): last message, sender, text. A one-node header means it's our own message.
        const msg = chat.lastChild?.firstChild?.firstChild?.lastChild;
        const head = msg?.firstChild;
        const text = msg?.lastChild?.lastChild?.firstChild?.firstChild?.firstChild?.textContent;
        if (!text || head?.childNodes.length === 1) return;
        const name = head?.firstChild?.textContent || '';
        if (name + text !== last) { last = name + text; window.maeveChat(name, text); }
      }).observe(chat, { childList: true, subtree: true, characterData: true });
    }
  };
  setInterval(attach, 2000); attach();
}

// Turns caption blocks into transcript lines: a block is "said" once it stops changing.
// Meet grows one block per utterance; Zoom redraws a rolling window, so text already said by that speaker is skipped.
// ponytail: in-place caption corrections after a line is emitted are dropped, not re-emitted.
// Only lines that start by addressing the bot: "Maeve, …", "Hey Maeve …", "… . Maeve, …" — not "Maeve" mid-sentence.
// Live captions rarely write "Maeve": Meet wrote "May what are you doing?" (seen 2026-11-25), so the near-misses count too
// (only for the default name). "May" followed by a pronoun or verb is the ordinary word ("May I…", "May be…"), not her name.
// Seen in real calls: "Meer what is the weather like in Chennai today?", "Mav", "maave?"; the owner also sees "Mae" and "Ma". The rest
// is guessed; add what the captions actually write (the transcripts are in ~/Maeve/meetings/meetings.json).
// Captions often run sentences together without punctuation ("…today hey Maeve can you…"), so "hey/hi/hello <name>" counts anywhere.
const MISHEARD = { maeve: "meer|mere|ma|mah|mav|mave|maave|maev|mev|meve|meev|meeve|mauve|maive|mayve|meave|mavie|mae|maya|may(?!\\s+(i|we|you|he|she|it|they|be|not|have|as|the|this|that)\\b)" };
export const wakeWord = (name) => {
  const names = [name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), MISHEARD[name.toLowerCase()]].filter(Boolean).join('|');
  return new RegExp(`(^|[.?!]\\s+|\\b(?=(hey|hi|hello)\\b))\\W*((hey|hi|hello|ok|okay|so|and|yo|um|uh)[,\\s]+)*(${names})\\b`, 'i');
};

export function captionStream(emit, idleMs = 1500) {
  const blocks = new Map();
  const history = new Map(); // speaker -> recent emitted text
  const unseen = (speaker, text) => {
    const h = history.get(speaker) ?? '';
    let j = text.length;
    while (j > 0 && !h.includes(text.slice(0, j))) j--;
    return j === text.length || j >= 12 ? text.slice(j) : text; // short overlaps ("the") are coincidence
  };
  return {
    update(id, speaker, text) {
      const b = blocks.get(id) ?? { prev: '' };
      blocks.set(id, { ...b, speaker: speaker || b.speaker || 'Unknown', text, at: Date.now() });
    },
    flush(force = false) {
      const now = Date.now();
      for (const [id, b] of blocks) {
        if (!force && now - b.at < idleMs) continue;
        if (b.text !== b.prev) {
          const said = (b.prev && b.text.startsWith(b.prev) ? b.text.slice(b.prev.length) : unseen(b.speaker, b.text)).trim();
          b.prev = b.text;
          if (said && /\w/.test(said)) {
            history.set(b.speaker, ((history.get(b.speaker) ?? '') + ' ' + b.text).slice(-2000));
            emit(b.speaker, said);
          }
        }
        if (now - b.at > 60_000) blocks.delete(id);
      }
    },
  };
}

// One saved profile for every meeting, separate from the agent's browser-profile (a persistent profile allows one browser
// instance, and the agent's is held by the Playwright MCP child). Same Chrome for Testing binary as Maeve's browser.
// Meet turns away anonymous guests from automated browsers but admits signed-in ones: `openLogin()` signs this profile in once.
const PROFILE = () => wsPath('meetings', 'browser-profile');
const chrome = (cfg) => (cfg && existsSync(cfg) ? cfg : findChromeForTesting());
const launchOptions = (executablePath) => ({
  executablePath,
  headless: process.env.MAEVE_MEETING_HEADLESS === '1',
  permissions: ['camera', 'microphone'],
  viewport: { width: 1280, height: 800 },
  bypassCSP: true, // the tile plays the mascot from a blob: URL, which a meeting page's media-src could refuse
  args: [
    // No echo: this browser sits on the owner's own Mac, so without this it plays the call (the owner's voice included)
    // out of the same speakers, late, and their mic sends it round again. Maeve reads captions; she never needs to hear the call.
    '--mute-audio',
    '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
  ],
});
let shared;
const browserContext = (chromePath) => (shared ??= (async () => {
  const exe = chrome(chromePath);
  if (!exe) throw new Error('Chrome for Testing is not installed: run scripts/install.sh');
  const c = await chromium.launchPersistentContext(PROFILE(), launchOptions(exe));
  c.on('close', () => { shared = null; });
  return c;
})().catch((e) => { shared = null; throw e; }));

// Mascot clips for the tile, base64 (read once): apps/Maeve/Resources/Mascot/<state>.webm (VP9 with alpha).
const clips = new Map();
const mascotClip = (state) => {
  if (!clips.has(state)) {
    const f = join(SERVER_PATH, '..', 'apps', 'Maeve', 'Resources', 'Mascot', `${state}.webm`);
    clips.set(state, /^\w+$/.test(state) && existsSync(f) ? readFileSync(f).toString('base64') : null);
  }
  return clips.get(state);
};

/** A tab in the meeting browser with the tile camera installed (also what the tile check in test/meeting-tile.ts opens). */
export async function botPage(chromePath) {
  const page = await (await browserContext(chromePath)).newPage();
  await page.addInitScript(blockAppLaunch);
  await page.exposeFunction('maeveClip', mascotClip);
  await page.addInitScript(installTile);
  return page;
}

const visible = (loc, timeout) => loc.waitFor({ state: 'visible', timeout }).then(() => true, () => false);
const clickIf = async (loc, timeout = 3000) => (await visible(loc, timeout)) && loc.click().then(() => true, () => false);

const MAX_MS = 3 * 3600e3; // hard cap, in case the head count never reads
const ALONE_MS = 30_000; // leave after being the only one here this long...
const EMPTY_MS = 2 * 60e3; // ...or this long if nobody else ever showed up (owner 2026-11-25: an empty call is a reason to leave, not to wait)

/**
 * Joins a meeting. Events: onStatus('live' | 'ended' | 'failed', detail), onCaption(speaker, text), onChat(name, text).
 * Returns { chat(text), tile({caption, state}), leave() }.
 */
export function startBot(meetingUrl, opts) {
  // The host itself must match: this browser profile can hold the owner's Google login, so a link that only mentions one must not open.
  const link = URL.canParse(meetingUrl) ? new URL(meetingUrl) : null;
  const p = link?.protocol === 'https:' ? PLATFORMS.find((x) => x.host.test(link.hostname)) : undefined;
  if (!p) throw new Error('Unsupported link: use a Google Meet, Microsoft Teams or Zoom URL');
  const { name, chromePath, onStatus, onCaption, onChat } = opts;
  let page, ended = false;
  const root = () => (p.frame ? page.frameLocator(p.frame) : page);
  const frame = async () => (p.frame ? (await page.$(p.frame))?.contentFrame() : page.mainFrame());
  const captions = captionStream(onCaption);
  const sent = new Set();
  const norm = (t) => t.replace(/\s+/g, ' ').trim().slice(0, 200);
  // Zoom hides its toolbar when the mouse is still; a small move brings it back.
  const reveal = () => page.mouse.move(600 + Math.random() * 40, 650).catch(() => {});
  const clickLeave = async () => {
    await reveal();
    await clickIf(root().getByRole('button', { name: /^leave( call| meeting)?/i }).first(), 2000);
    await clickIf(root().getByRole('button', { name: /^leave meeting$/i }).first(), 2000); // zoom confirm
  };

  const end = async (status, detail) => {
    if (ended) return;
    ended = true;
    if (status === 'failed') await page?.screenshot({ path: wsPath('logs', 'meeting-last-failure.png') }).then(() => { detail += ' (screenshot: logs/meeting-last-failure.png)'; }, () => {});
    captions.flush(true);
    await page?.close().catch(() => {});
    // Last call over: quit the meeting browser, so its window goes away and the profile is free for `openLogin()`.
    const c = await shared?.catch(() => null);
    if (c && c.pages().every((p) => p.url() === 'about:blank')) await c.close().catch(() => {});
    onStatus(status, detail);
  };

  (async () => {
    page = await botPage(chromePath);
    await page.exposeFunction('maeveCaption', (id, speaker, text) => captions.update(id, speaker, text));
    // Never react to our own messages echoed back by the chat log.
    await page.exposeFunction('maeveChat', (who, text) => { if (!sent.has(norm(text))) onChat(who, text); });
    page.on('close', () => end('ended'));
    await page.goto(p.url(meetingUrl), { waitUntil: 'domcontentloaded' });

    // Pre-join screen: open in browser, type the name, mute, ask to join.
    // Landing pages ("Join from browser", "Continue on this browser") render late and can ignore early clicks: retry until gone.
    for (const re of p.preJoin ?? []) {
      const btn = ROLE_BUTTON(page, re);
      for (let t = Date.now(); Date.now() - t < 30_000; await page.waitForTimeout(2000)) {
        if (await btn.isVisible().catch(() => false)) await btn.click().catch(() => {});
        else if (Date.now() - t > 10_000) break;
      }
    }
    if (p.frame) await page.locator(p.frame).waitFor({ timeout: 30_000 }).catch(() => {});
    const nameBox = root().getByRole('textbox', { name: /name/i }).first();
    if (await visible(nameBox, 10_000)) await nameBox.fill(name);
    await clickIf(root().getByRole('button', { name: /turn off microphone|^mute( microphone)?$/i }).first(), 1500);
    const joinBtn = root().getByRole('button', { name: /^(ask to join|join now|join|join anyway|ask to join anyway|switch here)$/i }).first();
    const refused = root().getByText(/you can't join this video call|you need permission to join/i).first();
    // Meet sometimes skips the pre-join screen (e.g. the account is already in the call), so "in the call" counts too.
    // CSS, not ARIA: an open Zoom/Meet dialog aria-hides the toolbar, which made getByRole think we had left.
    const leaveCss = root().locator('button[aria-label*="leave" i]').or(root().locator('button', { hasText: /^\s*leave/i }));
    const inCall = () => leaveCss.count().then((n) => n > 0, () => false);
    for (let t = Date.now(); !(await joinBtn.isVisible().catch(() => false)) && !(await refused.isVisible().catch(() => false)) && !(await inCall());) {
      if (Date.now() - t > 60_000) throw new Error('No join button after 60s');
      await page.waitForTimeout(500);
    }
    if (await refused.isVisible()) {
      return end('failed', p.kind === 'meet'
        ? `Meet refused ${name} as a guest. Sign her meeting browser into a Google account once (Meetings → Sign in to Google), or the meeting may only allow people in your organization.`
        : `The meeting refused ${name}.`);
    }
    if (!(await inCall())) await joinBtn.click();

    // Waiting room: in the call once a Leave button shows up.
    for (let t = Date.now(); !(await inCall());) {
      if (Date.now() - t > 10 * 60e3) return end('failed', 'Not admitted within 10 minutes');
      await page.waitForTimeout(1000);
    }
    await page.waitForTimeout(3000);
    await reveal();

    for (const re of p.afterJoin) await clickIf(ROLE_BUTTON(root(), re));
    // Captions are the transcript, so this is retried from the loop below until the caption area exists: right after joining
    // the button can be late or hidden behind a first-run dialog (seen 2026-11-25: the owner had to switch them on by hand).
    const captionsShown = async () => (await frame())?.evaluate((sel) => !!document.querySelector(sel), p.captions).catch(() => true);
    let ccResult;
    const captionsOn = async (first) => {
      let ccOn = false;
      for (const re of p.captionSteps) ccOn = await clickIf(ROLE_BUTTON(root(), re), first ? 3000 : 500);
      if (!ccOn && p.captionKey && first) await page.keyboard.press(p.captionKey); // only once: later the chat box may have focus
      if (p.enableCaptions) ccResult = await (await frame()).evaluate(p.enableCaptions).catch((e) => String(e));
    };
    await captionsOn(true);
    await (await frame()).evaluate(watchPage, { kind: p.kind, captions: p.captions, chatLog: p.chatLog });
    onStatus('live');

    const started = Date.now();
    let tick = 0, ccTick = 0, seenOthers = false, aloneSince = 0, lastN = -1;
    while (!ended) {
      await new Promise((r) => setTimeout(r, 1000));
      captions.flush();
      await clickIf(root().getByRole('button', { name: /^(got it|dismiss)$/i }).first(), 50);
      if (!(await inCall()) || Date.now() - started > MAX_MS) return end('ended');
      if (++ccTick % 5 === 0 && !(await captionsShown())) {
        await reveal(); await captionsOn(false);
        const on = await captionsShown();
        if (on || ccTick === 5) { // say it once when it fails, and when it works
          const probe = process.env.MAEVE_MEETING_PROBE ? await (await frame())?.evaluate(() => JSON.stringify([...document.querySelectorAll('[aria-label],[data-tooltip]')].map((e) => `${e.tagName}[${e.getAttribute('role') ?? ''}]:${e.getAttribute('aria-label') ?? e.getAttribute('data-tooltip')}:${e.getAttribute('aria-pressed') ?? ''}:${e.offsetParent ? 'vis' : 'hid'}`).filter((x) => /caption|subtitle|more options|more actions/i.test(x)))).catch((e) => String(e)) : '';
          console.log(`[meetings] captions were off in the ${p.kind} call; switched on: ${on} (${ccResult}) ${probe}`);
        }
      }
      // Everyone left: check the head count every 5s; null means "can't tell", which never triggers a leave.
      if (p.people && ++tick % 5 === 0) {
        const n = await (await frame())?.evaluate(p.people).catch(() => null);
        if (n !== lastN) { // one line per change, so the log shows who Maeve thinks is in the call
          lastN = n;
          const probe = process.env.MAEVE_MEETING_PROBE ? await (await frame())?.evaluate(() => JSON.stringify({
            ids: [...new Set([...document.querySelectorAll('[data-participant-id]')].map((e) => e.getAttribute('data-participant-id')))].length,
            labels: [...document.querySelectorAll('[aria-label]')].map((e) => `${e.tagName}:${e.getAttribute('aria-label')}:${(e.textContent || '').trim().slice(0, 20)}`).filter((x) => /people|participant|everyone|in (the )?call|contributor/i.test(x)).slice(0, 25),
            attrs: [...new Set([...document.querySelectorAll('*')].flatMap((e) => [...e.attributes].map((a) => a.name)).filter((a) => /participant|requested|self|avatar-count|tile/i.test(a)))].slice(0, 30),
          })).catch((e) => String(e)) : '';
          console.log(`[meetings] ${p.kind} head count: ${n ?? "can't tell"} ${probe}`);
        }
        if (n == null || n > 1) { aloneSince = 0; seenOthers ||= n > 1; continue; }
        aloneSince ||= Date.now();
        if (Date.now() - aloneSince > (seenOthers ? ALONE_MS : EMPTY_MS)) {
          console.log(`[meetings] alone in ${p.kind} call, leaving`);
          await clickLeave();
          return end('ended');
        }
      }
    }
  })().catch((e) => end('failed', e.message));

  return {
    async chat(text) {
      if (ended) return;
      const box = p.chatBox ? root().locator(p.chatBox).first() : root().getByRole('textbox', { name: /message/i }).first();
      if (!(await box.isVisible().catch(() => false))) { await reveal(); await clickIf(ROLE_BUTTON(root(), p.chatOpen ?? /^chat|open chat|show chat/i)); }
      sent.add(norm(text.slice(0, 1000)));
      await box.fill(text.slice(0, 1000)).then(() => box.press('Enter')).catch((e) => console.error('[meetings] chat:', e.message));
    },
    async tile(state) {
      if (ended || !page) return;
      for (const f of page.frames()) await f.evaluate((s) => window.__tile && Object.assign(window.__tile, s), state).catch(() => {});
    },
    async leave() {
      if (ended || !page) return end('ended');
      await clickLeave();
      await end('ended');
    },
  };
}

/** Opens the meeting profile in plain Chrome for Testing (no automation, so Google allows the sign-in). The owner signs in, then quits that window. */
export function openLogin(chromePath) {
  if (shared) throw new Error('Maeve is in a call. Sign in after it ends.');
  const exe = chrome(chromePath);
  if (!exe) throw new Error('Chrome for Testing is not installed: run scripts/install.sh');
  // Same keychain flags Playwright uses, so the bot can read the saved login.
  Bun.spawn([exe, `--user-data-dir=${PROFILE()}`, '--no-first-run', '--use-mock-keychain', '--password-store=basic', 'https://accounts.google.com/'], { stdout: 'ignore', stderr: 'ignore' }).unref();
}
