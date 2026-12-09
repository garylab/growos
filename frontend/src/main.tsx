import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAppStore } from "./store/app";
import { HoverTooltip } from "./components/ui/hover-tooltip";
import App from "./App";
import "./index.css";

function SessionApp() {
  const token = useAppStore(s => s.token);
  const client = React.useMemo(() => new QueryClient({
    defaultOptions: { queries: { retry: 1, staleTime: 10_000, refetchOnWindowFocus: false } },
  }), [token]);
  return <QueryClientProvider client={client}><BrowserRouter><App /><HoverTooltip /></BrowserRouter></QueryClientProvider>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode><SessionApp /></React.StrictMode>,
);
