// Runs before first paint so the chosen theme never flashes.
try {
  const choice = localStorage.getItem("theme") || "dark";
  const light = choice === "light" || (choice === "system" && matchMedia("(prefers-color-scheme: light)").matches);
  document.documentElement.dataset.theme = light ? "light" : "dark";
} catch {}
