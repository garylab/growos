import { RowSelection, SelectAllRows, SelectRow } from "@/components/ui/row-selection";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { api, type Member } from "@/lib/api";
import { useAppStore } from "@/store/app";
import { CsvExportButton } from "@/components/ui/csv-export";
import { ArrowRight, Building2, Plus } from "lucide-react";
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
      <PageHeader title="Brands" actions={admin && brands?.length ? <Button onClick={() => navigate("/setup")}><Plus className="h-4 w-4" /> Add brand</Button> : undefined} />
      {!!brands?.length && <div className="flex flex-wrap items-center justify-between gap-2"><label className="inline-flex items-center gap-2 text-xs"><SelectAllRows />Select all</label> <CsvExportButton filename="brands.csv" rows={brands} columns={[
        { key: "name", label: "Brand", value: b => b.brand_name || b.name },
        { key: "description", label: "Description", value: b => b.description },
      ]} actions={manageable.length ? [{
        label: "Delete brands and their data", confirm: true, allowed: b => manageable.includes(b), run: async b => {
          await api.delete(`/brands/${b.id}`);
          await qc.invalidateQueries({ queryKey: ["brands"] });
        },
      }] : []} /></div>}
      <ErrorBox error={error} />
      {!error && !brands?.length ? (
        <EmptyState title="No brands yet" icon={<Building2 className="h-5 w-5" />}>
          <p>{admin ? "Add your first brand to track its growth, websites and visibility." : "Your account administrator can assign you a brand."}</p>
          {admin && <Button className="mt-4" onClick={() => navigate("/setup")}><Plus className="h-4 w-4" /> Add brand</Button>}
        </EmptyState>
      ) : (
        <ul aria-label="Brands" className="divide-y divide-border">
          {brands?.map((brand) => (
            <li key={brand.id} className="flex items-center gap-2"><SelectRow row={brand} label={brand.brand_name || brand.name} />
              <Link to={brandPath(brand.slug)} aria-label={`Open ${brand.brand_name || brand.name}`}
                className="group flex flex-1 items-center gap-4 px-2 py-4 transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
                <BrandLogo brand={brand} />
                <div className="min-w-0 flex-1">
                  <h2 className="break-words text-base font-semibold">{brand.brand_name || brand.name}</h2>
                  {brand.description && <p className="mt-1 line-clamp-2 break-words text-sm text-muted-foreground">{brand.description}</p>}
                </div>
                <ArrowRight aria-hidden="true" className="h-4 w-4 shrink-0 text-muted-foreground group-hover:text-primary" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div></RowSelection>
  );
}
