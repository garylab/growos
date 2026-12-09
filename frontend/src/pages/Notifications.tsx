import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { brandPath, useBrands } from "@/hooks/useBrand";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { Pagination } from "@/components/ui/pagination";
import { TimeAgo } from "@/components/ui/time";
import { cn } from "@/lib/utils";

interface Notification {
  id: string; brand_id: string | null; title: string; body: string | null;
  link: string | null; severity: string; created_at: string; read_at: string | null;
}
interface Feed { total: number; unread: number; items: Notification[] }

const severityBorder: Record<string, string> = {
  info: "border-l-sky-400", success: "border-l-emerald-400", warning: "border-l-amber-400", critical: "border-l-red-500",
};

export function NotificationsPage() {
  const user = useAppStore(s => s.user);
  const { data: brands } = useBrands();
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [size, setSize] = useState(25);
  const offset = (page - 1) * size;
  const { data, error, isLoading } = useQuery({
    queryKey: ["notifications", user?.id, page, size],
    queryFn: () => api.get<Feed>(`/notifications?limit=${size}&offset=${offset}`),
    refetchInterval: 60000,
  });
  const read = useMutation({
    mutationFn: (id: string | null) => api.post(id ? `/notifications/${id}/read` : "/notifications/read-all"),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["notifications", user?.id] }),
  });
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / size));
  useEffect(() => { if (data && page > pages) setPage(pages); }, [data, page, pages]);
  return <>
    <PageHeader title="Notifications" actions={!!data?.unread && <Button variant="outline" size="sm" disabled={read.isPending} onClick={() => read.mutate(null)}>Mark all read</Button>} />
    <ErrorBox error={error || read.error} />
    {isLoading && <Loading />}
    {data && (total === 0 ? <EmptyState title="No notifications yet">Weekly summaries and alerts show up here.</EmptyState> : <>
      <ul className="divide-y rounded-lg border bg-card">
        {data.items.map(n => {
          const brand = brands?.find(b => b.id === n.brand_id);
          const link = brand && n.link && !n.link.startsWith(`/brand/${brand.slug}/`) && /^\/(?:$|overview|plan|seo|geo|brand|competitors|results|actions|jobs|integrations|settings)(?:[/?#]|$)/.test(n.link)
            ? brandPath(brand.slug, n.link) : n.brand_id && !brand ? "/" : n.link;
          return <li key={n.id} className={cn("border-l-2 p-4", severityBorder[n.severity] ?? severityBorder.info)}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className={cn("min-w-0", !n.read_at && "font-semibold")}>
                {link ? <Link className="hover:underline" to={link} onClick={() => { if (!n.read_at) read.mutate(n.id); }}>{n.title}</Link> : n.title}
              </div>
              {!n.read_at && <Button variant="outline" size="sm" disabled={read.isPending} onClick={() => read.mutate(n.id)}>Mark read</Button>}
            </div>
            {n.body && <p className="mt-1 whitespace-pre-line text-sm">{n.body}</p>}
            <div className="mt-2 text-xs text-muted-foreground"><TimeAgo value={n.created_at} /></div>
          </li>;
        })}
      </ul>
      <Pagination label="notifications" state={{ page, pages, size, total, from: offset + 1, to: offset + data.items.length,
        setPage, setSize: value => { setSize(value); setPage(1); } }} />
    </>)}
  </>;
}
