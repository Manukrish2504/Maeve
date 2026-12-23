#!/usr/bin/env bun
/**
 * Maeve mascot pipeline (Masko REST API). Reads the mascot, reuses what exists (items, in-flight jobs),
 * prints the credit cost, and only spends with --yes. Downloads transparent HEVC .mov / .webm / .png per
 * state into apps/Maeve/Resources/Mascot/ and writes manifest.json. Safe to re-run: never pays twice.
 *
 *   bun scripts/mascot.ts            # plan + cost only (free)
 *   bun scripts/mascot.ts --yes      # generate missing clips/poses, export, download
 *
 * Key: MASKO_API_KEY from the environment, else from ./.env (any case, spaces allowed). Never printed.
 */
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";

const ROOT = join(dirname(new URL(import.meta.url).pathname), "..");
const OUT = join(ROOT, "apps/Maeve/Resources/Mascot");
const MID = "29a2576e-dac2-4933-a834-852a321812eb";
const BASE = "https://api.masko.ai/v1";
const YES = process.argv.includes("--yes");

function loadKey(): string {
  if (process.env.MASKO_API_KEY) return process.env.MASKO_API_KEY.trim();
  const envPath = join(ROOT, ".env");
  if (existsSync(envPath)) {
    for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?masko_api_key\s*=\s*(.+?)\s*$/i);
      if (m) return m[1].replace(/^['"]|['"]$/g, "").trim();
    }
  }
  throw new Error("MASKO_API_KEY not found in environment or .env");
}
const KEY = loadKey();
const H = { Authorization: `Bearer ${KEY}`, "Masko-API-Version": "2026-09-26", "Content-Type": "application/json", Accept: "application/json" };
const TRANSIENT = /HTTP (5\d\d|429)|fetch failed|ECONN|socket|timed? ?out/i;

async function api<T = any>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(BASE + path, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let json: any = {};
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!r.ok) throw new Error(`${method} ${path} → HTTP ${r.status} (${json?.error?.code ?? r.status}): ${(json?.error?.message ?? text).slice(0, 300)}`);
  return json;
}

// ---- Desired face states -------------------------------------------------------------------
// Existing art: reference image (laptop pose) = ebf29e17…, its transparent cutout = 4fdee0ba…
const REF_IMAGE = "ebf29e17-b92f-428e-9699-113f62d0f9aa";
const REF_TRANSPARENT = "4fdee0ba-42b4-4384-bcee-502f9956f8ec";
type Plan =
  | { state: string; kind: "animation"; name: string; seconds: number; prompt: string; credits: number }
  | { state: string; kind: "image"; name: string; prompt: string; credits: number }
  | { state: string; kind: "reuse"; name: string; assetId: string; credits: 0 };
const PLAN: Plan[] = [
  { state: "idle", kind: "animation", name: "Maeve idle", seconds: 4, credits: 8,
    prompt: "Calm idle loop at the laptop: gentle breathing, ears twitch once, a slow relaxed glance toward the viewer and back to the screen, hooves resting lightly on the keyboard. Subtle, seamless loop, same framing as the source image." },
  { state: "thinking", kind: "animation", name: "Maeve thinking", seconds: 3, credits: 6,
    prompt: "Thinking loop: looks up from the laptop, taps one hoof on its chin thoughtfully with a small head tilt, ears perk, then settles back to neutral. Subtle, seamless loop, same framing as the source image." },
  { state: "needs_you", kind: "image", name: "Maeve needs you", credits: 1,
    prompt: "Leaning toward the viewer and waving one hoof high to get attention, friendly and eager, laptop closed beside it, same character and style." },
  { state: "celebrate", kind: "image", name: "Maeve celebrate", credits: 1,
    prompt: "Both hooves raised in celebration with a big happy smile, mid-bounce, sunglasses on, same character and style." },
  { state: "working", kind: "reuse", name: "Maeve working", assetId: REF_TRANSPARENT, credits: 0 },
];

type StateRec = { itemId?: string; jobId?: string; assets: Record<string, string>; files: Record<string, string> };
type Manifest = { states: Record<string, StateRec>; updatedAt: string };
const manifestPath = join(OUT, "manifest.json");
const manifest: Manifest = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, "utf8")) : { states: {}, updatedAt: "" };
const rec = (state: string): StateRec => (manifest.states[state] ??= { assets: {}, files: {} });
function save() { manifest.updatedAt = new Date().toISOString(); mkdirSync(OUT, { recursive: true }); writeFileSync(manifestPath, JSON.stringify(manifest, null, 2)); }

async function download(url: string, file: string) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`download ${file}: HTTP ${r.status}`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(await r.arrayBuffer()));
  return file;
}

/** Long-poll a job; Masko's gateway sometimes answers 504 mid-poll, so transient errors just retry. */
async function waitJob(jobId: string): Promise<any> {
  const deadline = Date.now() + 25 * 60_000; let delay = 3000;
  while (Date.now() < deadline) {
    try {
      const { data } = await api("GET", `/jobs/${jobId}?wait=true&timeout=25`);
      if (data.status === "completed") return data;
      if (data.status === "failed") throw new Error(`job ${jobId} failed: ${data.error}`);
      console.log(`  … job ${jobId.slice(0, 8)} ${data.status}`); delay = 3000;
    } catch (e: any) {
      if (!TRANSIENT.test(e.message)) throw e;
      console.log(`  … transient (${e.message.slice(0, 70)}); retry in ${delay / 1000}s`);
      await Bun.sleep(delay); delay = Math.min(delay * 2, 30_000);
    }
  }
  throw new Error(`job ${jobId} timed out`);
}

async function itemAssets(itemId: string): Promise<any[]> {
  const { data } = await api("GET", `/collections/${MID}/items/${itemId}`);
  return data.assets ?? [];
}

async function ensureExport(sourceAssetId: string, format: "hevc" | "webm" | "png"): Promise<string> {
  const find = async () => ((await api("GET", `/assets/${sourceAssetId}/exports`)).data ?? []).find((e: any) => e.format === format && e.status === "completed" && e.file_url);
  const hit = await find(); if (hit) return hit.file_url;
  const { data } = await api("POST", `/assets/${sourceAssetId}/exports`, { format });
  if (data.status === "completed" && data.file_url) return data.file_url;
  await waitJob(data.job_id);
  const done = await find(); if (!done) throw new Error(`export ${format} of ${sourceAssetId} not found after job`);
  return done.file_url;
}

async function collectFiles(state: string, assets: any[]) {
  const st = rec(state);
  const byType = (t: string) => assets.find((a) => a.type === t && a.status === "completed");
  const video = byType("video") ?? byType("webm") ?? byType("hevc");
  const still = byType("transparent_image") ?? byType("image");
  if (video) {
    st.assets.video = video.id;
    st.files.mov = await download(byType("hevc")?.file_url ?? (await ensureExport(video.id, "hevc")), join(OUT, `${state}.mov`));
    st.files.webm = await download(byType("webm")?.file_url ?? (await ensureExport(video.id, "webm")), join(OUT, `${state}.webm`));
  }
  if (still) {
    st.assets.still = still.id;
    st.files.png = await download(still.type === "transparent_image" ? still.file_url : await ensureExport(still.id, "png"), join(OUT, `${state}.png`));
  }
  save();
}

async function main() {
  const [{ data: credits }, { data: mascot }, items, jobs] = await Promise.all([
    api("GET", "/credits"), api("GET", `/collections/${MID}`),
    api("GET", `/collections/${MID}/items?limit=100`).then((r) => r.data ?? []),
    api("GET", "/jobs?limit=100").then((r) => r.data ?? []).catch(() => []),
  ]);
  console.log(`Mascot "${mascot.name}" · credits: ${credits.total} (topup ${credits.topup}, subscription ${credits.subscription})`);
  const itemByName = new Map<string, any>(items.map((i: any) => [i.name, i]));
  const jobByName = new Map<string, any>(); // in-flight or completed jobs for this mascot, so a crashed run never pays twice
  for (const j of jobs) if ((j.mascot_id === MID || j.collection_id === MID) && j.item_name && j.status !== "failed" && !jobByName.has(j.item_name)) jobByName.set(j.item_name, j);

  const todo: Plan[] = []; let cost = 0;
  for (const p of PLAN) {
    if (p.kind === "reuse") { console.log(`• ${p.state.padEnd(10)} reuse existing asset ${p.assetId.slice(0, 8)} (0 credits)`); continue; }
    const st = rec(p.state);
    const item = itemByName.get(p.name);
    if (item) { st.itemId = item.id; console.log(`• ${p.state.padEnd(10)} exists as item ${String(item.id).slice(0, 8)} "${p.name}" (0 credits)`); continue; }
    const job = jobByName.get(p.name) ?? (st.jobId ? { id: st.jobId, status: "recorded" } : undefined);
    if (job) { st.jobId = job.id; console.log(`• ${p.state.padEnd(10)} job ${String(job.id).slice(0, 8)} ${job.status} for "${p.name}" → resume (0 credits)`); continue; }
    todo.push(p); cost += p.credits;
    console.log(`• ${p.state.padEnd(10)} ${p.kind === "animation" ? `animation ${p.seconds}s standard` : "pose image"} → ${p.credits} credits`);
  }
  save();
  console.log(`\nTotal to spend now: ${cost} credits (balance ${credits.total}).`);
  if (cost > credits.total) { console.error("Insufficient credits; buy more at https://masko.ai/billing"); process.exit(2); }

  // Resume jobs already paid for
  for (const p of PLAN) {
    if (p.kind === "reuse") continue;
    const st = rec(p.state);
    if (!st.jobId || st.itemId) continue;
    console.log(`\n▶ resuming ${p.state} job ${st.jobId}`);
    const job = await waitJob(st.jobId); st.itemId = job.item_id; save(); console.log(`  ✓ ${p.state} → item ${st.itemId}`);
  }

  if (todo.length && !YES) console.log("Dry run. Re-run with --yes to generate.");
  else for (const p of todo) {
    if (p.kind === "reuse") continue;
    console.log(`\n▶ generating ${p.state} (${p.credits} credits)`);
    const body = p.kind === "animation"
      ? { type: "animation", name: p.name, animation_model: "standard", duration: p.seconds, loop: true, source_image_asset_id: REF_IMAGE, animation_prompt: p.prompt, sizes: [480] }
      : { type: "image", name: p.name, image_prompt: p.prompt };
    const { data } = await api("POST", `/collections/${MID}/generate`, body);
    const st = rec(p.state); st.jobId = data.job_id ?? data.id; save();
    console.log(`  job ${st.jobId} accepted (cost ${data.cost_credits ?? p.credits})`);
    const job = await waitJob(st.jobId!); st.itemId = job.item_id ?? data.item_id; save();
    console.log(`  ✓ ${p.state} → item ${st.itemId}`);
  }

  // Download everything that is complete
  for (const p of PLAN) {
    if (p.kind === "reuse") {
      const { data } = await api("GET", `/assets/${p.assetId}`);
      const st = rec(p.state); st.assets.still = p.assetId; st.files.png = await download(data.file_url, join(OUT, `${p.state}.png`)); save();
      console.log(`• ${p.state.padEnd(10)} files: ${p.state}.png`); continue;
    }
    const st = rec(p.state); if (!st.itemId) continue;
    try { await collectFiles(p.state, await itemAssets(st.itemId)); console.log(`• ${p.state.padEnd(10)} files: ${Object.values(st.files).map((f) => f.split("/").pop()).join(", ")}`); }
    catch (e: any) { console.error(`• ${p.state}: ${e.message}`); }
  }
  const { data: after } = await api("GET", "/credits");
  console.log(`\nDone. Credits left: ${after.total}. Manifest: ${manifestPath}`);
}
main().catch((e) => { console.error("mascot.ts:", e.message); process.exit(1); });
