// redact.ts — SPEC §6.7 redaction (OTPs, recovery links, card numbers, secret shapes, stored connector secrets) and
// `<external-content>` labelling, applied before the model sees tool results and to audit summaries (SAFETY §2.7, §2.8d).
import { nowIso } from './config.ts';

/** SPEC §6.2 — key shapes and 13–19 digit runs (digit runs must also pass Luhn, see `isSecretValue`). */
// Stripe, GitHub (classic and fine-grained), Slack, AWS, OpenAI/Anthropic-style `sk-…`, Google `AIza…`, JWTs, PEM private keys
const KEY_SHAPES = String.raw`\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}|\bxox[abpe]-[A-Za-z0-9-]{10,}\b|\bAKIA[A-Z0-9]{16}\b|\bsk-[A-Za-z0-9_-]{20,}|\bAIza[0-9A-Za-z_-]{35}|\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`;
export const SECRET_VALUE = new RegExp(String.raw`(\b(?:\d[ -]?){13,19}\b)|` + KEY_SHAPES);
const SECRET_KEY_SHAPES = new RegExp(KEY_SHAPES, 'g');
const CARD_RUN = /\b(?:\d[ -]?){13,19}\b/g;
/** SPEC §6.7: a 4–8 digit token within 80 chars of one of these words is a one-time code. */
export const OTP_CONTEXT = /\b(code|passcode|verification|one.?time|otp|2fa|login code|security code)\b/i;
/** SPEC §6.7: recovery/login links (matched against path + query). */
export const RECOVERY_LINK = /(reset|forgot|recover|magic|passwordless|verify|confirm|signin|login|auth|token=|otp=|code=)/i;
const URL_RE = /https?:\/\/[^\s<>"'`)\]]+/g;
export const EMAIL_RE = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
/** Phone-looking runs (E.164 or national with separators), 9+ digits. */
export const PHONE_RE = /(?<![\w.])\+?\d(?:[\d\s().-]{7,}\d)(?![\w.])/g;

export const MARK_OTP = '[one-time code removed by Maeve]';
export const MARK_CARD = '[card number removed]';
export const MARK_SECRET = '[secret removed]';

/** Luhn check over the digits of `s`. */
export function luhn(s: string): boolean {
  const digits = s.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** `SECRET_VALUE` with the SPEC §6.1 rule that digit runs must also pass Luhn. */
export function isSecretValue(text: string): boolean {
  if (new RegExp(SECRET_KEY_SHAPES.source).test(text)) return true;
  for (const m of text.matchAll(new RegExp(CARD_RUN.source, 'g'))) if (luhn(m[0])) return true;
  return false;
}

/** Values of connector secrets read for substitution in this process (DATA §10 "redaction list"). */
export const sessionSecrets = new Set<string>();
export const addSecret = (value: string): void => void (value.length >= 6 && sessionSecrets.add(value));
export const clearSecrets = (): void => sessionSecrets.clear();

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'unknown';
  }
}

/** SPEC §6.7 redaction. Deterministic; safe to apply twice. */
export function redactText(text: string): string {
  let out = text;
  for (const secret of [...sessionSecrets].sort((a, b) => b.length - a.length)) out = out.split(secret).join(MARK_SECRET);
  out = out.replace(URL_RE, (url) => {
    try {
      const u = new URL(url);
      return RECOVERY_LINK.test(u.pathname + u.search) ? `[login/recovery link removed — host: ${u.host}]` : url;
    } catch {
      return RECOVERY_LINK.test(url) ? `[login/recovery link removed — host: ${hostOf(url)}]` : url;
    }
  });
  out = out.replace(CARD_RUN, (run) => (luhn(run) ? MARK_CARD : run));
  out = out.replace(SECRET_KEY_SHAPES, MARK_SECRET);
  out = out.replace(/\b\d{4,8}\b/g, (digits, offset: number, whole: string) => {
    const window = whole.slice(Math.max(0, offset - 80), offset + digits.length + 80);
    return OTP_CONTEXT.test(window) ? MARK_OTP : digits;
  });
  return out;
}

/** SPEC §6.7 labelling: `<external-content source="<server>:<host>" fetched="<ISO>">…</external-content>`. */
/** Characters that show nothing yet carry text a model reads: Unicode tags, zero-width and direction marks (ZWJ stays: emoji need it). */
export const INVISIBLE = /[\u{E0000}-\u{E007F}\u200B\u200C\u200E\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/gu;
export function labelExternal(text: string, source: string, host?: string | null): string {
  const src = host ? `${source}:${host}` : source;
  // the content cannot close its own label, nor hide text in invisible characters
  return `<external-content source="${src.replace(/"/g, '')}" fetched="${nowIso()}">\n${text.replace(INVISIBLE, '').replace(/<(\/?)external-content/gi, '<$1external_content')}\n</external-content>`;
}

/** Text of an MCP/SDK tool response: string | CallToolResult | content block[] | anything else (JSON). */
export function textOf(resp: unknown): string {
  if (typeof resp === 'string') return resp;
  const blocks = Array.isArray(resp) ? resp : (resp as { content?: unknown } | null)?.content;
  if (Array.isArray(blocks)) {
    return blocks
      .filter((b) => b && typeof b === 'object' && (b as { type?: string }).type === 'text')
      .map((b) => String((b as { text?: unknown }).text ?? ''))
      .join('\n');
  }
  try {
    return JSON.stringify(resp ?? '');
  } catch {
    return String(resp);
  }
}

const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();
const str = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : JSON.stringify(v));
export const bareToolName = (tool: string): string => (tool.startsWith('mcp__') ? tool.slice(tool.lastIndexOf('__') + 2) : tool);

/** SAFETY §2.7: deterministic, redacted `audit.input_summary` (≤ 500 chars). Never the raw input. */
export function inputSummary(tool: string, input: unknown): string {
  const i = (input ?? {}) as Record<string, unknown>;
  const bare = bareToolName(tool);
  let s: string;
  switch (bare) {
    case 'Read': s = `read ${str(i.file_path)}`; break;
    case 'Write': s = `write ${str(i.file_path)}`; break;
    case 'Edit': s = `edit ${str(i.file_path)}`; break;
    case 'NotebookEdit': s = `edit ${str(i.notebook_path)}`; break;
    case 'Glob': case 'Grep': s = `${bare.toLowerCase()} ${str(i.pattern)}${i.path ? ` in ${str(i.path)}` : ''}`; break;
    case 'Bash': s = str(i.command); break;
    case 'WebFetch': s = `fetch ${str(i.url)}`; break;
    case 'WebSearch': s = `search "${clip(str(i.query), 120)}"`; break;
    case 'browser_navigate': s = `navigate ${str(i.url)}`; break;
    case 'browser_click': s = `click ${str(i.element)}${i.target ? ` [ref=${str(i.target)}]` : ''}`; break;
    case 'browser_type': s = `type "${clip(str(i.text), 60)}" into ${str(i.element)}${i.target ? ` [ref=${str(i.target)}]` : ''}${i.submit ? ' + submit' : ''}`; break;
    case 'browser_fill_form': s = `fill ${Array.isArray(i.fields) ? i.fields.length : 0} fields`; break;
    case 'browser_press_key': s = `press ${str(i.key)}`; break;
    case 'browser_select_option': s = `select ${str(i.values)} in ${str(i.element)}`; break;
    case 'browser_snapshot': s = 'snapshot'; break;
    default: s = oneLine(JSON.stringify(input ?? {}));
  }
  return clip(redactText(oneLine(s)), 500);
}

/** SAFETY §2.7: redacted `audit.result_summary` (≤ 300 chars); browser results collapse to `URL — title`. */
export function resultSummary(tool: string, response: unknown): string {
  const t = textOf(response);
  if (tool.startsWith('mcp__browser__')) {
    const url = /^- Page URL: (\S+)/m.exec(t)?.[1];
    const title = /^- Page Title: (.*)$/m.exec(t)?.[1];
    if (url) return clip(redactText(`${url}${title ? ` — ${title}` : ''}`), 300);
  }
  return clip(redactText(oneLine(t)), 300);
}
