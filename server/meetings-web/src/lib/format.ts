import type { Meeting, Notes } from '@/api';

export const platform = (url: string) => {
  try {
    const h = new URL(url).hostname;
    if (h.includes('meet.google')) return 'Google Meet';
    if (h.includes('zoom')) return 'Zoom';
    if (h.includes('teams')) return 'Teams';
    return h.replace(/^www\./, '');
  } catch { return 'Call'; }
};

export const notesOf = (m: Meeting): Notes | null => m.recap ?? m.notes;

export const failed = (m: Meeting) => m.status === 'ended' && !!m.error && !m.transcript.length;

export function titleOf(m: Meeting) {
  if (m.title) return m.title;
  if (notesOf(m)?.title) return notesOf(m)!.title!;
  const s = notesOf(m)?.summary;
  if (s) {
    const first = s.split(/(?<=[.!?])\s/)[0];
    return first.length > 70 ? first.slice(0, 67).trimEnd() + '…' : first.replace(/\.$/, '');
  }
  return `${platform(m.meetingUrl)} call`;
}

export const fmtDate = (t: number) => {
  const d = new Date(t), now = new Date();
  const day = d.toDateString() === now.toDateString() ? 'Today'
    : new Date(now.getTime() - 864e5).toDateString() === d.toDateString() ? 'Yesterday'
      : d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${day}, ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
};

export const ago = (t: number) => {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return fmtDate(t);
};

export const duration = (m: Meeting) => {
  if (failed(m)) return '';
  const min = Math.max(1, Math.round(((m.endedAt ?? Date.now()) - m.startedAt) / 60000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
};

export const speakers = (m: Meeting) => [...new Set(m.transcript.map((l) => l.speaker).filter((s) => s && s !== 'Unknown'))];

export const initials = (name: string) => name.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase();

const WARM = ['#d97757', '#b8865b', '#7d8b6a', '#6a7f99', '#a07090', '#c4a35a', '#8a6f5e'];
export const tint = (name: string) => WARM[[...name].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % WARM.length];


export const plain = (md: string) => md.replace(/^#{1,6}\s+.*$/m, '').replace(/[#*_`>|-]+/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim();

export const download = (name: string, text: string) => {
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([text], { type: 'text/markdown' })), download: name });
  a.click(); URL.revokeObjectURL(a.href);
};
