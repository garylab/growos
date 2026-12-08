import { AnalystCard } from "@/components/AnalystCard";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input, Label } from "@/components/ui/input";
import { ErrorBox, Loading, PageHeader } from "@/components/ui/misc";

interface Settings { display_name: string }

export function AccountPage() {
  const accountId = useAppStore(s => s.accountId);
  const user = useAppStore(s => s.user);
  const canEdit = !user || user.role === "admin";
  const queryClient = useQueryClient();
  const key = ["account-settings", user?.id, accountId];
  const settings = useQuery({ queryKey: key, queryFn: () => api.get<Settings>("/account") });
  const [draft, setDraft] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (display_name: string) => api.patch<Settings>("/account", { display_name }),
    onSuccess: data => {
      queryClient.setQueryData(key, data);
      setDraft(null);
      return queryClient.invalidateQueries({ queryKey: ["accounts"] });
    },
  });
  const value = draft ?? settings.data?.display_name ?? "";
  return <div>
    <PageHeader title="Account" />
    {settings.isLoading && <Loading />}
    <ErrorBox error={settings.error} />
    {settings.data && <Card className="max-w-xl"><CardContent className="pt-5">
      <form className="space-y-3" onSubmit={e => {
        e.preventDefault();
        if (canEdit && value.trim()) save.mutate(value.trim());
      }}>
        <Label htmlFor="account-display-name">Account display name</Label>
        <Input id="account-display-name" value={value} maxLength={200} required
          readOnly={!canEdit} disabled={save.isPending} onChange={e => setDraft(e.target.value)} />
        <ErrorBox error={save.error} />
        {canEdit && <div className="flex items-center gap-2">
          <Button type="submit" disabled={save.isPending || !value.trim() || value.trim() === settings.data.display_name}>Save</Button>
          {save.isSuccess && draft === null && <span role="status" className="text-sm text-muted-foreground">Saved</span>}
        </div>}
      </form>
    </CardContent></Card>}
    {canEdit && <div className="mt-6 max-w-xl"><AnalystCard /></div>}
  </div>;
}
