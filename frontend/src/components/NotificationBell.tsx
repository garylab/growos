import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Bell } from "lucide-react";
import { api } from "@/lib/api";
import { useAppStore } from "@/store/app";

export function NotificationBell({ onNavigate }: { onNavigate?: () => void }) {
  const user = useAppStore(s => s.user);
  const { data } = useQuery({
    queryKey: ["notifications", user?.id, "badge"],
    queryFn: () => api.get<{ unread: number }>("/notifications?limit=0"),
    enabled: !!user,
    refetchInterval: 60000,
  });
  if (!user) return null;
  const unread = data?.unread ?? 0;
  return (
    <Link to="/account/notifications" onClick={onNavigate} data-tooltip="Notifications"
      aria-label={unread ? `Notifications (${unread} unread)` : "Notifications"}
      className="relative inline-flex rounded-md p-1.5 hover:bg-slate-100 dark:hover:bg-slate-800">
      <Bell className="h-4 w-4" />
      {unread > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-500 px-1 text-[10px] font-semibold text-white">{unread > 9 ? "9+" : unread}</span>}
    </Link>
  );
}
