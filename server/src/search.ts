// search.ts — PROTOCOL §3.18 / SPEC §4.21: FTS5 over messages (db.searchMessages, `**` snippets), case-insensitive substring over thread,
// artifact and goal titles, memory-file line snippets, and the last 5 viewed threads for the ⌘K palette.
import { readFileSync } from 'node:fs';
import { wsPath } from './config.ts';
import type { Ctx, Search } from './ctx.ts';
import { searchMessages } from './db.ts';
import { MEMORY_FILES } from './protocol.ts';
import type { SearchResponse, SearchScope } from './protocol.ts';

const escapeLike = (q: string): string => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

export function createSearch(ctx: Ctx): Search {
  const db = ctx.db;
  return {
    search(q: string, scope: SearchScope, limit: number): SearchResponse {
      const want = (s: Exclude<SearchScope, 'all'>): boolean => scope === 'all' || scope === s;
      const like = escapeLike(q);
      const agentName = ctx.settings.get().agent_name;
      const mainMatches = agentName.toLowerCase().includes(q.toLowerCase()) ? 1 : 0;
      const threads = want('threads')
        ? db.query<{ id: string; title: string }, [string, number, number]>(
            "SELECT id, title FROM threads WHERE hidden = 0 AND (title LIKE ? ESCAPE '\\' OR (id = 'main' AND ? = 1)) ORDER BY (id = 'main') DESC, last_message_at DESC LIMIT ?",
          ).all(like, mainMatches, limit).map((t) => ({ id: t.id, title: t.id === 'main' ? agentName : t.title }))
        : [];
      const artifacts = want('artifacts')
        ? db.query<{ id: string; title: string }, [string, string, number]>("SELECT id, title FROM artifacts WHERE deleted_at IS NULL AND (title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\') ORDER BY pinned DESC, updated_at DESC LIMIT ?").all(like, like, limit)
        : [];
      const goals = want('goals')
        ? db.query<{ id: string; title: string }, [string, number]>("SELECT id, title FROM goals WHERE status <> 'archived' AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT ?").all(like, limit)
        : [];
      const memory: SearchResponse['memory'] = [];
      if (scope === 'all') {
        const needle = q.toLowerCase();
        for (const name of MEMORY_FILES) {
          let body = '';
          try { body = readFileSync(wsPath('memory', `${name}.md`), 'utf8'); } catch { continue; }
          for (const line of body.split('\n')) {
            if (line.toLowerCase().includes(needle)) { memory.push({ name, snippet: line.trim().slice(0, 200) }); if (memory.length >= limit) break; }
          }
          if (memory.length >= limit) break;
        }
      }
      return {
        messages: want('messages') ? searchMessages(db, q, limit).map((m) => (m.thread_id === 'main' ? { ...m, thread_title: agentName } : m)) : [],
        threads, artifacts, goals, memory,
        recent_threads: db.query<{ id: string; title: string }, []>('SELECT id, title FROM threads WHERE hidden = 0 AND last_viewed_at IS NOT NULL ORDER BY last_viewed_at DESC LIMIT 5').all()
          .map((t) => ({ id: t.id, title: t.id === 'main' ? agentName : t.title })),
      };
    },
  };
}
