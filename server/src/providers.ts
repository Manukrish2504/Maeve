// providers.ts — what powers the agent. The Claude Agent SDK speaks the Anthropic Messages API, so any provider with an
// Anthropic-compatible endpoint works by pointing the SDK's environment at it: the owner's Claude account (default), an
// Anthropic API key, OpenRouter (Gemini, GPT, Grok … behind one key), or a custom URL (LiteLLM, a company gateway, a local server).
// ponytail: one engine. Subscription logins of other vendors' agents (Codex, Antigravity) need their own engine; reach them through OpenRouter or a gateway until then.
import { MODELS, type Settings } from './contracts.ts';
import { apiError } from './errors.ts';
import { codexLogin, codexModels } from './engines/codex.ts';
import { geminiLogin, geminiModels } from './engines/gemini.ts';
import { antigravityLogin, antigravityModels } from './engines/antigravity.ts';

export const logins = (): Record<string, { installed: boolean; logged_in: boolean }> => ({ codex: codexLogin(), gemini: geminiLogin(), antigravity: antigravityLogin() });

export const PROVIDER_IDS = ['claude', 'codex', 'gemini', 'antigravity', 'anthropic', 'openrouter', 'custom'] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];
export const PROVIDERS: { id: ProviderId; label: string; description: string; needs_key: boolean; needs_url: boolean; key_url: string | null; needs_login?: boolean; install_command?: string; login_command?: string }[] = [
  { id: 'claude', label: 'Claude account', description: 'Your Claude subscription, signed in with the claude command.', needs_key: false, needs_url: false, key_url: null },
  { id: 'codex', label: 'ChatGPT account', description: 'Your ChatGPT subscription, through the Codex agent. Maeve\'s tools and approval cards work; its own shell is confined to the Maeve folder, without network.', needs_key: false, needs_url: false, key_url: null, needs_login: true, install_command: 'npm install -g @openai/codex' },
  // Google moved consumer plans (free, AI Pro/Ultra) to its Antigravity CLI in June 2026; this sign-in is for accounts the Gemini CLI still serves.
  { id: 'gemini', label: 'Google account', description: 'Your Google account, through the Gemini CLI. Maeve\'s tools and approval cards work; its own file edits stay inside the Maeve folder.', needs_key: false, needs_url: false, key_url: null, needs_login: true, install_command: 'npm install -g @google/gemini-cli', login_command: 'gemini' },
  { id: 'antigravity', label: 'Google AI plan', description: 'Your Google AI Pro or Ultra plan, through the Antigravity CLI. New and not yet proven: it works in its own sandbox, without Maeve\'s tools or approval cards.', needs_key: false, needs_url: false, key_url: null, needs_login: true, install_command: 'brew install --cask antigravity-cli', login_command: 'agy' },
  { id: 'anthropic', label: 'Anthropic API key', description: 'Claude models, billed to your API key.', needs_key: true, needs_url: false, key_url: 'https://console.anthropic.com/settings/keys' },
  { id: 'openrouter', label: 'OpenRouter', description: 'One key for Gemini, GPT, Grok, Claude and hundreds more.', needs_key: true, needs_url: false, key_url: 'https://openrouter.ai/settings/keys' },
  { id: 'custom', label: 'Custom endpoint', description: 'Any Anthropic-compatible URL: LiteLLM, a company gateway, a local model server.', needs_key: false, needs_url: true, key_url: null },
];
/** Keychain item name of the provider key (never in the secrets table: the agent cannot ask for it). */
export const PROVIDER_KEY = 'MODEL_PROVIDER_KEY';
const OPENROUTER = 'https://openrouter.ai/api';

type P = Pick<Settings, 'provider' | 'provider_base_url' | 'model'>;
const base = (s: P): string | null => (s.provider === 'openrouter' ? OPENROUTER : s.provider === 'custom' ? s.provider_base_url : null);

/** Extra environment for the SDK process. An empty ANTHROPIC_API_KEY stops a gateway token being mixed with a direct login. */
export function providerEnv(s: P, key: string | null): Record<string, string> {
  if (s.provider === 'claude' || s.provider === 'codex' || s.provider === 'gemini' || s.provider === 'antigravity') return {};
  if (s.provider === 'anthropic') return key ? { ANTHROPIC_API_KEY: key } : {};
  const url = base(s);
  if (!url) return {};
  return {
    ANTHROPIC_BASE_URL: url, ANTHROPIC_AUTH_TOKEN: key ?? 'none', ANTHROPIC_API_KEY: '',
    // background helpers (titles, summaries) would otherwise ask the endpoint for a Claude model it may not have
    ...(s.model ? { ANTHROPIC_DEFAULT_HAIKU_MODEL: s.model, ANTHROPIC_SMALL_FAST_MODEL: s.model } : {}),
  };
}

export function checkProvider(provider: ProviderId, baseUrl: string | null, hasKey: boolean): void {
  const p = PROVIDERS.find((x) => x.id === provider)!;
  if (p.needs_login) {
    const l = logins()[provider]!;
    if (!l.installed) throw apiError('invalid_request', `Install it first: ${p.install_command}`, { field: 'provider' });
    if (!l.logged_in) throw apiError('invalid_request', `Sign in to your ${p.label} first`, { field: 'provider' });
  }
  if (p.needs_key && !hasKey) throw apiError('invalid_request', `${p.label} needs a key`, { field: 'key' });
  if (p.needs_url && !/^https?:\/\/[^\s/]+/.test(baseUrl ?? '')) throw apiError('invalid_request', 'Enter the endpoint URL (https://…)', { field: 'base_url' });
}

export type ModelRow = (typeof MODELS)[number] | { id: string; label: string; description: string; default: boolean };
const DAY = 24 * 3600_000;
const cache = new Map<string, { at: number; items: ModelRow[] }>();
export const forgetModels = (): void => cache.clear();

/** The provider's own model list, fetched at most once a day; the built-in list when it cannot be fetched. */
export async function listModels(s: P, key: string | null, fetcher: typeof fetch = fetch, now = Date.now()): Promise<ModelRow[]> {
  if (s.provider === 'codex') return codexModels();
  if (s.provider === 'gemini' || s.provider === 'antigravity') {   // asks the CLI (about a second): once a day
    const hit = cache.get(s.provider);
    if (hit && now - hit.at < DAY) return hit.items;
    const items = s.provider === 'gemini' ? geminiModels() : antigravityModels();
    if (items.length) cache.set(s.provider, { at: now, items });
    return items;
  }
  if (s.provider === 'claude') return MODELS;   // the account's models come with the SDK (http.ts asks the live session first)
  const id = `${s.provider}|${base(s) ?? ''}`;
  const hit = cache.get(id);
  if (hit && now - hit.at < DAY) return hit.items;
  try {
    const url = s.provider === 'anthropic' ? 'https://api.anthropic.com/v1/models?limit=100' : `${base(s)!.replace(/\/+$/, '')}/v1/models`;
    const headers: Record<string, string> = s.provider === 'anthropic'
      ? { 'x-api-key': key ?? '', 'anthropic-version': '2023-06-01' } : key ? { authorization: `Bearer ${key}` } : {};
    const r = await fetcher(url, { headers, signal: AbortSignal.timeout(8000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const data = ((await r.json()) as { data?: Record<string, unknown>[] }).data ?? [];
    const items = data
      .filter((m) => typeof m.id === 'string' && (!Array.isArray(m.supported_parameters) || m.supported_parameters.includes('tools')))   // an agent needs tool calls
      .map((m) => ({ id: m.id as string, label: String(m.display_name ?? m.name ?? m.id), description: String(m.description ?? '').split('\n')[0]!.slice(0, 90), default: false }));
    if (!items.length) throw new Error('empty list');
    cache.set(id, { at: now, items });
    return items;
  } catch (e) {
    console.warn('[providers] model list:', e instanceof Error ? e.message : e);
    return hit?.items ?? (s.provider === 'anthropic' ? MODELS : []);
  }
}
