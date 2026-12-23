import * as React from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Trash2 } from 'lucide-react';
import { BASE, navigate, type Meeting } from '@/api';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button, type ButtonProps } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { failed, initials, tint } from '@/lib/format';

/** Maeve's face (the mascot from the bot's video tile). `thinking` pulses it. */
export function MaeveLogo({ className, thinking }: { className?: string; thinking?: boolean }) {
  return <img src={`${BASE}/maeve.png`} alt="" aria-hidden="true"
    className={cn('size-6 shrink-0 rounded-full bg-clay-soft object-cover', thinking && 'animate-[live-pulse_1.2s_ease-in-out_infinite]', className)} />;
}

/** Markdown from Maeve or the shared doc. react-markdown never renders raw HTML, so it's safe. */
export function Markdown({ children, className }: { children: string; className?: string }) {
  return (
    <div className={cn('prose-claude', className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: (p) => <a {...p} target="_blank" rel="noreferrer" /> }}>
        {children}
      </ReactMarkdown>
    </div>
  );
}

/** Internal link that uses the client router. */
export function Link({ to, className, children, ...rest }: React.ComponentProps<'a'> & { to: string }) {
  return (
    <a href={BASE + to} className={className} {...rest}
      onClick={(e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); navigate(to); }}>
      {children}
    </a>
  );
}

export function Status({ m, className }: { m: Meeting; className?: string }) {
  const [label, tone] = m.status === 'live' ? ['Live', 'live'] : m.status === 'joining' ? ['Joining…', 'joining']
    : failed(m) ? ["Didn't join", 'failed'] : ['Ended', 'ended'];
  return (
    <span className={cn('inline-flex items-center gap-1.5 text-xs font-medium',
      tone === 'live' ? 'text-clay' : 'text-muted-foreground', className)}>
      <span className={cn('size-1.5 rounded-full',
        tone === 'live' ? 'bg-clay animate-[live-pulse_1.6s_ease-in-out_infinite]' : tone === 'joining' ? 'bg-clay/60 animate-[live-pulse_1s_ease-in-out_infinite]' : 'bg-muted-foreground/40')} />
      {label}
    </span>
  );
}

export function Person({ name, className }: { name: string; className?: string }) {
  return (
    <Avatar className={cn('size-7 ring-2 ring-card', className)} title={name}>
      <AvatarFallback className="text-[10px] font-semibold text-white" style={{ background: tint(name) }}>{initials(name)}</AvatarFallback>
    </Avatar>
  );
}

export function People({ names, max = 4 }: { names: string[]; max?: number }) {
  if (!names.length) return null;
  return (
    <div className="flex -space-x-2 transition-all duration-300 hover:space-x-1">
      {names.slice(0, max).map((n) => <Person key={n} name={n} className="transition-all duration-300 ease-in-out" />)}
      {names.length > max && (
        <Avatar className="size-7 ring-2 ring-card"><AvatarFallback className="text-[10px] font-semibold">+{names.length - max}</AvatarFallback></Avatar>
      )}
    </div>
  );
}

/** Delete in two clicks: the first arms it ("Delete?"), the second within 3s confirms. */
export function ConfirmDelete({ onConfirm, label = 'Delete', confirmLabel = 'Click to confirm', iconOnly, className, size = 'sm', variant = 'ghost' }: {
  onConfirm: () => unknown; label?: string; confirmLabel?: string; iconOnly?: boolean; className?: string;
  size?: ButtonProps['size']; variant?: ButtonProps['variant'];
}) {
  const [armed, setArmed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { if (!armed) return; const t = setTimeout(() => setArmed(false), 3000); return () => clearTimeout(t); }, [armed]);
  return (
    <Button
      type="button" size={iconOnly && !armed ? 'icon' : size} variant={armed ? 'destructive' : variant} disabled={busy}
      aria-label={armed ? confirmLabel : label} title={armed ? confirmLabel : label}
      className={cn(iconOnly && !armed && 'size-8', !armed && 'text-muted-foreground hover:text-destructive', className)}
      onClick={async (e) => {
        e.preventDefault(); e.stopPropagation();
        if (!armed) return setArmed(true);
        setBusy(true);
        try { await onConfirm(); } finally { setBusy(false); setArmed(false); }
      }}
    >
      <Trash2 />
      {(!iconOnly || armed) && <span>{armed ? confirmLabel : label}</span>}
    </Button>
  );
}

export function Empty({ icon, title, children }: { icon: React.ReactNode; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed px-6 py-16 text-center">
      <div className="grid size-12 place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-5">{icon}</div>
      <p className="font-serif text-lg">{title}</p>
      {children && <div className="max-w-sm text-sm text-muted-foreground">{children}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="font-serif text-3xl font-medium tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {children && <div className="flex items-center gap-2">{children}</div>}
    </header>
  );
}
