import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { useMemo } from "react";
import { useSearchParams } from "react-router";
import { filterProducts, sortProducts, type ProductFilter } from "../../shared/products.ts";
import { productList, type ProductQuery, type ProductRow } from "../../shared/schemas.ts";
import { ALL_PRODUCTS } from "../app-shell.tsx";
import { Sparkline } from "../components/charts.tsx";
import { Button, Empty, IconButton, Loaded, PageHeader, Select, Skeleton, StatusTag, StockBar } from "../components/ui.tsx";
import { useResource } from "../lib/api.ts";
import { chance, count, day, decimal } from "../lib/format.ts";
import { useProductDrawer, useTitle } from "../lib/hooks.ts";

const SIZE = 20;
type Sort = ProductQuery["sort"];
const COLUMNS: { sort: Sort; label: string; numeric?: boolean; hint?: string }[] = [
  { sort: "name", label: "Product" },
  { sort: "risk", label: "Status", hint: "Sort by risk" },
  { sort: "onHand", label: "In stock", numeric: true },
  { sort: "dailyDemand", label: "Per day", numeric: true, hint: "Average forecast demand per day" },
  { sort: "daysOfCover", label: "Days left", numeric: true },
  { sort: "stockoutDate", label: "Runs out", numeric: true },
  { sort: "reorderPoint", label: "Reorder at", numeric: true },
  { sort: "safetyStock", label: "Safety stock", numeric: true },
  { sort: "orderQuantity", label: "To order", numeric: true },
];

export default function InventoryPage() {
  useTitle("Inventory Monitor");
  const products = useResource(ALL_PRODUCTS, productList);
  return (
    <>
      <PageHeader title="Inventory Monitor">Stock, demand and reorder point for every product. Select a row for the full picture.</PageHeader>
      <Loaded resource={products} skeleton={<Skeleton className="h-[36rem]" />}>{(data) => <Monitor rows={data.items} />}</Loaded>
    </>
  );
}

function Monitor({ rows }: { rows: ProductRow[] }) {
  const [params, setParams] = useSearchParams();
  const { open } = useProductDrawer();
  const get = (key: string) => params.get(key) ?? "";
  const set = (changes: Record<string, string>) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (!("page" in changes)) next.delete("page");
      for (const [key, value] of Object.entries(changes)) value ? next.set(key, value) : next.delete(key);
      return next;
    }, { replace: true, preventScrollReset: true });

  const filter: ProductFilter = {
    search: get("search"), category: get("category"), supplier: get("supplier"), status: (get("status") || undefined) as ProductFilter["status"],
    stock: (get("stock") || undefined) as ProductFilter["stock"], segment: get("segment"),
  };
  const sort = (get("sort") || "risk") as Sort;
  const direction = get("direction") === "desc" ? "desc" : "asc";
  const found = useMemo(() => sortProducts(filterProducts(rows, filter), sort, direction), [rows, params]);
  const pages = Math.max(Math.ceil(found.length / SIZE), 1);
  const page = Math.min(Math.max(Number(get("page")) || 1, 1), pages);
  const visible = found.slice((page - 1) * SIZE, page * SIZE);
  const filtered = Object.values(filter).some(Boolean);
  const unique = (key: "category" | "supplier"): [string, string][] => [...new Set(rows.map((r) => r[key]))].sort().map((v) => [v, v]);

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-2" role="search">
        <span className="relative min-w-52 flex-1 basis-60 sm:max-w-xs">
          <Search size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-soft" />
          <input type="search" aria-label="Filter by name, code, category or supplier" placeholder="Name, code or supplier" value={get("search")} onChange={(e) => set({ search: e.target.value })} className="field w-full pl-9" />
        </span>
        <Select aria-label="Status" value={get("status")} onChange={(e) => set({ status: e.target.value })} options={[["", "Any status"], ["at_risk", "At risk"], ["critical", "Critical"], ["reorder", "Reorder"], ["watch", "Watch"], ["healthy", "Healthy"], ["overstocked", "Overstocked"]]} />
        <Select aria-label="Stock level" value={get("stock")} onChange={(e) => set({ stock: e.target.value })} options={[["", "Any stock level"], ["out", "Out of stock"], ["low", "Below reorder point"], ["in", "Above reorder point"]]} />
        <Select aria-label="Category" value={get("category")} onChange={(e) => set({ category: e.target.value })} options={[["", "All categories"], ...unique("category")]} />
        <Select aria-label="Supplier" value={get("supplier")} onChange={(e) => set({ supplier: e.target.value })} options={[["", "All suppliers"], ...unique("supplier")]} />
        {get("segment") && <Button size="sm" onClick={() => set({ segment: "" })}>Class {get("segment")} ×</Button>}
        {filtered && <Button look="ghost" size="sm" onClick={() => set({ search: "", status: "", stock: "", category: "", supplier: "", segment: "" })}>Clear filters</Button>}
      </div>

      {found.length === 0 ? (
        <div className="rounded-xl border border-line bg-surface"><Empty title="No products match these filters">Remove a filter or search for something else.</Empty></div>
      ) : (
        <>
          {/* Narrow screens: a list instead of a sideways-scrolling table */}
          <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface lg:hidden">
            {visible.map((r) => (
              <li key={r.sku}>
                <button type="button" onClick={() => open(r.sku)} className="grid w-full gap-2 px-4 py-3.5 text-left active:bg-raised">
                  <span className="flex items-start justify-between gap-3"><span className="font-medium">{r.name}</span><StatusTag status={r.status} /></span>
                  <StockBar row={r} />
                  <span className="flex justify-between gap-3 text-sm text-soft">
                    <span>{count(r.onHand)} in stock{r.daysOfCover !== null && `, ${count(r.daysOfCover)} days`}</span>
                    <span>{r.orderQuantity ? `Order ${count(r.orderQuantity)}` : `Reorder at ${count(r.reorderPoint)}`}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto rounded-xl border border-line bg-surface lg:block">
            <table className="w-full text-sm">
              <caption className="sr-only">Inventory, {found.length} products</caption>
              <thead>
                <tr className="border-b border-line">
                  {COLUMNS.map((c) => {
                    const on = sort === c.sort;
                    const Icon = !on ? ArrowUpDown : direction === "asc" ? ArrowUp : ArrowDown;
                    return (
                      <th key={c.sort} scope="col" aria-sort={on ? (direction === "asc" ? "ascending" : "descending") : undefined} className={`px-3 py-2 font-medium first:pl-4 ${c.numeric ? "text-right" : "text-left"}`}>
                        <button type="button" title={c.hint} onClick={() => set({ sort: c.sort, direction: on && direction === "asc" ? "desc" : "asc" })} className={`inline-flex h-8 items-center gap-1.5 whitespace-nowrap ${on ? "text-ink" : "text-soft hover:text-ink"} ${c.numeric ? "flex-row-reverse" : ""}`}>
                          {c.label} <Icon size={13} className={on ? "" : "opacity-50"} aria-hidden="true" />
                        </button>
                      </th>
                    );
                  })}
                  <th scope="col" className="px-3 text-left font-medium text-soft">Last 28 days</th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.sku} onClick={() => open(r.sku)} className="cursor-pointer border-b border-line last:border-0 hover:bg-raised">
                    <td className="max-w-72 py-2.5 pr-3 pl-4">
                      <button type="button" onClick={(e) => (e.stopPropagation(), open(r.sku))} className="block max-w-full truncate text-left font-medium hover:underline">{r.name}</button>
                      <span className="block truncate text-[0.8125rem] text-soft"><span className="num">{r.sku}</span> {r.category}</span>
                    </td>
                    <td className="px-3"><StatusTag status={r.status} />{r.stockoutProbability >= 0.05 && <span className="block text-[0.8125rem] text-soft">{chance(r.stockoutProbability)} risk</span>}</td>
                    <td className="w-36 px-3 text-right"><span className="num">{count(r.onHand)}</span><StockBar row={r} className="mt-1.5" /></td>
                    <td className="num px-3 text-right">{decimal(r.dailyDemand)}</td>
                    <td className="num px-3 text-right">{r.daysOfCover === null ? "–" : count(r.daysOfCover)}</td>
                    <td className="num px-3 text-right whitespace-nowrap">{r.stockoutDate ? day(r.stockoutDate) : "–"}</td>
                    <td className="num px-3 text-right">{count(r.reorderPoint)}</td>
                    <td className="num px-3 text-right">{count(r.safetyStock)}</td>
                    <td className={`num px-3 text-right ${r.orderQuantity ? "font-medium" : "text-soft"}`}>{r.orderQuantity ? count(r.orderQuantity) : "–"}</td>
                    <td className="px-3"><Sparkline values={r.spark} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 flex items-center justify-between gap-4 text-sm text-soft">
            <p aria-live="polite">{(page - 1) * SIZE + 1} to {Math.min(page * SIZE, found.length)} of {found.length} products</p>
            <div className="flex items-center gap-1">
              <IconButton label="Previous page" icon={ChevronLeft} disabled={page === 1} onClick={() => set({ page: String(page - 1) })} />
              <span className="num px-1">{page} / {pages}</span>
              <IconButton label="Next page" icon={ChevronRight} disabled={page === pages} onClick={() => set({ page: String(page + 1) })} />
            </div>
          </div>
        </>
      )}
    </>
  );
}
