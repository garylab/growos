import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, PasswordInput } from "@/components/ui/input";
import { EmptyState, ErrorBox, Loading, PageHeader } from "@/components/ui/misc";
import { TimeAgo } from "@/components/ui/time";

interface Me { id: string; email: string; name: string | null; role: string; is_active: boolean; last_login_at: string | null; must_change_password: boolean; created_at: string }

export function ProfilePage() {
  const user = useAppStore((s) => s.user);
  const { data: me, isLoading, error } = useQuery({ queryKey: ["me", user?.id], queryFn: () => api.get<Me>("/auth/me"), enabled: !!user });
  if (!user) return <div><PageHeader title="Profile" /><EmptyState title="System access">Sign in with a personal account to manage your profile and password.</EmptyState></div>;
  if (isLoading) return <Loading />;
  if (error) return <ErrorBox error={error} />;
  if (!me) return null;
  return (
    <div>
      <PageHeader title="Profile" />
      <div className="grid max-w-4xl gap-4">
        <RegistrationCard me={me} />
        <PasswordCard />
      </div>
    </div>
  );
}

function RegistrationCard({ me }: { me: Me }) {
  return (
    <Card>
      <CardHeader><CardTitle>Registration details</CardTitle></CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[8rem_1fr] gap-y-2 text-sm">
          <dt className="text-muted-foreground">Name</dt>
          <dd>{me.name || "—"}</dd>
          <dt className="text-muted-foreground">Email</dt>
          <dd className="truncate" data-tooltip={me.email}>{me.email}</dd>
          <dt className="text-muted-foreground">Status</dt>
          <dd>{me.is_active ? "Active" : <span className="text-red-600 dark:text-red-400">Disabled</span>}</dd>
          <dt className="text-muted-foreground">Last signed in</dt>
          <dd><TimeAgo value={me.last_login_at} fallback="never" /></dd>
          <dt className="text-muted-foreground">Registered</dt>
          <dd><time dateTime={me.created_at}>{new Date(me.created_at).toLocaleDateString()}</time></dd>
        </dl>
      </CardContent>
    </Card>
  );
}

function PasswordCard() {
  const setUser = useAppStore((s) => s.setUser);
  const setToken = useAppStore((s) => s.setToken);
  const [form, setForm] = useState({ current_password: "", new_password: "", confirm: "" });
  const [error, setError] = useState<string | null>(null);
  const change = useMutation({
    mutationFn: async () => {
      if (form.new_password !== form.confirm) throw new Error("The two new passwords do not match");
      await api.post("/auth/password", { current_password: form.current_password, new_password: form.new_password });
    },
    // The API revokes every session on a password change, this one included — so sign out rather than 401 next call.
    onSuccess: () => { setUser(null); setToken(null); },
    onError: (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
  });
  return (
    <Card>
      <CardHeader><CardTitle info="Changing your password signs out every device, including this one.">Change password</CardTitle></CardHeader>
      <CardContent>
        <form className="grid gap-3 md:grid-cols-3" onSubmit={(e) => { e.preventDefault(); setError(null); change.mutate(); }}>
          <Field label="Current password"><PasswordInput autoComplete="current-password" required value={form.current_password} onChange={(e) => setForm({ ...form, current_password: e.target.value })} /></Field>
          <Field label="New password" help="At least 8 characters."><PasswordInput autoComplete="new-password" required minLength={8} value={form.new_password} onChange={(e) => setForm({ ...form, new_password: e.target.value })} /></Field>
          <Field label="Repeat new password"><PasswordInput autoComplete="new-password" required value={form.confirm} onChange={(e) => setForm({ ...form, confirm: e.target.value })} /></Field>
          <div className="md:col-span-3 space-y-2">
            <ErrorBox error={error} />
            <Button type="submit" disabled={change.isPending}>Save and sign in again</Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
