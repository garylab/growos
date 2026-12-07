import { LocaleSelect } from "@/components/LocaleSelect";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { api, type Domain, type Brand } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { useAppStore } from "@/store/app";
import { ErrorBox } from "@/components/ui/misc";
import { brandPath } from "@/hooks/useBrand";
import { LogoFileInput, uploadBrandLogo } from "@/components/BrandLogo";

export function Setup() {
  const [form, setForm] = useState({ brand_name: "", brand_aliases: "", website: "", description: "", default_country: "US", default_language: "en" });
  const [logo, setLogo] = useState<File | null>(null);
  const [createdBrand, setCreatedBrand] = useState<Brand | null>(null);
  const [websiteAdded, setWebsiteAdded] = useState(false);
  const setBrandId = useAppStore((s) => s.setBrandId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: async () => {
      const details = {
        name: form.brand_name, brand_name: form.brand_name, description: form.description || null,
        brand_aliases: form.brand_aliases.split(",").map((s) => s.trim()).filter(Boolean),
        default_country: form.default_country, default_language: form.default_language,
      };
      const p = createdBrand
        ? await api.patch<Brand>(`/brands/${createdBrand.id}`, details)
        : await api.post<Brand>("/brands", details);
      setCreatedBrand(p);
      if (form.website.trim() && !websiteAdded) {
        await api.post<Domain>(`/brands/${p.id}/domains`, { url: form.website.trim(), role: "primary", use_favicon: !logo });
        setWebsiteAdded(true);
      }
      return logo ? uploadBrandLogo(p.id, logo) : p;
    },
    onError: () => qc.invalidateQueries({ queryKey: ["brands"] }),
    onSuccess: async (p) => { await qc.invalidateQueries({ queryKey: ["brands"] }); setBrandId(p.id); navigate(brandPath(p.slug)); },
  });
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value });
  return (
    <div className="mx-auto max-w-lg">
      <Card className="w-full max-w-lg">
        <CardHeader>
          <CardTitle>Create a brand</CardTitle>
          <CardDescription>Track your brand’s websites, competitors, keywords and AI visibility.</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); create.mutate(); }}>
            <Field label="Brand name"><Input required value={form.brand_name} onChange={set("brand_name")} placeholder="Acme Inc" /></Field>
            <Field label="Brand logo (optional)" help="Leave empty to use the website’s favicon."><LogoFileInput value={logo} onChange={setLogo} disabled={create.isPending} /></Field>
            <Field label="Brand aliases (comma separated)" help="Other spellings or product names used to detect mentions."><Input value={form.brand_aliases} onChange={set("brand_aliases")} placeholder="acme.com, Acme Cloud" /></Field>
            <Field label="Website URL"><Input value={form.website} onChange={set("website")} placeholder="https://www.example.com" /></Field>
            <Field label="What does the business do? (used by the AI analyst)"><Textarea value={form.description} onChange={set("description")} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <LocaleSelect kind="country" value={form.default_country} onChange={value => setForm({ ...form, default_country: value })} />
              <LocaleSelect kind="language" value={form.default_language} onChange={value => setForm({ ...form, default_language: value })} />
            </div>
            <ErrorBox error={create.error} />
            {createdBrand && create.isError && <p className="text-sm text-muted-foreground">Your brand is saved. Fix the issue above and finish setup, or return to Brands.</p>}
            <Button type="submit" className="w-full" disabled={create.isPending}>{createdBrand ? "Finish setup" : "Create brand"}</Button>
            <Button type="button" variant="ghost" className="w-full" onClick={() => navigate("/")}>Back to brands</Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
