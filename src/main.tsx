import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { createBrowserRouter, Link, RouterProvider, useRouteError } from "react-router";
import "./styles.css";
import { Loader, Wordmark } from "./components/brand.tsx";
import { buttonClass, Toaster } from "./components/ui.tsx";

const Landing = lazy(() => import("./landing/landing.tsx"));
const AppShell = lazy(() => import("./app-shell.tsx"));
const pages = {
  overview: lazy(() => import("./pages/overview.tsx")),
  inventory: lazy(() => import("./pages/inventory.tsx")),
  forecast: lazy(() => import("./pages/forecast.tsx")),
  reorder: lazy(() => import("./pages/reorder.tsx")),
  segments: lazy(() => import("./pages/segments.tsx")),
  assistant: lazy(() => import("./pages/assistant.tsx")),
  models: lazy(() => import("./pages/models.tsx")),
  data: lazy(() => import("./pages/data.tsx")),
  settings: lazy(() => import("./pages/settings.tsx")),
  print: lazy(() => import("./pages/print-order.tsx")),
};

// A tab left open across a release asks for files that no longer exist. Loading the page again gets the new ones.
addEventListener("vite:preloadError", (event) => {
  const last = Number(sessionStorage.getItem("reloaded-at"));
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem("reloaded-at", String(Date.now()));
  event.preventDefault();
  location.reload();
});

function Problem({ title, text }: { title: string; text: string }) {
  return (
    <main className="mx-auto grid min-h-dvh max-w-lg content-center justify-items-start gap-4 p-6">
      <Wordmark />
      <h1 className="mt-6 text-3xl">{title}</h1>
      <p className="text-soft">{text}</p>
      <div className="flex gap-2"><Link to="/app" className={buttonClass("primary")}>Open the dashboard</Link><Link to="/" className={buttonClass()}>Go to the home page</Link></div>
    </main>
  );
}
const NotFound = () => <Problem title="This page does not exist" text="The address may be mistyped, or the page may have moved." />;
function Crash() {
  console.error(useRouteError());
  return <Problem title="This page stopped working" text="Reload it to try again. Your saved decisions are not affected." />;
}

const full = (node: React.ReactNode) => <Suspense fallback={<div className="grid min-h-dvh place-items-center"><Loader /></div>}>{node}</Suspense>;
const router = createBrowserRouter([
  { path: "/", element: full(<Landing />), errorElement: <Crash /> },
  {
    path: "/app", element: full(<AppShell />), errorElement: <Crash />,
    children: [
      { index: true, element: <pages.overview /> },
      ...(["inventory", "forecast", "reorder", "segments", "assistant", "models", "data", "settings"] as const).map((name) => {
        const Page = pages[name];
        return { path: name, element: <Page /> };
      }),
      { path: "*", element: <NotFound /> },
    ],
  },
  { path: "/print/:id", element: full(<pages.print />), errorElement: <Crash /> },
  { path: "*", element: <NotFound /> },
]);

createRoot(document.getElementById("root")!).render(<StrictMode><RouterProvider router={router} /><Toaster /></StrictMode>);
