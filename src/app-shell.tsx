import {
  Bell, Boxes, ChartSpline, ClipboardCheck, Database, Gauge, Grid3x3, LayoutDashboard, Menu, MessagesSquare, Monitor, Moon, PanelLeftClose, PanelLeftOpen, Search,
  Settings as SettingsIcon, Sun, X, type LucideIcon,
} from "lucide-react";
import { motion } from "motion/react";
import { Suspense, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, Outlet, ScrollRestoration, useLocation, useNavigate } from "react-router";
import { filterProducts } from "../shared/products.ts";
import { draftOrderList, overviewSchema, productList } from "../shared/schemas.ts";
import { Loader, Wordmark } from "./components/brand.tsx";
import { ProductDrawer } from "./components/product-drawer.tsx";
import { IconButton, StatusTag } from "./components/ui.tsx";
import { hasWorkspace, useResource } from "./lib/api.ts";
import { chance, count, fullDay, plural } from "./lib/format.ts";
import { useProductDrawer, useReducedMotion, useTheme } from "./lib/hooks.ts";

export const PAGES: { path: string; label: string; icon: LucideIcon }[] = [
  { path: "/app", label: "Overview", icon: LayoutDashboard },
  { path: "/app/inventory", label: "Inventory Monitor", icon: Boxes },
  { path: "/app/forecast", label: "Demand Forecast", icon: ChartSpline },
  { path: "/app/reorder", label: "Reorder Recommendations", icon: ClipboardCheck },
  { path: "/app/segments", label: "ABC/XYZ Analysis", icon: Grid3x3 },
  { path: "/app/assistant", label: "AI Inventory Assistant", icon: MessagesSquare },
  { path: "/app/models", label: "Model Intelligence", icon: Gauge },
  { path: "/app/data", label: "Data Management", icon: Database },
  { path: "/app/settings", label: "Settings", icon: SettingsIcon },
];
export const ALL_PRODUCTS = "/products?pageSize=200";

function Navigation({ collapsed = false, onNavigate }: { collapsed?: boolean; onNavigate?: () => void }) {
  const reduced = useReducedMotion();
  const group = useId();
  return (
    <nav aria-label="Main">
      <ul className="grid gap-0.5">
        {PAGES.map(({ path, label, icon: Icon }) => (
          <li key={path}>
            <NavLink
              to={path} end={path === "/app"} onClick={onNavigate} title={collapsed ? label : undefined}
              className={({ isActive }) => `relative flex h-10 items-center gap-3 rounded-lg px-3 text-sm transition-colors ${isActive ? "font-semibold text-ink" : "text-soft hover:text-ink"}`}
            >
              {({ isActive }) => (
                <>
                  {isActive && (
                    <motion.span layoutId={`${group}-active`} transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 480, damping: 38 }} className="absolute inset-0 rounded-lg bg-raised shadow-[inset_3px_0_0_var(--accent)]" />
                  )}
                  <Icon size={18} className={`relative shrink-0 ${isActive ? "text-accent-text" : ""}`} aria-hidden="true" />
                  <span className={collapsed ? "sr-only" : "relative truncate"}>{label}</span>
                </>
              )}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

function ProductSearch() {
  const { data } = useResource(ALL_PRODUCTS, productList);
  const { open } = useProductDrawer();
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [index, setIndex] = useState(0);
  const list = useId();
  useEffect(() => {
    const listen = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        input.current?.focus();
      }
    };
    addEventListener("keydown", listen);
    return () => removeEventListener("keydown", listen);
  }, []);
  const results = useMemo(() => {
    const words = text.trim().toLowerCase();
    if (!words) return [];
    return [
      ...PAGES.filter((p) => p.label.toLowerCase().includes(words)).slice(0, 3).map((p) => ({ id: p.path, title: p.label, note: "Page" as ReactNode, go: () => void navigate(p.path) })),
      ...filterProducts(data?.items ?? [], { search: text }).slice(0, 7).map((r) => ({ id: r.sku, title: r.name, note: <StatusTag status={r.status} />, go: () => open(r.sku) })),
    ];
  }, [text, data, navigate, open]);
  const choose = (i: number) => {
    results[i]?.go();
    setText("");
    input.current?.blur();
  };
  const shown = focused && text.trim() !== "";
  return (
    <div className="relative w-full max-w-sm">
      <Search size={16} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-soft" />
      <input
        ref={input} type="search" value={text} placeholder="Search products and pages" aria-label="Search products and pages (Ctrl+K)" role="combobox" aria-expanded={shown} aria-controls={list}
        aria-activedescendant={shown && results[index] ? `${list}-${index}` : undefined} autoComplete="off" className="field w-full pl-9 [&::-webkit-search-cancel-button]:hidden"
        onChange={(e) => {
          setText(e.target.value);
          setIndex(0);
        }}
        onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            setIndex((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + results.length) % Math.max(results.length, 1));
          } else if (e.key === "Enter") choose(index);
          else if (e.key === "Escape") setText("");
        }}
      />
      {shown && (
        <ul id={list} role="listbox" aria-label="Results" className="appear absolute top-full right-0 left-0 z-40 mt-1.5 min-w-72 overflow-hidden rounded-lg border border-line-strong bg-raised py-1 shadow-xl">
          {results.length === 0 && <li className="px-3 py-2 text-sm text-soft">No product or page matches "{text}".</li>}
          {results.map((r, i) => (
            <li
              key={r.id} id={`${list}-${i}`} role="option" aria-selected={i === index} onPointerEnter={() => setIndex(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => choose(i)}
              className={`flex cursor-pointer items-center justify-between gap-3 px-3 py-2 text-sm ${i === index ? "bg-line" : ""}`}
            >
              <span className="truncate">{r.title}</span><span className="shrink-0 text-soft">{r.note}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Notifications() {
  const { data } = useResource("/overview", overviewSchema);
  const orders = useResource(hasWorkspace() ? "/purchase-orders" : null, draftOrderList);
  const { open: openProduct } = useProductDrawer();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => (e instanceof KeyboardEvent ? e.key === "Escape" : !root.current?.contains(e.target as Node)) && setOpen(false);
    addEventListener("pointerdown", away);
    addEventListener("keydown", away);
    return () => {
      removeEventListener("pointerdown", away);
      removeEventListener("keydown", away);
    };
  }, [open]);
  const critical = data?.urgent.filter((r) => r.status === "critical") ?? [];
  const waiting = orders.data?.items.filter((o) => o.status === "draft").length ?? 0;
  const total = critical.length + (waiting ? 1 : 0);
  return (
    <div ref={root} className="relative">
      <IconButton label={`Notifications, ${total} new`} icon={Bell} aria-expanded={open} onClick={() => setOpen(!open)} />
      {total > 0 && <span aria-hidden="true" className="pointer-events-none absolute top-1 right-1 grid h-4 min-w-4 place-items-center rounded-full bg-critical px-1 text-[0.65rem] font-bold text-[#1a0503]">{total}</span>}
      {open && (
        <div className="appear absolute top-full -right-12 z-40 mt-1.5 w-[min(21rem,calc(100vw-2rem))] rounded-lg border border-line-strong bg-raised p-2 shadow-xl sm:right-0">
          {total === 0 && <p className="p-3 text-sm text-soft">Nothing needs your attention.</p>}
          {waiting > 0 && (
            <Link to="/app/reorder?tab=orders" onClick={() => setOpen(false)} className="block rounded-md px-3 py-2 text-sm hover:bg-line">
              <strong className="font-semibold">{plural(waiting, "purchase order draft")}</strong> <span className="text-soft">waiting for your decision</span>
            </Link>
          )}
          {critical.map((r) => (
            <button
              key={r.sku} type="button" className="block w-full rounded-md px-3 py-2 text-left text-sm hover:bg-line"
              onClick={() => {
                setOpen(false);
                openProduct(r.sku);
              }}
            >
              <StatusTag status="critical" />
              <span className="mt-0.5 block font-medium">{r.name}</span>
              <span className="text-soft">{r.onHand === 0 ? "Out of stock" : `${count(r.onHand)} left`}, {chance(r.stockoutProbability)} risk</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function ThemeButton() {
  const [theme, setTheme] = useTheme();
  const next = { dark: "light", light: "system", system: "dark" } as const;
  return <IconButton label={`Theme: ${theme}. Switch to ${next[theme]}`} icon={{ dark: Moon, light: Sun, system: Monitor }[theme]} onClick={() => setTheme(next[theme])} />;
}

export default function AppShell() {
  const { pathname } = useLocation();
  const page = PAGES.find((p) => p.path === pathname);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("sidebar") === "collapsed");
  const [menu, setMenu] = useState(false);
  const { data } = useResource("/overview", overviewSchema);
  useEffect(() => localStorage.setItem("sidebar", collapsed ? "collapsed" : "open"), [collapsed]);
  return (
    <div className="min-h-dvh md:flex">
      <a href="#content" className="sr-only z-50 rounded-lg bg-accent px-4 py-2 text-accent-ink focus:not-sr-only focus:fixed focus:top-2 focus:left-2">Skip to content</a>
      <aside className={`no-print sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-line bg-surface px-3 py-4 transition-[width] duration-300 md:flex ${collapsed ? "w-[4.4rem]" : "w-66"}`}>
        <Link to="/" viewTransition aria-label="Stock-out Predictor home" className="mb-7 flex h-9 items-center overflow-hidden px-2"><Wordmark compact={collapsed} /></Link>
        <Navigation collapsed={collapsed} />
        <div className="mt-auto grid gap-3">
          {!collapsed && data && (
            <p className="px-3 text-[0.8125rem] leading-snug text-soft">
              Shop date <span className="text-ink">{fullDay(data.businessDate)}</span>. Real 2011 sales replayed a day at a time. Stock and suppliers are simulated.
            </p>
          )}
          <IconButton label={collapsed ? "Expand sidebar" : "Collapse sidebar"} icon={collapsed ? PanelLeftOpen : PanelLeftClose} onClick={() => setCollapsed(!collapsed)} />
        </div>
      </aside>

      <div className="min-w-0 flex-1">
        <header className="no-print sticky top-0 z-30 border-b border-line bg-bg/92 backdrop-blur-md">
          <div className="flex h-15 items-center gap-2 px-4 sm:px-7">
            <IconButton label={menu ? "Close menu" : "Open menu"} icon={menu ? X : Menu} aria-expanded={menu} onClick={() => setMenu(!menu)} className="-ml-2 md:hidden" />
            <nav aria-label="Breadcrumb" className="mr-auto hidden min-w-0 lg:block">
              <ol className="flex items-center gap-2 text-sm text-soft">
                <li><Link to="/" viewTransition className="hover:text-ink">Home</Link></li>
                <li aria-hidden="true">/</li>
                {page && page.path !== "/app" && <><li><Link to="/app" className="hover:text-ink">Dashboard</Link></li><li aria-hidden="true">/</li></>}
                <li aria-current="page" className="truncate text-ink">{page?.path === "/app" ? "Dashboard" : (page?.label ?? "Not found")}</li>
              </ol>
            </nav>
            <ProductSearch />
            <Notifications />
            <ThemeButton />
          </div>
          {menu && (
            <div className="appear border-t border-line bg-surface p-3 md:hidden">
              <Navigation onNavigate={() => setMenu(false)} />
              {data && <p className="mt-3 px-3 text-[0.8125rem] text-soft">Shop date {fullDay(data.businessDate)}. Real 2011 sales, simulated stock and suppliers.</p>}
            </div>
          )}
        </header>
        <main id="content" tabIndex={-1} className="mx-auto max-w-[86rem] px-4 pt-7 pb-24 outline-none sm:px-7">
          <Suspense fallback={<Loader />}><div key={pathname} className="appear"><Outlet /></div></Suspense>
        </main>
      </div>
      <ProductDrawer />
      <ScrollRestoration getKey={(at) => at.pathname + at.key} />
    </div>
  );
}
