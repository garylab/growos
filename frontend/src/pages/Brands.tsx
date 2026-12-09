import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { api, type Member } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { CsvExportButton } from "@/components/ui/csv-export";
import { Building2, Plus, Settings } from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import { brandPath, useBrands } from "@/hooks/useBrand";
import { Button } from "@/components/ui/button";
import { BrandLogo } from "@/components/BrandLogo";
import { EmptyState, ErrorBox, Loading, PageHeader } from "@/components/ui/misc";

export function BrandsPage() {
  const { data: brands, isLoading, error } = useBrands();
  const navigate = useNavigate();
  const user = useAppStore(s => s.user);
  const qc = useQueryClient();
  const admin = !user || user.role === "admin";
  const memberships = useQueries({ queries: (admin ? [] : brands ?? []).map(b => ({
    queryKey: ["members", b.id], queryFn: () => api.get<Member[]>(`/brands/${b.id}/members`),
  })) });
  const manageable = (brands ?? []).filter((_, i) => admin || memberships[i]?.data?.some(m => m.user_id === user?.id && m.role === "owner"));
  if (isLoading) return <Loading />;
  return (
    <RowSelection rows={brands ?? []} rowKey={r => r.id}><div>
      <PageHeader title="Brands" actions={admin && brands?.length ? <Button onClick={() => navigate("/setup")}><Plus className="h-4 w-4" /> Add</Button> : undefined} />
      {!!brands?.length && <div className="flex flex-wrap items-center justify-between gap-2"><label className="inline-flex items-center gap-2 text-xs"><SelectAllRows />Select all</label> <CsvExportButton filename="brands.csv" rows={brands} columns={[
        { key: "name", label: "Brand", value: b => b.brand_name || b.name },
        { key: "website_url", label: "Website", value: b => b.website_url },
      ]} actions={manageable.length ? [{
        label: "Delete brands and their data", confirm: true, allowed: b => manageable.includes(b), run: async b => {
          await api.delete(`/brands/${b.id}`);
          await qc.invalidateQueries({ queryKey: ["brands"] });
        },
      }] : []} /></div>}
      <ErrorBox error={error} />
      {!error && !brands?.length ? (
        <EmptyState title="No brands yet" icon={<Building2 className="h-5 w-5" />}>
          {!admin && <p>Ask your account administrator for access.</p>}
          {admin && <Button className="mt-4" onClick={() => navigate("/setup")}><Plus className="h-4 w-4" /> Add</Button>}
        </EmptyState>
      ) : (
        <ul aria-label="Brands" className="divide-y divide-border">
          {brands?.map((brand) => (
            <li key={brand.id} className="group flex items-center"><SelectRow row={brand} label={brand.brand_name || brand.name} />
              <Link to={brandPath(brand.slug)} aria-label={`Open ${brand.brand_name || brand.name}`}
                className="flex min-w-0 flex-1 items-center gap-2 pl-2 py-4 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring sm:gap-4">
                <BrandLogo brand={brand} />
                <h2 className="min-w-0 break-words text-base font-semibold">{brand.brand_name || brand.name}</h2>
                {brand.website_url && <span className="max-w-[45%] break-all text-sm font-extralight text-muted-foreground/80 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">{new URL(brand.website_url).hostname}</span>}
              </Link>
              {manageable.includes(brand) && <Link to={brandPath(brand.slug, "/settings")} data-tooltip={`Settings for ${brand.brand_name || brand.name}`}
                aria-label={`Settings for ${brand.brand_name || brand.name}`}
                className="ml-auto shrink-0 rounded-md p-2 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
                <Settings aria-hidden="true" className="h-4 w-4" />
              </Link>}
            </li>
          ))}
        </ul>
      )}
    </div></RowSelection>
  );
}
