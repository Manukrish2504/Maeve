import * as React from 'react';
import { Menu } from 'lucide-react';
import { useRoute } from '@/api';
import { Sidebar } from '@/components/Sidebar';
import { MaeveLogo } from '@/components/common';
import { MeetingsPage } from '@/pages/MeetingsPage';
import { MeetingPage } from '@/pages/MeetingPage';
import { ArtifactsPage } from '@/pages/ArtifactsPage';
import { ActionsPage } from '@/pages/ActionsPage';
import { AskPage } from '@/pages/AskPage';
import { SharePage } from '@/pages/SharePage';

export default function App() {
  const route = useRoute();
  const [menu, setMenu] = React.useState(false);
  const [path, search] = route.split('?');
  const id = path.match(/^\/m\/([\w-]+)/)?.[1];
  const params = new URLSearchParams(search);
  // Shared document links are public: no sidebar, no dashboard data.
  const token = path.match(/^\/s\/([\w-]+)/)?.[1];
  if (token) return <SharePage token={token} print={params.has('print')} />;
  const page = id ? <MeetingPage key={id} id={id} tab={params.get('tab') ?? 'summary'} doc={params.get('doc') ?? undefined} />
    : path === '/artifacts' ? <ArtifactsPage />
      : path === '/actions' ? <ActionsPage />
        : path === '/ask' ? <AskPage />
          : <MeetingsPage />;

  return (
    <div className="flex min-h-dvh">
      <Sidebar open={menu} onClose={() => setMenu(false)} />
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="sticky top-0 z-20 flex items-center gap-2 border-b bg-background/90 px-4 py-3 backdrop-blur md:hidden">
          <button onClick={() => setMenu(true)} aria-label="Open menu"><Menu className="size-5" /></button>
          <MaeveLogo className="size-5" /><span className="font-serif text-lg">Meetings</span>
        </div>
        <main className="flex min-h-0 flex-1 flex-col">{page}</main>
      </div>
    </div>
  );
}
