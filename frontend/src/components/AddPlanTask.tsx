import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@/components/ui/dialog";
import { Input, Label, Select, Textarea } from "@/components/ui/input";
import { ErrorBox } from "@/components/ui/misc";

export function AddPlanTask({ pid, onCreated }: { pid: string; onCreated: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const add = useMutation({
    mutationFn: (task: { title: string; category: string; description: string; target_urls: string[]; target_keywords: string[] }) =>
      api.post<{ id: string }>(`/brands/${pid}/plan/items`, task),
    onSuccess: async (item) => {
      await qc.invalidateQueries({ queryKey: ["plan", pid] });
      setOpen(false);
      onCreated(item.id);
    },
  });

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const read = (name: string) => String(data.get(name) ?? "").trim();
    const lines = (name: string) => [...new Set(read(name).split("\n").map(v => v.trim()).filter(Boolean))];
    const title = read("title");
    if (!title) {
      const input = e.currentTarget.elements.namedItem("title") as HTMLInputElement;
      input.setCustomValidity("Enter a task title.");
      input.reportValidity();
      return;
    }
    add.mutate({ title, category: read("category"), description: read("description"), target_urls: lines("urls"), target_keywords: lines("keywords") });
  }

  return (
    <Dialog open={open} onOpenChange={next => { if (!add.isPending) { add.reset(); setOpen(next); } }}>
      <DialogTrigger asChild><Button size="sm"><Plus className="h-4 w-4" /> Add task</Button></DialogTrigger>
      <DialogContent title="Add a task" className="max-w-lg">
        <form className="space-y-3" onSubmit={submit}>
          <div><Label htmlFor="plan-task-title">Title</Label>
            <Input id="plan-task-title" name="title" required maxLength={300} onChange={e => e.target.setCustomValidity("")} /></div>
          <div><Label htmlFor="plan-task-description">Description (optional)</Label>
            <Textarea id="plan-task-description" name="description" rows={2} /></div>
          <div><Label htmlFor="plan-task-category">Category</Label>
            <Select id="plan-task-category" name="category" defaultValue="general">
              <option value="general">General</option>
              <option value="ai_visibility">AI visibility</option>
              <option value="backlinks">Backlinks</option>
              <option value="brand">Brand</option>
              <option value="business">Business</option>
              <option value="community">Community</option>
              <option value="competitors">Competitors</option>
              <option value="content">Content</option>
              <option value="conversion">Conversion</option>
              <option value="website">Website</option>
            </Select></div>
          <p id="plan-task-target-help" className="text-sm text-muted-foreground">Add a page or search query for automatic measurement after completion. Leave both fields empty to record the result yourself.</p>
          <div><Label htmlFor="plan-task-urls">Target URLs (one per line)</Label>
            <Textarea id="plan-task-urls" name="urls" rows={2} aria-describedby="plan-task-target-help" placeholder="https://example.com/page" /></div>
          <div><Label htmlFor="plan-task-keywords">Target search queries (one per line)</Label>
            <Textarea id="plan-task-keywords" name="keywords" rows={2} /></div>
          <ErrorBox error={add.error} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" disabled={add.isPending} onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" disabled={add.isPending}>{add.isPending ? "Adding…" : "Create task"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
