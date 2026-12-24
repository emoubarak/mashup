// Framed by a dashboard named in <meta name="hub-origin"> (server setting HUB_ORIGIN): class in-hub, and the
// dashboard's theme (never saved). Without that setting, nothing happens.
(() => {
  const meta = document.querySelector('meta[name="hub-origin"]'), root = document.documentElement;
  if (!meta || window.top === window) return;
  const hubs = meta.content.split(" ");
  root.classList.add("in-hub");
  addEventListener("message", e => {
    if (!hubs.includes(e.origin) || !e.data || e.data.hub !== "theme") return;
    if (e.data.theme === "light" || e.data.theme === "dark") root.dataset.theme = e.data.theme; else delete root.dataset.theme;
  });
  for (const o of hubs) parent.postMessage({ hub: "ready" }, o);
})();
