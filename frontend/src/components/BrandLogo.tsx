import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Member, type Brand } from "@/lib/api";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/store/app";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorBox } from "@/components/ui/misc";

export const LOGO_ACCEPT = "image/png,image/jpeg,image/webp";
export const LOGO_HELP = "PNG, JPG or WebP, up to 2 MB.";

function useObjectUrl(blob?: Blob | null) {
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    setImage({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);
  return image?.blob === blob ? image?.url : undefined;
}

export function BrandLogo({ brand, className }: { brand: Pick<Brand, "id" | "brand_name" | "name" | "logo_version">; className?: string }) {
  const token = useAppStore((s) => s.token);
  const { data } = useQuery({
    queryKey: ["brand-logo", brand.id, brand.logo_version, token],
    queryFn: () => api.blob(`/brands/${brand.id}/logo?v=${brand.logo_version}`),
    enabled: !!brand.logo_version, staleTime: Infinity, retry: false,
  });
  const url = useObjectUrl(data);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const name = brand.brand_name || brand.name;
  return <span className={cn("flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-primary/10 text-lg font-semibold text-primary", className)}>
    {url && url !== failedUrl ? <img src={url} alt={`${name} logo`} className="h-full w-full object-contain" onError={() => setFailedUrl(url)} /> : name.slice(0, 1).toUpperCase()}
  </span>;
}

export function LogoFileInput({ onChange, disabled, value }: { onChange: (file: File | null) => void; disabled?: boolean; value?: File | null }) {
  const [error, setError] = useState<string | null>(null);
  const preview = useObjectUrl(value);
  return <div className="space-y-2">
    {preview && <img src={preview} alt="Logo preview" className="h-16 w-16 rounded-lg border object-contain" />}
    <Input aria-label="Brand logo" type="file" accept={LOGO_ACCEPT} disabled={disabled} onChange={(event) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file) return;
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type) || file.size > 2 * 1024 * 1024 || !file.size) {
        setError(`Choose a valid image. ${LOGO_HELP}`);
        return;
      }
      setError(null);
      onChange(file);
    }} />
    <p className="text-xs text-muted-foreground">{LOGO_HELP}</p>
    {value && <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => { setError(null); onChange(null); }}>Remove selected logo</Button>}
    <ErrorBox error={error} />
  </div>;
}

export async function uploadBrandLogo(brandId: string, file: File): Promise<Brand> {
  const body = new FormData();
  body.append("file", file);
  return api.put<Brand>(`/brands/${brandId}/logo`, body);
}

export function BrandLogoEditor({ brand }: { brand: Brand }) {
  const qc = useQueryClient();
  const user = useAppStore((s) => s.user);
  const isAdmin = !user || user.role === "admin";
  const { data: members, error: memberError } = useQuery({
    queryKey: ["members", brand.id], queryFn: () => api.get<Member[]>(`/brands/${brand.id}/members`), enabled: !isAdmin,
  });
  const role = members?.find((member) => member.user_id === user?.id)?.role;
  const canEdit = isAdmin || role === "owner" || role === "editor";
  const save = useMutation({
    mutationFn: (file: File | null) => file ? uploadBrandLogo(brand.id, file) : api.delete<Brand>(`/brands/${brand.id}/logo`),
    onSuccess: async (updated) => {
      qc.setQueryData(["brand", brand.id], updated);
      await qc.invalidateQueries({ queryKey: ["brands"] });
      qc.removeQueries({ queryKey: ["brand-logo", brand.id], type: "inactive" });
    },
  });
  return <div className="space-y-3">
    <div className="flex items-center gap-3">
      <BrandLogo brand={brand} className="h-16 w-16" />
      {canEdit && brand.logo_version && <Button type="button" variant="ghost" size="sm" disabled={save.isPending} onClick={() => save.mutate(null)}>Remove logo</Button>}
    </div>
    {canEdit && <LogoFileInput disabled={save.isPending} onChange={(file) => { if (file) save.mutate(file); }} />}
    {role === "viewer" && <p className="text-xs text-muted-foreground">Your role for this brand is read-only.</p>}
    <div role="status" className="text-xs text-muted-foreground">{save.isPending ? "Saving logo…" : save.isSuccess ? "Logo saved" : null}</div>
    <ErrorBox error={save.error || memberError} />
  </div>;
}
