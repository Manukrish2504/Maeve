// test/meeting-tile.ts — `bun run test/meeting-tile.ts [out-dir]`: opens the meeting browser (headless) on a local page with a strict
// CSP, asks for camera + mic the way a meeting page does, and checks what Maeve would send: her mascot tile as video, a silent mic,
// and a muted browser. Writes tile-idle.png / tile-thinking.png to out-dir for a look. Not part of `bun test` (it launches Chrome).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.MAEVE_HOME ??= mkdtempSync(join(tmpdir(), 'maeve-tile-'));
process.env.MAEVE_MEETING_HEADLESS ??= '1';
const out = process.argv[2] ?? process.env.MAEVE_HOME;
const { botPage } = await import('../src/meetings/bot.ts');

const html = `<!doctype html><body style="margin:0;background:#000"><video id="v" autoplay playsinline muted style="width:1280px;height:720px"></video><script>
navigator.mediaDevices.getUserMedia({ video: true, audio: true }).then((s) => { window.s = s; document.getElementById('v').srcObject = s; });
</script>`;
const srv = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response(html, { headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'self' 'unsafe-inline'; media-src 'self'" } }) });
const page = await botPage(null);
try {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(`http://localhost:${srv.port}/`);
  await page.waitForFunction(() => (window as any).s && (document.getElementById('v') as HTMLVideoElement).videoWidth > 0, null, { timeout: 15_000 });
  await page.waitForTimeout(1500);
  // loudest mic sample over 0.5 s (0 = silence) and what the camera sends
  const got = await page.evaluate(async () => {
    const s = (window as any).s as MediaStream;
    const ac = new AudioContext();
    const an = ac.createAnalyser();
    ac.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(an);
    const buf = new Float32Array(an.fftSize);
    let peak = 0;
    for (let i = 0; i < 10; i++) { await new Promise((r) => setTimeout(r, 50)); an.getFloatTimeDomainData(buf); peak = Math.max(peak, ...buf.map(Math.abs)); }
    const v = document.getElementById('v') as HTMLVideoElement;
    const c = Object.assign(document.createElement('canvas'), { width: 1280, height: 720 });
    const g = c.getContext('2d')!;
    g.drawImage(v, 0, 0);
    const px = (x: number, y: number) => [...g.getImageData(x, y, 1, 1).data].slice(0, 3);
    return { video: s.getVideoTracks().length, audio: s.getAudioTracks().length, size: [v.videoWidth, v.videoHeight], micPeak: peak, corner: px(20, 20), centre: px(620, 500) };
  });
  await page.screenshot({ path: join(out, 'tile-idle.png') });
  for (const f of page.frames()) await f.evaluate(() => Object.assign((window as any).__tile, { state: 'thinking', caption: 'The beta ships Friday; Raj owns the checklist and Ana will confirm the venue by Wednesday.' }));
  await page.waitForTimeout(1500);
  await page.screenshot({ path: join(out, 'tile-thinking.png') });
  const ps = await new Response(Bun.spawn(['ps', '-Ao', 'args']).stdout).text();
  const muted = ps.split('\n').some((l) => l.includes(join(process.env.MAEVE_HOME!, 'meetings', 'browser-profile')) && l.includes('--mute-audio'));
  console.log(JSON.stringify({ ...got, browserMuted: muted, out }, null, 1));
  const blue = (p: number[]) => p[2]! > 200 && p[0]! < 90; // brand blue backdrop
  const white = (p: number[]) => p.every((x) => x > 170);  // the alpaca's wool
  const ok = got.video === 1 && got.audio === 1 && got.micPeak === 0 && muted && blue(got.corner) && white(got.centre);
  console.log(ok ? 'PASS' : 'FAIL');
  process.exitCode = ok ? 0 : 1;
} finally {
  await page.context().close();
  srv.stop(true);
}
