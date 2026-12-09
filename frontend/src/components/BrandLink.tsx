import { Link, type LinkProps } from "react-router-dom";
import { useBrandPath } from "@/hooks/useBrand";
import { ADMIN_PAGES, useBrandAccess } from "@/hooks/useBrandAccess";

/** Internal links in brand pages always carry the brand from the URL. */
export function BrandLink({ to, ...props }: LinkProps) {
  const path = useBrandPath();
  const { canManage } = useBrandAccess();
  const pathname = typeof to === "string" ? to.split(/[?#]/)[0] : to.pathname;
  if (pathname && ADMIN_PAGES.has(pathname) && !canManage) return <span>{props.children}</span>;
  if (pathname === "/connections" || pathname === "/configurations") return canManage ? <Link to={to} {...props} /> : <span>{props.children}</span>;
  const target = typeof to === "string"
    ? (to.startsWith("/") ? path(to) : to)
    : { ...to, pathname: to.pathname?.startsWith("/") ? path(to.pathname) : to.pathname };
  return <Link to={target} {...props} />;
}
