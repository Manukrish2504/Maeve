# Masko pipeline: giving Maeve a face (`scripts/mascot.ts`)

Spec, 2026-10-25, against Masko API `2026-09-26`. No API call was made while writing this (MASKO_API_KEY not set); every claim is cited. Verify the items in §9 on the first real run.

Evidence keys
- **[D §…]** `scratchpad/fetch/spec-inputs/masko-relevant.txt`, by section title.
- **[O …]** `scratchpad/fetch/masko-openapi.json` (OpenAPI 3.0.3, `info.version` 2026-09-26), by `operationId` or component schema.
- **[A]** `docs/ARCHITECTURE.md`.
- **(inferred)** my inference, not stated by Masko.

## 0. Inputs and output

- Mascot "Maeve", id `29a2576e-dac2-4933-a834-852a321812eb`. `/v1/collections/*` are legacy aliases of `/v1/mascots/*` [O BearerAuth: "Collection routes remain legacy aliases"], so the script uses `/v1/mascots/{id}` only. Both paths accept the same id.
- Key: `MASKO_API_KEY`, format `masko_<key>` [O BearerAuth]. It never leaves the Mac; nothing in `apps/` touches Masko [D §Show a mascot: "Never put the key in browser or app code"].
- Output: `apps/Maeve/Resources/Mascot/<state>.{mov,webm,png}` + `manifest.json` for the five states `idle`, `thinking`, `working`, `needs_you`, `celebrate` [A "Mascot: header avatar playing a transparent HEVC loop per state"].

## 1. API facts the script depends on

### 1.1 Transport

| Fact | Value | Evidence |
|---|---|---|
| Base URL | `https://api.masko.ai` (local dev: `http://localhost:3000/api`) | [O servers] |
| Auth header | `Authorization: Bearer $MASKO_API_KEY` | [O BearerAuth; D curl samples] |
| Version header | `Masko-API-Version: 2026-09-26` on **every** request. Shared routes (`/v1/jobs`, `/v1/assets`, `/v1/credits`) otherwise answer with legacy `collection_id` fields; "Mixing identifier names returns 400" | [O getJob/listCredits/getAsset params; O info.description] |
| Content type | `Content-Type: application/json` on POST/PATCH | [D samples] |
| Envelopes | ok: `{ data, meta? }`; error: `{ error: { code, message, param?, details?, doc_url, request_id } }` — "Switch on `code`" | [O info.description; O ApiError] |
| Response headers | `Request-Id` (log on every error), `Masko-API-Version` (echo) | [O all responses] |
| Idempotency | `Idempotency-Key` (1–255 chars) on POSTs. Retry must resend the exact body bytes; different body → `409 idempotency_key_reused`; still running → `409 idempotency_request_in_progress`; receipt store failed → `503 idempotency_persistence_failed` (retry same key, then inspect). Completed responses replay for 24 h | [O Idempotency-Key header description] |
| Pagination | `limit` 1–100 (default 50); `offset` or `cursor` = previous `meta.pagination.next_cursor`; stop when `has_more` is false / `next_cursor` null | [O listMascotItems, listMascotAssets, Pagination] |
| Long-poll | `GET /v1/jobs/{id}?wait=true&timeout=N`, N 1–120 (default 120). "On timeout the response is 200 with the current (still pending) job state, not 408" | [O getJob params] |
| `poll_url` | receipts carry a relative `poll_url` such as `/api/v1/jobs/<id>?api_version=2026-09-26`. The `/api` prefix matches the local-dev server, not production. Ignore it and build `https://api.masko.ai/v1/jobs/{job_id}` from `job_id`, as the docs' own JS does | [O servers; D §Show a mascot waitForJob] (inferred) |
| Rate limit | `429` "Rate limited" exists; no `Retry-After` header is documented | [O createAssetExport responses; grep of spec for Retry-After: none] |

### 1.2 Prices (credits)

| Operation | Credits | Evidence |
|---|---|---|
| Animation, Standard | 2 per second, 2–15 s, default 5 s → **10** | [D §Credits table; O GenerateAnimationBody.animation_model] |
| Animation, Premium | 6 per second, 4–30 s → 30 at 5 s | same |
| Source image "when a new image is needed" | +1 | [D §Credits] |
| New pose + 5 s Standard loop (`image_prompt` + `animation_prompt`) | **11** (31 Premium) | [D §Animations "Five seconds cost 11 credits with Standard (1 for the image) and 31 with Premium"] |
| Animate an existing image/item (`item_id` or `source_image_asset_id`) | **10** | [D §Animations "Animate an existing image … 10 credits"] |
| Omitting `animation_model` | legacy 5/s, 4–10 s, default 4 s → 20. "Always send animation_model" | [D §Animations; O generateMascot desc] |
| `reverse` / `auto_reverse` | 0 | [D §Credits; D §Animations Auto-reverse] |
| Exports (resize/convert), size variants, background removal, reading metadata, uploads | 0 | [D §Credits "No credits for…"; D §Image and video exports "Exports spend no generation credits"] |
| Asset hosting | free to 50,000 views/month, then 1 credit / 1,000 views (not used here) | [O publishMascot desc] |
| Insufficient credits | HTTP `402`, `error.code = "insufficient_credits"`, `details.required`, `details.balance`. Batch: 402 "if credits are insufficient for the whole batch" | [D §Credits; O generateBatchMascot desc] |
| Accounting | "Credits are allocated when work is accepted, and a client timeout does not prove failure. Check the job … before retrying … `/generate` has no run-level replay." | [D §Credits "Approve a plan"] |

Worst case for Maeve: 5 × 11 = **55 credits** (docs: 33 for three states, 66 for six [D §Show a mascot; D §Give your AI agent a face]).

There is **no estimate endpoint for `/generate` or `/generate-batch`**. `GET /v1/canvases/{canvasId}/generation-estimate?options=<url-encoded JSON>` returns `{plan_id, estimated_cost, planned_jobs, graph_content_hash}` but is canvas-only ("Canvas or mascot not found" 404, "Canvas has no mascot generation context" 409) [O estimateCanvasGeneration]; `dry_run: true` on `/generate` works only with `speech` [O generateMascot desc]. The script therefore computes cost client-side from the table above, which is exactly what the docs' "Show me the cost first" agent prompt expects [D §Show a mascot].

### 1.3 Assets, formats, sizes

- Asset types [D §How mascots work; O StudioAsset.type]: `image` (.png with bg), `transparent_image` (.png), `video` (.mp4 H.264 opaque), `webm` (VP9+alpha), `hevc` (.mov HEVC+alpha, "for Apple"), `stacked_video` (.mp4 Android), `audio`, `transcript`, plus `sticker_image`, `svg`, `logo`, `scene`, `interactive`, `interactive_frame`.
- Generation graph: `image → transparent_image → video → {webm, hevc}` [D §How mascots work].
- Animations are square; source frame 1024×1024 [D §Animations "Image framing"].
- Asset record: `{ id, type, status, metadata, item_id, mascot_id, file_url, cdn_url, is_archived, archived_at, created_at }`; `file_url` is signed, **1-hour expiry**; `cdn_url` only when published [O StudioAsset; O listMascotAssets desc]. `metadata` = "Media dimensions, format and public asset context" (keys not enumerated) [O].
- Export: `POST /v1/assets/{id}/exports` body `{ format, size?, force? }`. Video sources (`video`/`webm`/`hevc` "with an existing background-removal job"): formats `webm, hevc, prores, stacked_video, gif, animated_webp, apng, lottie, dotlottie, png_sequence, mkpk, sticker-*`; `size` = **width** 32–1920. Image sources (`image`/`transparent_image`/`sticker_image`): `png`/`webp`, `size` = **max dimension** 32–2048, aspect and alpha kept, nothing enlarged. "Omit size for original." Matching pending/completed work is reused: completed → **200**, new → **202**; `force: true` makes a replacement [O createAssetExport; D §Image and video exports].
- Export receipt (200 and 202 share the shape): `{ id, source_asset_id, format, size, job_id, asset_id, status: pending|processing|completed|failed, error, file_url, public_url, metadata, poster_url, poll_url }` [O createAssetExport]. `GET /v1/assets/{id}/exports` → `data: [receipt…]`, "one current export per format and size", signed URLs expire so list again for fresh links [O listAssetExports; D].
- Size variants the other way (`PATCH /settings publish_params.animation_sizes`, `sizes:[480]` on generate, `POST /size-variants`, `POST /mascots/{id}/exports`) return **CDN** URLs / batch receipts whose completion "means scheduling finished, not that every file is ready" [O backfillMascotExports; D §Animations "Instant CDN URLs"]. Not used (see §2).
- CDN: with hosting on, URLs are returned before files exist and "serve a branded placeholder until the real file replaces it at the same URL" [D §Hosting]. Hosting is public ("Anyone with a URL can open the file, so confirm with the mascot owner") [O publishMascot]. Not used.

### 1.4 Job record

`GET /v1/jobs/{id}` → `data: { object:"job", id, status: pending|processing|completed|failed, type: animation|image_generation|reverse|size_variant|export_animation|re_export|…, mascot_id, item_id, item_name, cost_credits, error: string|null, urls: { <key>: uri }, variant_id, generation_context, created_at, updated_at }` [O StudioJob]. For animations the docs show `urls.webm`, `urls.hevc` (and `video`, `image`, `transparent_image` when a pose was generated) [D §Animations receipts]. The docs also mention `size_variants.status` on jobs [D §Animations] but the schema does not define it; the script does not depend on it.

## 2. Decisions

1. **Reuse before spend.** Items/assets reads are free [O listMascotItems/listMascotAssets "No credit cost"]. A state whose item already has completed `hevc` + `webm` costs 0. An item with only a pose image is animated via `item_id` for 10, not 11 [D §Animations]. Only a missing state costs 11.
2. **Download by signed `file_url`, never publish.** `POST /v1/mascots/{id}/publish` makes every file public [O publishMascot]; Maeve is local-first [A]. Signed `file_url` from `GET /v1/assets/{id}` and from the exports list is enough and expires in 1 h, so fetch immediately after reading it.
3. **Sized files via per-asset exports** (`format: hevc|webm|png`, `size`), default `--size 480`, free, fully specified down to the signed download [O createAssetExport; D §Image and video exports]. `--size original` skips exports and downloads the source assets. 480 px covers a 160 pt avatar at 3× (inferred sizing; the Masko tutorial plays 160 px [D §Show a mascot]); 240 is the other documented step [D §Size variants].
4. **One `generate-batch` call** (≤10 requests, run in parallel) [O generateBatchMascot body.maxItems] with an `Idempotency-Key`, receipt persisted to disk before polling. "A batch is not all-or-nothing: check that every entry in `data.jobs` has a `job_id`, and never resend the whole batch after an uncertain response" [D §Show a mascot].
5. **`loop: true` on all five**, including celebrate: a loop "ends on its first pose" so the hand-off back to idle is clean, and "your player decides whether to repeat it" [D §Animations "Models, duration and looping"]; the tutorial generates Done with `loop: true` and plays it once ("Done plays once and holds its last frame") [D §Show a mascot].
6. **No transitions / `auto_reverse` in v1.** `auto_reverse` applies to transitions only (`source_image_asset_id` + `end_image_asset_id`) [O GenerateAnimationBody.auto_reverse] and the atomic two-player swap already hides the cut [D §Smooth mascot playback]. Exact body kept in §8 for later.
7. **Polling, no webhooks** (local script; webhooks need an HTTPS URL) [O CreateWebhookBody; D §Show a mascot "or use a webhook in production"].
8. **Standard model**; `--model premium` is a flag (31/clip) [D §Show a mascot "premium costs 31 credits per clip instead of 11"].

## 3. CLI contract

```
bun scripts/mascot.ts [--yes] [--size 480|240|original] [--model standard|premium] [--duration 5]
                      [--only idle,thinking,...] [--map needs_you="Needs approval" ...]
                      [--out apps/Maeve/Resources/Mascot]
```

| Flag | Default | Meaning |
|---|---|---|
| `--yes` | off | Without it the script prints the plan and cost and exits 2 if anything would cost credits. Reads, exports and downloads never need it. |
| `--size` | `480` | Export width (videos) / max dimension (PNG). `original` = download source assets, no exports. |
| `--model` | `standard` | `animation_model` sent in every request. |
| `--duration` | `5` | Whole seconds; validated 2–15 standard, 4–30 premium before any call (API also 400s before charging [D §Animations]). |
| `--only` | all five | Subset of states. |
| `--map` | built-in aliases | Force `state=ExistingItemName` to reuse a Studio-made item. |
| `--out` | `apps/Maeve/Resources/Mascot` | Output dir, created with `mkdir -p`. |

Env: `MASKO_API_KEY` (required, must start with `masko_`), `MASKO_API_BASE` (default `https://api.masko.ai`).
Exit codes: `0` all requested states on disk; `2` refused to spend (no `--yes`); `3` insufficient credits; `4` some states still in progress (re-run later); `1` any other API/network error.

## 4. Flow, call by call

Common request helper: every call sends `Authorization`, `Masko-API-Version: 2026-09-26`, `Accept: application/json`; logs `Request-Id` on non-2xx; parses `error.code`. GET retries: 429/5xx/network → backoff 1, 2, 4, 8, 16 s (5 tries). POST retries: only with the identical body and the same `Idempotency-Key`.

### Step 0. Constants

```ts
const MASCOT_ID = "29a2576e-dac2-4933-a834-852a321812eb";
const API = process.env.MASKO_API_BASE ?? "https://api.masko.ai";
const VERSION = "2026-09-26";

// prompts: 4 of 5 verbatim from Masko's tutorials; `working` is ours.
const STATES = {
  idle:      { image_prompt: "standing relaxed, patient and calm",            animation_prompt: "gentle breathing, a small sway, a slow blink" },                 // [D §Show a mascot, "Waiting" row]
  thinking:  { image_prompt: "hand on chin, looking up thoughtfully",         animation_prompt: "thinking, tapping its chin, eyes drifting up and back" },       // [D §Show a mascot, "Thinking" row]
  working:   { image_prompt: "typing on a small floating laptop, focused",    animation_prompt: "typing quickly, eyes scanning the screen, small nods" },        // (inferred; docs name the state but give no prompt)
  needs_you: { image_prompt: "waving one hand to get attention",              animation_prompt: "waves twice, then waits" },                                     // [D §Give your AI agent a face, "Needs approval"]
  celebrate: { image_prompt: "arms raised in celebration, big smile",         animation_prompt: "one happy hop with arms up, landing back in place" },           // [D §Show a mascot, "Done" row]
} as const;

// existing-item aliases (lowercased, non-alphanumerics -> space, trimmed)
const ALIASES: Record<State, string[]> = {
  idle: ["idle", "waiting", "idle breathing", "breathing", "rest"],
  thinking: ["thinking", "think"],
  working: ["working", "typing", "browsing", "searching", "busy"],
  needs_you: ["needs you", "needs approval", "attention", "waving", "wave"],
  celebrate: ["celebrate", "done", "success", "cheer", "celebration"],
};
```

### Step 1. Balance (free)

`GET /v1/credits` → `200 { data: { subscription, topup, total } }` [O listCredits; CreditsData]. Subscription credits are spent before top-up [D §Credits]. Print `total`.
Errors: `401` → bad/missing key, exit 1.

### Step 2. Mascot (free)

`GET /v1/mascots/29a2576e-dac2-4933-a834-852a321812eb` → `200 { data: { object:"mascot", id, name, type, project_id, config: { prompt, reference_asset_ids[], style_card, caution_list[] }, is_published, slug, user_prefix, cdn_status[], created_at, updated_at } }` [O getMascot].
Read: `name` (expect "Maeve"; warn if not), `config.prompt` (goes into the manifest for provenance), `is_published` (informational only).
`404` = "does not exist or is not owned by the caller" (also cross-workspace ids) [O getMascot desc; O BearerAuth] → exit 1 with the hint "key belongs to another workspace?".

### Step 3. Items (free, paginated)

`GET /v1/mascots/{id}/items?limit=100` then `?limit=100&cursor=<next_cursor>` while `meta.pagination.has_more` → `data: [{ object:"item", id, name, type, prompt, public_slug, metadata, created_at }]` [O listMascotItems]. Item `type` is `image`, `animation` or `logo` [D §How mascots work]; do not filter by type: "pose/image items with attached video loops" exist [O getMascotCdnExport desc].
Match each state: `--map` first, then `ALIASES` against normalised `name`. If two items match, take the newest `created_at` and warn.

### Step 4. Assets of matched items (free)

For each matched item: `GET /v1/mascots/{id}/items/{itemId}` → `data: { …item, assets: [Asset] }` ("the item record with all its generated assets") [O getMascotItem]. Classify:

| Item has (status `completed`, `is_archived` false) | Plan | Cost |
|---|---|---|
| `hevc` and `webm` | **reuse** | 0 |
| `hevc`/`webm` present but not `completed` and not failed | **in progress**: skip, exit 4 at the end (re-run later) | 0 |
| only `image`/`transparent_image` | **animate item**: `{ type:"animation", item_id, animation_prompt, … }` | 10 (Standard) / 30 |
| no match or no usable image | **generate**: `{ type:"animation", name, image_prompt, animation_prompt, … }` | 11 / 31 |

Alternative for the same data: `GET /v1/mascots/{id}/assets?item_id=<id>&include_file_urls=false&limit=100` ("faster metadata-only listings") [O listMascotAssets]. Item detail is one call per item either way; keep item detail.
Take the newest completed asset per type when an item has several (an item can hold "animation variants" [O listMascotItems desc]).

### Step 5. Plan, price, gate

Per state: `cost = (model === "standard" ? 2 : 6) * duration + (needsImage ? 1 : 0)` [D §Credits]. Print:

```
state      plan            item                      cost
idle       reuse           "Idle" 7f3c…              0
thinking   generate        (new)                     11
working    animate item    "Typing" 90d5…            10
needs_you  generate        (new)                     11
celebrate  reuse           "Done" 2cca…              0
total 32 credits · balance 118 · after 86
```

Gate: if `total > 0 && !--yes` → exit 2 ("re-run with --yes"). If `total > balance.total` → exit 3 before calling (the API would 402 for the whole batch anyway [O generateBatchMascot]).

### Step 6. Generate (the only paid call)

Only when the plan has ≥1 `generate`/`animate item` row.

```
POST https://api.masko.ai/v1/mascots/29a2576e-dac2-4933-a834-852a321812eb/generate-batch
Authorization: Bearer $MASKO_API_KEY
Masko-API-Version: 2026-09-26
Content-Type: application/json
Idempotency-Key: maeve-mascot-<sha256(bodyBytes) first 32 hex>
```

Body (exact; one entry per missing state, in `STATES` order) [O GenerateBatchBody; GenerateAnimationBody; D §Give your AI agent a face]:

```json
{
  "requests": [
    { "type": "animation", "animation_model": "standard", "name": "thinking",
      "image_prompt": "hand on chin, looking up thoughtfully",
      "animation_prompt": "thinking, tapping its chin, eyes drifting up and back",
      "duration": 5, "loop": true },
    { "type": "animation", "animation_model": "standard", "item_id": "90d5fde0-d999-5515-aecd-02658b15058a",
      "animation_prompt": "typing quickly, eyes scanning the screen, small nods",
      "duration": 5, "loop": true },
    { "type": "animation", "animation_model": "standard", "name": "needs_you",
      "image_prompt": "waving one hand to get attention",
      "animation_prompt": "waves twice, then waits",
      "duration": 5, "loop": true }
  ]
}
```

Field rules [O GenerateAnimationBody]: `name` "Required when creating a new item. Omit when passing item_id"; `item_id` "prefer item_id over source_image_asset_id so the API can resolve the source image from the item"; `image_prompt` "Used only when no source image exists"; `loop` defaults true; `duration` whole seconds; `animation_model` always sent. Item names are the state keys so the next run matches them by exact alias.

Response `202` [O generateBatchMascot; D §Show a mascot]:

```json
{ "data": { "jobs": [ { "job_id": "…", "status": "pending", "type": "animation", "item_id": "…", "item_name": "thinking",
                        "estimated_cost": 11,
                        "asset_ids": { "image": "…", "transparent_image": "…", "video": "…", "webm": "…", "hevc": "…" },
                        "urls": { "webm": "…", "hevc": "…" }, "poll_url": "/api/v1/jobs/…?api_version=2026-09-26" } ],
            "total_cost": 32, "poll_url": "/api/v1/jobs?api_version=2026-09-26" } }
```

Read per job: `job_id`, `item_id`, `item_name`, `estimated_cost`, `asset_ids.{hevc, webm, transparent_image?, image?, video}`. For `item_id` requests the receipt has `asset_ids.{video, webm, hevc}` only [D §Animations "Animate an existing image" receipt]; the PNG comes from the existing item's `transparent_image` (Step 4).
Verify `data.jobs.length === requests.length` and every entry has `job_id` [D]. Assert `data.total_cost === plannedTotal`; if higher, print it loudly (jobs already run; nothing to undo).
**Immediately** write `<out>/.jobs.json` = `{ idempotency_key, created_at, jobs: [{ state, job_id, item_id, asset_ids }] }` so a crash cannot lose paid jobs. On start-up, if `.jobs.json` exists, resume at Step 7 for its jobs instead of planning again. Manual recovery without the file: `GET /v1/jobs?mascot_id=<id>&type=animation&status=pending` (also `processing`) [O listJobs params].

Errors: `400` validation (`error.param`, `error.details.issues`) → exit 1, nothing charged ("returns 400 before charging" [D §Animations]); `402 insufficient_credits` → exit 3; `409 idempotency_key_reused` → body drifted between retries, exit 1; `409 idempotency_request_in_progress` → wait 5 s, retry same key; `409` with `details.reason` → print and exit 1; `503 idempotency_persistence_failed` → retry same key once, then stop and tell the owner to check `GET /v1/jobs` before re-running [O Idempotency-Key]; network timeout after the POST was sent → do **not** build a new body; retry the identical bytes with the same key (replay for 24 h) [O; D §Credits "a client timeout does not prove failure"].

### Step 7. Wait for the jobs

For every job in parallel (`Promise.all`), `waitForJob`:

```
GET https://api.masko.ai/v1/jobs/{job_id}?wait=true&timeout=60
Authorization: Bearer …        Masko-API-Version: 2026-09-26
```

- `timeout` 1–120 s; a server timeout returns `200` with `status` still `pending`/`processing` → loop [O getJob]. The operation description also says "up to ~60s", so 60 is the safe ceiling (inferred); client `AbortSignal.timeout(70_000)`.
- Overall deadline 10 min per job (the docs' example) [D §Show a mascot waitForJob]; on deadline exit 4 and keep `.jobs.json`.
- `status: "completed"` → read `urls` (`hevc`, `webm`, `video`, `transparent_image`…), `cost_credits`, `item_id`, `item_name`.
- `status: "failed"` → `error` is `string|null` [O StudioJob.error]; print it with the job id, mark the state failed, continue with the others, exit 1 at the end. Credits for a failed generation: "Runs report `allocated_credits`, `credits_refunded` … a missing refund value promises nothing" [D §Credits "Failures and refunds"]; print `GET /v1/credits` again at the end so the owner sees the real delta.
- `404` → wrong workspace or id; exit 1.
- Any `urls.*` that is an `assets.masko.ai` CDN link may still be a placeholder until the job is `completed` [D §Hosting]; the script never downloads from `urls`, it goes through assets/exports (Step 9).

### Step 8. Resolve the three asset ids per state

| File | Asset id source (generated this run) | Asset id source (reused item) |
|---|---|---|
| `.mov` | receipt `asset_ids.hevc` | newest completed `hevc` asset of the item |
| `.webm` | receipt `asset_ids.webm` | newest completed `webm` asset |
| `.png` | receipt `asset_ids.transparent_image` (pose generated) or the item's `transparent_image` (item_id path) | newest completed `transparent_image`; if none, PNG is marked missing in the manifest (app falls back to the glyph [A]) |

Before using an id, `GET /v1/assets/{id}` → check `data.status === "completed"` and `!is_archived` [O getAsset]. If the hevc/webm asset is not completed although the job is (the formats are derived from `video` [D §How mascots work]), poll `GET /v1/assets/{id}` every 5 s for up to 3 min (inferred; the docs only say "Keep a loading state until the job and the formats you need are complete" [D §Hosting]).

### Step 9. Exports (size ≠ original) or direct download

For each (state, kind) with `--size N`:

```
POST https://api.masko.ai/v1/assets/{asset_id}/exports
Authorization: Bearer …   Masko-API-Version: 2026-09-26   Content-Type: application/json
Idempotency-Key: maeve-export-<asset_id>-<format>-<N>
```
Bodies: hevc asset → `{"format":"hevc","size":480}`; webm asset → `{"format":"webm","size":480}`; transparent_image asset → `{"format":"png","size":480}` [O createAssetExport body; D §Image and video exports].
- `200` → already exported: `data.status === "completed"`, `data.file_url` is the download [O "Completed reusable export"].
- `202` → `data.job_id`, `data.id`; `waitForJob(job_id)` (type `export_animation`/`re_export` [O StudioJob.type]); then `GET /v1/assets/{asset_id}/exports` → pick the entry with `format === f && size === N && status === "completed"` → `file_url` ("Poll the job, then GET this export list for signed downloads") [O; D]. `status: "failed"` → `error` string; exit 1 for that state.
- `429` → backoff and retry same key. `409`/`400` → print `error.code`, `param`, `details`; exit 1.
- Video export requires "an existing transparent-video result" [D]; a completed `hevc`/`webm` asset satisfies that.

With `--size original`: `GET /v1/assets/{asset_id}` → `data.file_url` (fallback `data.cdn_url` if `file_url` is null) [O getAsset].

Download: `const r = await fetch(file_url); if (!r.ok) throw; await Bun.write(dest, r)` to `<out>/<state>.<ext>` via a `.part` temp name, then rename. Fetch within minutes of reading the URL (1-hour signature) [O listMascotAssets desc]. Sanity check the first bytes: `.mov` has `ftyp` at offset 4, `.webm` starts `1A 45 DF A3`, `.png` starts `89 50 4E 47`; a CDN placeholder or HTML error page fails this (inferred; cheap guard, prevents committing junk).

### Step 10. Manifest and summary

Write `<out>/manifest.json` (schema §6), delete `.jobs.json` once every job in it is `completed` or `failed`, print `GET /v1/credits` again, list files with sizes.

### Reference implementation sketch (Bun, no dependencies)

```ts
#!/usr/bin/env bun
// scripts/mascot.ts — see docs/research/masko-pipeline.md
import { parseArgs } from "node:util";
import { mkdir, rename, readFile, writeFile, unlink } from "node:fs/promises";

type State = "idle" | "thinking" | "working" | "needs_you" | "celebrate";
const ORDER: State[] = ["idle", "thinking", "working", "needs_you", "celebrate"];
const { values: f } = parseArgs({ options: {
  yes: { type: "boolean", default: false }, size: { type: "string", default: "480" },
  model: { type: "string", default: "standard" }, duration: { type: "string", default: "5" },
  only: { type: "string" }, map: { type: "string", multiple: true, default: [] },
  out: { type: "string", default: "apps/Maeve/Resources/Mascot" } } });

const KEY = process.env.MASKO_API_KEY ?? "";
if (!KEY.startsWith("masko_")) fail(1, "MASKO_API_KEY missing or not a masko_ key");
const API = process.env.MASKO_API_BASE ?? "https://api.masko.ai";
const H = { Authorization: `Bearer ${KEY}`, "Masko-API-Version": "2026-09-26", Accept: "application/json" };

async function api<T>(method: string, path: string, body?: string, extra: Record<string, string> = {}, tries = 5): Promise<{ status: number; data: T }> {
  for (let i = 0; ; i++) {
    const res = await fetch(API + path, { method, headers: { ...H, ...extra, ...(body ? { "Content-Type": "application/json" } : {}) }, body,
      signal: AbortSignal.timeout(path.includes("wait=true") ? 70_000 : 30_000) }).catch(e => ({ ok: false, status: 0, headers: new Headers(), json: async () => ({ error: { code: "network", message: String(e) } }) } as unknown as Response));
    const json: any = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (res.ok) return { status: res.status, data: json.data };
    const retry = res.status === 429 || res.status >= 500 || res.status === 0;
    if (retry && i < tries - 1 && (method === "GET" || extra["Idempotency-Key"])) { await Bun.sleep(1000 * 2 ** i); continue; }
    const e = json.error ?? {}; e.http = res.status; e.request_id ??= res.headers.get("Request-Id");
    throw Object.assign(new Error(`${method} ${path} -> ${res.status} ${e.code ?? ""}: ${e.message ?? ""} (Request-Id ${e.request_id})`), { api: e });
  }
}
async function* pages<T>(path: string) {           // meta.pagination.next_cursor / has_more [O Pagination]
  let cursor: string | undefined;
  do {
    const res = await fetch(`${API}${path}${path.includes("?") ? "&" : "?"}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`, { headers: H });
    const json: any = await res.json(); if (!res.ok) throw new Error(json.error?.message);
    yield* json.data as T[];
    cursor = json.meta?.pagination?.has_more ? json.meta.pagination.next_cursor : undefined;
  } while (cursor);
}
async function waitForJob(id: string, ms = 10 * 60_000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const { data: job } = await api<any>("GET", `/v1/jobs/${id}?wait=true&timeout=60`);
    if (job.status === "completed") return job;
    if (job.status === "failed") throw new Error(`job ${id} failed: ${job.error ?? "no error text"}`);
  }
  throw Object.assign(new Error(`job ${id} still ${"pending"} after ${ms / 1000}s`), { timeout: true });
}
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const price = (needsImage: boolean) => (f.model === "standard" ? 2 : 6) * Number(f.duration) + (needsImage ? 1 : 0);
const newest = (assets: any[], type: string) => assets.filter(a => a.type === type && a.status === "completed" && !a.is_archived).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
function fail(code: number, msg: string): never { console.error(msg); process.exit(code); }
// … Steps 1–10 as specified above; idempotency key:
const idem = (body: string) => "maeve-mascot-" + new Bun.CryptoHasher("sha256").update(body).digest("hex").slice(0, 32);
// … export helper:
async function exportFile(assetId: string, format: "hevc" | "webm" | "png", size: number) {
  const body = JSON.stringify({ format, size });
  const r = await api<any>("POST", `/v1/assets/${assetId}/exports`, body, { "Idempotency-Key": `maeve-export-${assetId}-${format}-${size}` });
  if (r.status === 202) await waitForJob(r.data.job_id);
  const { data: list } = await api<any[]>("GET", `/v1/assets/${assetId}/exports`);
  const hit = list.find(e => e.format === format && e.size === size && e.status === "completed" && e.file_url);
  if (!hit) throw new Error(`export ${format}@${size} for ${assetId} not completed`);
  return hit.file_url as string;
}
async function download(url: string, dest: string, magic: (b: Uint8Array) => boolean) {
  const res = await fetch(url); if (!res.ok) throw new Error(`download ${res.status} ${url}`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (!magic(buf)) throw new Error(`unexpected bytes in ${dest} (placeholder?)`);
  await Bun.write(dest + ".part", buf); await rename(dest + ".part", dest); return buf.byteLength;
}
const MAGIC = {
  mov: (b: Uint8Array) => String.fromCharCode(...b.slice(4, 8)) === "ftyp",
  webm: (b: Uint8Array) => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3,
  png: (b: Uint8Array) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
};
```

Self-check to leave behind (ponytail rule: one runnable check): `bun test scripts/mascot.test.ts` with three asserts — `price(true) === 11` and `price(false) === 10` for standard/5 s; `norm("Needs approval!") === "needs approval"` resolves to `needs_you` through `ALIASES`; `MAGIC.mov(new TextEncoder().encode("\0\0\0\x18ftypqt  "))` is true. Nothing else.

## 5. Error reference

| HTTP | `error.code` / meaning | Where | Script action |
|---|---|---|---|
| 400 | validation; `param`, `details.issues`; duration/crop out of range "before charging" | any | print, exit 1 |
| 401 | bad key | any | exit 1 |
| 402 | `insufficient_credits`, `details.required`, `details.balance` | generate(-batch) | exit 3 (normally pre-empted by Step 5) |
| 403 | "Credential is not allowed to use the public API" | any | exit 1 (read-only key? needs a **write** key [D §Show a mascot "You need a write key"]) |
| 404 | not found / other workspace | mascot, items, jobs, assets | exit 1 with workspace hint |
| 409 | `idempotency_key_reused` (body changed) · `idempotency_request_in_progress` (wait, retry) · `cdn_export_not_ready` (only `/cdn-export`, unused) · `details.reason: voice_required` (speech only) · variant conflicts | POSTs | per Step 6 |
| 429 | rate limited, no Retry-After | exports and others | backoff 1–16 s, 5 tries, same key |
| 500 | server | any | GET: retry; POST: retry same key (replays include 500s for 24 h [O]) |
| 503 | `idempotency_persistence_failed` | POSTs | retry same key once, then stop and point to `GET /v1/jobs` |
| job `failed` | `job.error` string | Step 7 | continue other states, exit 1 at end, print balance delta |

Sources: [O ApiError; Idempotency-Key header; generateBatchMascot/createAssetExport responses; estimateCanvasGeneration responses], [D §Credits "Insufficient credits"; §CDN export JSON "409 cdn_export_not_ready"].

## 6. `manifest.json`

```json
{
  "version": 1,
  "generated_at": "2026-10-25T18:00:00Z",
  "api_version": "2026-09-26",
  "mascot": { "id": "29a2576e-dac2-4933-a834-852a321812eb", "name": "Maeve", "prompt": "<config.prompt>" },
  "size": 480,
  "animation_model": "standard",
  "duration": 5,
  "states": {
    "idle": {
      "item_id": "…", "item_name": "idle", "loop": true, "source": "reuse|generated|animated_item",
      "job_id": "… or null", "cost_credits": 0,
      "asset_ids": { "hevc": "…", "webm": "…", "transparent_image": "… or null" },
      "files": { "mov": "idle.mov", "webm": "idle.webm", "png": "idle.png or null" },
      "bytes": { "mov": 412345, "webm": 398211, "png": 90123 }
    },
    "thinking": { "...": "..." }
  },
  "credits": { "before": 118, "after": 86 }
}
```

The app reads `states.*.files` to decide whether clips exist (Settings → Avatar "mascot clips status" [A]) and falls back to the glyph when `mov` is missing [A]. `asset_ids` make every re-download free (`GET /v1/assets/{id}` / exports), so the media files can be regenerated from the manifest alone.

## 7. SwiftUI playback (shared Mac + iOS)

Rules, all from [D §Smooth mascot playback, "Swift, SwiftUI and Apple platforms"] unless marked:

1. **One persistent native view with two `AVPlayer` + two `AVPlayerLayer`**, owned by an `NSViewRepresentable`/`UIViewRepresentable`, "kept … rather than recreated per URL". Never give it a SwiftUI `.id(url)`.
2. **Load the next clip on the inactive player only**, then wait for that layer's `isReadyForDisplay` (KVO). "`status == .readyToPlay` is not enough." Stricter option: copy a pixel buffer from `AVPlayerItemVideoOutput` (not needed for bundled files; inferred).
3. **Swap both layer opacities on the main thread in one `CATransaction` with `setDisableActions(true)`**. The task wording says "crossfade"; Masko says the opposite: "Never crossfade: overlapping transparent frames show two mascots or a ghost." Do an atomic swap.
4. **Request id + slot version**: ignore ready/end/failure callbacks whose token is stale, so "a replaced request's late callback must not reveal B or empty a reused slot".
5. **Deadline**: if the candidate is not ready in time, keep the outgoing layer and report; "a timeout means preparation failed, never that B is ready".
6. **Release old items/observers after the swap**, and "interruptions and background/resume must not clear the last frame".
7. **Loops** via `AVPlayerLooper` on an `AVQueuePlayer` (the docs' own single-player sample) [D §Show a mascot Swift sample]; the one-shot `celebrate` uses `actionAtItemEnd = .pause` to hold its last frame ("Done plays once and holds its last frame") and `AVPlayerItemDidPlayToEndTime` → ask the driver for `idle`. "Drive completion from player end events, never setTimeout(duration)."
8. **Reduced motion** → show `<state>.png` instead of video ("honor reduced motion"). **No clips in bundle** → animated brand glyph [A].
9. Files are HEVC-with-alpha `.mov` (hvc1 + alpha), which AVFoundation decodes natively on macOS/iOS [D §Hosting "Apple browsers need HEVC"; D format table "hevc … for Apple"]. Layers are non-opaque with clear background; `videoGravity = .resizeAspect`; `isMuted = true`. The `.webm` files are **not** playable by AVFoundation; they are kept for a possible web surface (server-served artifact pages [A]) and should be excluded from the Xcode targets (inferred).

```swift
// apps/Maeve/Shared/Mascot/MascotPlayerView.swift (sketch)
import SwiftUI
import AVFoundation
#if os(macOS)
import AppKit; typealias PlatformView = NSView
#else
import UIKit;  typealias PlatformView = UIView
#endif

enum MascotState: String, CaseIterable, Codable { case idle, thinking, working, needs_you, celebrate
  var loops: Bool { self != .celebrate } }

enum MascotClips {                       // manifest.json + <state>.mov live in Resources/Mascot (folder reference)
  static func url(_ s: MascotState) -> URL? { Bundle.main.url(forResource: s.rawValue, withExtension: "mov", subdirectory: "Mascot") }
  static func still(_ s: MascotState) -> URL? { Bundle.main.url(forResource: s.rawValue, withExtension: "png", subdirectory: "Mascot") }
  static var available: Bool { url(.idle) != nil }
}

final class MascotPlayerView: PlatformView {
  private let players = [AVQueuePlayer(), AVQueuePlayer()]
  private let layers  = [AVPlayerLayer(), AVPlayerLayer()]
  private var loopers: [AVPlayerLooper?] = [nil, nil]
  private var visible = 0            // slot on screen
  private var request = 0            // request id; stale callbacks compare against it
  private var readyObs: NSKeyValueObservation?
  private var endObs: NSObjectProtocol?
  private var deadline: DispatchWorkItem?
  private(set) var state: MascotState?
  var onEnded: ((MascotState) -> Void)?

  override init(frame: CGRect) {
    super.init(frame: frame)
    #if os(macOS)
    wantsLayer = true
    #endif
    for (p, l) in zip(players, layers) {
      p.isMuted = true; l.player = p; l.videoGravity = .resizeAspect; l.opacity = 0; l.frame = bounds
      layer!.addSublayer(l)              // iOS: `layer` is non-optional; drop the `!`
    }
  }
  required init?(coder: NSCoder) { fatalError() }
  #if os(macOS)
  override func layout() { super.layout(); layers.forEach { $0.frame = bounds } }
  #else
  override func layoutSubviews() { super.layoutSubviews(); layers.forEach { $0.frame = bounds } }
  #endif

  func show(_ next: MascotState) {
    guard next != state, let url = MascotClips.url(next) else { return }
    request += 1; let token = request
    let slot = 1 - visible, player = players[slot], layer = layers[slot]
    readyObs?.invalidate(); deadline?.cancel()
    if let o = endObs { NotificationCenter.default.removeObserver(o) }
    loopers[slot] = nil; player.removeAllItems()                 // isReadyForDisplay drops to false here
    let item = AVPlayerItem(url: url)
    // register readiness BEFORE play() [D: "Register before play()"]
    readyObs = layer.observe(\.isReadyForDisplay, options: [.new]) { [weak self] layer, _ in
      guard let self, layer.isReadyForDisplay, token == self.request else { return }
      self.deadline?.cancel()
      CATransaction.begin(); CATransaction.setDisableActions(true)      // one atomic swap, no fade
      layer.opacity = 1; self.layers[self.visible].opacity = 0
      CATransaction.commit()
      let old = self.visible
      self.players[old].pause(); self.loopers[old] = nil; self.players[old].removeAllItems()
      self.visible = slot; self.state = next
      self.readyObs?.invalidate(); self.readyObs = nil
    }
    if next.loops {
      player.actionAtItemEnd = .advance
      loopers[slot] = AVPlayerLooper(player: player, templateItem: item)
    } else {
      player.actionAtItemEnd = .pause                                   // hold last frame
      player.insert(item, after: nil)
      endObs = NotificationCenter.default.addObserver(forName: .AVPlayerItemDidPlayToEndTime, object: item, queue: .main) { [weak self] _ in
        guard let self, token == self.request else { return }
        self.onEnded?(next)                                            // driver answers with .idle
      }
    }
    deadline = DispatchWorkItem { [weak self] in                       // keep outgoing layer, report failure
      guard let self, token == self.request else { return }
      self.readyObs?.invalidate(); self.readyObs = nil
      NSLog("Mascot: %@ not ready in 3s, keeping %@", next.rawValue, self.state?.rawValue ?? "none")
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: deadline!)
    player.play()
  }
  func resumeIfNeeded() { if state?.loops == true { players[visible].play() } }   // background → foreground
}

struct MascotAvatar: View {
  let state: MascotState
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  var body: some View {
    if !MascotClips.available { BrandGlyph(animated: true) }                       // [A] fallback
    else if reduceMotion, let still = MascotClips.still(state) { AsyncImage(url: still) { $0.resizable().scaledToFit() } placeholder: { Color.clear } }
    else { MascotPlayer(state: state).aspectRatio(1, contentMode: .fit) }
  }
}

#if os(macOS)
struct MascotPlayer: NSViewRepresentable {
  let state: MascotState
  @Environment(MascotDriver.self) private var driver
  func makeNSView(context: Context) -> MascotPlayerView { let v = MascotPlayerView(frame: .zero); v.onEnded = { _ in driver.clipEnded() }; v.show(state); return v }
  func updateNSView(_ v: MascotPlayerView, context: Context) { v.show(state) }
}
#else
struct MascotPlayer: UIViewRepresentable {
  let state: MascotState
  @Environment(MascotDriver.self) private var driver
  func makeUIView(context: Context) -> MascotPlayerView { let v = MascotPlayerView(frame: .zero); v.onEnded = { _ in driver.clipEnded() }; v.show(state); return v }
  func updateUIView(_ v: MascotPlayerView, context: Context) { v.show(state) }
}
#endif
```

iOS only: set `AVAudioSession.sharedInstance().setCategory(.ambient, options: .mixWithOthers)` once so a muted avatar never pauses the owner's music (standard AVFoundation practice, inferred, not Masko).

Xcode: add `Resources/Mascot` as a **folder reference** in `project.yml` so `subdirectory: "Mascot"` resolves; a group would flatten the files. Exclude `*.webm` from the targets (inferred).

### State driver (Maeve events → clip)

Masko's agent-face mapping [D §Give your AI agent a face table] translated to Maeve's own events [A]; this table is design, marked inferred where Maeve-specific:

| Maeve event (WS from Maeve Core) | State | Masko analogue |
|---|---|---|
| owner message sent / assistant text streaming starts | `thinking` | `UserPromptSubmit → Thinking` |
| any tool_use starts (incl. `mcp__browser__*`, `apple.*`) | `working` | `PreToolUse → Working/Searching` |
| approval card pending (`canUseTool` ask, `request_approval`), notification needing the owner | `needs_you` | `PermissionRequest, Notification → Needs approval` |
| turn result delivered without error | `celebrate` (plays once → `clipEnded` → `idle`) | `Stop → Done` |
| no activity, app launch, Stop pressed | `idle` | `SessionEnd → Idle` |
| error result | `idle` (no error clip in v1; add "Error" for 11 credits later) | `StopFailure → Error` |

Optional refinement from the tutorial: switch `thinking → idle`-style "Waiting" after 8 s of silence [D §Show a mascot]; Maeve's `idle` is already calm, so skip until it looks wrong (inferred).

## 8. Not doing now, with the exact call for later

- **Transitions with free reverse** (idle ↔ needs_you, 10 credits per pair at Standard): `POST /v1/mascots/{id}/generate` `{ "type":"animation", "animation_model":"standard", "name":"Idle to Needs you", "source_image_asset_id":"<idle transparent_image or image id>", "end_image_asset_id":"<needs_you image id>", "animation_prompt":"turns and starts waving to get attention", "auto_reverse": true, "reverse_name":"Needs you to Idle", "duration": 5 }` → `202 { data: { job_id, …, reverse_job: { job_id, item_id, status, cost: 0, asset_ids } } }`; `loop` is forced false [D §Animations Transitions/Auto-reverse; O GenerateAnimationBody]. Note the transition uses `source_image_asset_id`, not `item_id`, so the still ids in `manifest.json` are what you pass.
- **Extra states** (Searching, Error, Found it): one more `requests[]` entry each, 11 credits [D §Give your AI agent a face].
- **Hosting / CDN JSON**: `POST /v1/mascots/{id}/publish {}` → `{ success, public_slug, user_prefix, cdn_asset_count, changed, public_urls: { base, items: { <item slug>: { webm, hevc, image, transparent_image, webm_360… } } } }`, then `GET /v1/mascots/{id}/cdn-export` → `{ mascot, items: [{ name, image, transparent_image, animations: [{ video, transparent_video_webm, transparent_video_mov, transparent_video_android }], stickers, animated_stickers, interactions }] }`, `409 cdn_export_not_ready` until a file is hosted [O publishMascot; O getMascotCdnExport; D §CDN export JSON]. Only if Maeve ever serves the mascot on a web page for other devices.
- **Size variants via settings**: `PATCH /v1/mascots/{id}/settings { "publish_params": { "animation_sizes": { "enabled": true, "sizes": [480, 240] } } }` → `{ data: { updated } }`, then `POST /v1/mascots/{id}/size-variants {}` → `{ size_variant_jobs, sizes, force }` (uses configured sizes or `[360]`, "only creates missing variants", never `force` in normal use) [O updateMascotSettings; O createMascotSizeVariant; D §Animations Size variants]. CDN-oriented; per-asset exports do the same job without hosting.
- **Backfill all exports**: `POST /v1/mascots/{id}/exports { "types": ["video"] }` → `202 { job_id, poll_url }`; "Batch completion means scheduling finished, not that every file is ready" [O backfillMascotExports]. Too indirect for a script that needs the files now.
- **Webhooks**: `POST /v1/webhooks { url, events: ["job.completed","job.failed"] }`; verify `Masko-Signature: t=<unix>,v1=<hmac-hex of "<t>.<body>">`; retries at 1 min, 5 min, 30 min, 2 h, 6 h [O CreateWebhookBody; D §Show a mascot]. Needs a public HTTPS URL; polling is fine for a one-off script.
- **Voice** (`/v1/mascots/{id}/voice*`, talking animations at 2 credits/s): Maeve reads aloud with `AVSpeechSynthesizer` [A]; not a mascot concern.

## 9. Verify on the first real run (unknowns the docs leave open)

1. `GET /v1/mascots/{id}` returns `name == "Maeve"` and the key's workspace owns it (404 otherwise).
2. Whether the Studio-made mascot already has items/loops and what they are named (drives §3 aliases and `--map`).
3. Asset `status` string values beyond `completed` (schema says `string`); the script treats anything else as not ready.
4. Whether job `urls` for an unpublished mascot are signed `storage.googleapis.com` links (as in the `getJob` example) or empty; the script does not depend on them.
5. Whether `GET /v1/jobs/{id}` carries `size_variants` (docs) — unused.
6. The effective long-poll ceiling (`~60s` in the description vs `timeout` max 120).
7. Native size of the source clips (1024 px is implied by "1024 × 1024 source"); confirm 480 px exports are not refused as "never enlarged" (they are smaller, so fine).
8. `metadata` keys on completed assets/exports (`bytes`, `sha256`, width/height) to enrich `manifest.json` if present.

## 10. Evidence index

- `<scratch>/fetch/spec-inputs/masko-relevant.txt` — sections: "Show a mascot while your AI thinks (API)" (lines 1–442), "Give your AI agent a face" (443–569), "How mascots work" (570–651), "Credits and costs" (652–777), "Animations (formats/size variants)" (778–1143), "Ship it" (1144–1160), "Smooth mascot playback + Swift/SwiftUI" (1161–1266), "Hosting and file formats" (1267–1329), "Image and video exports" (1330–1492), "CDN export JSON" (1493–1544).
- `<scratch>/fetch/masko-openapi.json` — `info`, `servers`, `components.securitySchemes.BearerAuth`; operations `getMascot`, `listMascotItems`, `getMascotItem`, `listMascotAssets`, `getAsset`, `generateMascot`, `generateBatchMascot`, `getJob`, `listJobs`, `listCredits`, `createAssetExport`, `listAssetExports`, `backfillMascotExports`, `publishMascot`, `getMascotCdnExport`, `updateMascotSettings`, `createMascotSizeVariant`, `estimateCanvasGeneration`; schemas `ApiError`, `StudioJob`, `GenerateAsyncData`, `GenerateAnimationBody`, `GenerateBatchBody`, `StudioAsset`, `StudioItemWithAssets`, `UpdateSettingsBody`, `SizeVariantsData`, `StudioPublishMascotData`, `StudioCdnExportResponse`, `CreditsData`, `CreateWebhookBody`, `Pagination`.
- `docs/ARCHITECTURE.md` — Components (scripts/mascot.ts), Apps → Mascot, Settings → Avatar, Out of scope.
