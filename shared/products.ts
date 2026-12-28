/** Catalogue filtering and sorting, used by the API and by the inventory table. */
import type { ProductQuery, ProductRow } from "./schemas.ts";

export type ProductFilter = Partial<Pick<ProductQuery, "search" | "category" | "supplier" | "status" | "stock" | "segment">>;

export function filterProducts(rows: ProductRow[], f: ProductFilter): ProductRow[] {
  const words = (f.search ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    const text = `${r.sku} ${r.name} ${r.category} ${r.supplier}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) return false;
    if (f.category && r.category !== f.category) return false;
    if (f.supplier && r.supplier !== f.supplier) return false;
    if (f.status === "at_risk" ? r.status === "healthy" : f.status === "overstocked" ? !r.overstocked : f.status && r.status !== f.status) return false;
    if (f.stock === "out" && r.onHand > 0) return false;
    if (f.stock === "low" && (r.onHand === 0 || r.onHand > r.reorderPoint)) return false;
    if (f.stock === "in" && r.onHand <= r.reorderPoint) return false;
    return !f.segment || `${r.abc}${r.xyz}`.includes(f.segment);
  });
}

const RANK = { critical: 0, reorder: 1, watch: 2, healthy: 3 };

export function sortProducts(rows: ProductRow[], sort: ProductQuery["sort"], direction: ProductQuery["direction"]): ProductRow[] {
  const sign = direction === "desc" ? -1 : 1;
  return [...rows].sort((a, b) => {
    if (sort === "risk")
      return sign * (RANK[a.status] - RANK[b.status] || b.stockoutProbability - a.stockoutProbability || b.exposure - a.exposure);
    const x = a[sort];
    const y = b[sort];
    // Missing values go last whichever way the column is sorted.
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1;
    return sign * (typeof x === "string" ? x.localeCompare(y as string) : x - (y as number)) || a.sku.localeCompare(b.sku);
  });
}
