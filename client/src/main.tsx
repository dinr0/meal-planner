import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { getDeviceId } from "./device";
import "./theme.css";

// Generate this install's anonymous device ID on first launch (stored in
// localStorage; sent as X-Device-Id on every /actions call — see
// ARCHITECTURE.md §9). Called here so the ID exists before any query
// fires, even if api.ts is somehow reached first.
getDeviceId();

const queryClient = new QueryClient();

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// Keep BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div: the styles select on
// `.hatch-space-root[data-hatch-space-root]` for mobile safe-area insets,
// correct viewport sizing, and hosting header/chrome offsets.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <div className="hatch-space-root" data-hatch-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
