// Shared code for every widget: connecting to the host, theming, styles and
// small helpers. Only standard MCP Apps APIs (@modelcontextprotocol/ext-apps),
// nothing Claude-only or ChatGPT-only, so the same page works in both.
//
// SECURITY: every value from a tool result (customer names, product names)
// is rendered by React as TEXT. React escapes it, so a name such as
// "<img src=x onerror=alert(1)>" shows as those characters and never runs.
// Never use dangerouslySetInnerHTML or innerHTML in a widget.

import { useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { useApp, useHostStyles, type App } from "@modelcontextprotocol/ext-apps/react";

/** A tool result as the host delivers it (CallToolResult). */
export type ToolResult = {
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
  isError?: boolean;
};

export type WidgetState<T> = {
  app: App | null;
  /** The arguments the model passed to the tool (for example list_orders filters). */
  input: Record<string, unknown> | null;
  /** The tool's structuredContent, once the result arrives. */
  data: T | null;
  /** The tool's own error text (isError), or a connection error. */
  error: string | null;
};

/** The text of a tool result, for showing an error message. */
export function textOf(result: ToolResult): string {
  return (result.content ?? []).map((c) => c.text ?? "").join("\n").trim();
}

/**
 * Connects the widget to the host and listens for the tool's input and result.
 * Handlers are set in onAppCreated, BEFORE the connection starts, so the
 * first tool result is never missed.
 */
export function useWidget<T>(name: string): WidgetState<T> {
  const [input, setInput] = useState<Record<string, unknown> | null>(null);
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { app, error: connectError } = useApp({
    appInfo: { name, version: "1.0.0" },
    capabilities: {},
    onAppCreated: (created) => {
      created.ontoolinput = (params) => setInput((params.arguments ?? {}) as Record<string, unknown>);
      created.ontoolresult = (result) => {
        const r = result as ToolResult;
        if (r.isError || r.structuredContent === undefined) {
          setError(textOf(r) || "The tool returned no data.");
          setData(null);
        } else {
          setError(null);
          setData(r.structuredContent as T);
        }
      };
      created.ontoolcancelled = () => setError("The tool call was cancelled.");
    },
  });
  // Host theme (light or dark), colours and fonts as CSS variables.
  useHostStyles(app, app?.getHostContext());
  return { app, input, data, error: error ?? (connectError ? `Could not connect to the chat app: ${connectError.message}` : null) };
}

/** Mounts a widget's root component into the page. */
export function mount(node: ReactNode): void {
  createRoot(document.getElementById("root")!).render(node);
}

/** Formats a money amount; the sample data is in PKR. */
export function money(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

// Colours come from the host's CSS variables when it sends them, with
// light-dark() fallbacks, so the widget matches the chat in both themes.
export const CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  font-size: 14px;
  color: var(--color-text-primary, light-dark(#1f2328, #e6edf3));
  background: transparent;
}
.wrap { padding: 12px; }
.dashboard { padding: 12px; display: grid; gap: 12px; grid-template-columns: minmax(0, 1fr); }
.dashboard header { display: flex; justify-content: space-between; align-items: baseline; flex-wrap: wrap; }
.dashboard section { border: 1px solid var(--color-border-primary, light-dark(#d7dfe3, #384651)); border-radius: 12px; overflow: auto; }
.dashboard .detail { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.55; margin-top: 8px; }
.metrics { display: grid; gap: 12px; grid-template-columns: repeat(auto-fit, minmax(116px, 1fr)); margin: 0; padding: 16px; background: light-dark(#eff8f5, #102d28); }
.metrics dt { font-size: 12px; color: light-dark(#34665a, #9ed6c4); }
.metrics dd { font-size: clamp(18px, 4vw, 26px); font-weight: 650; margin: 6px 0 0; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
h2 { font-size: 15px; margin: 0 0 4px; }
.muted { color: var(--color-text-secondary, light-dark(#59636e, #9198a1)); font-size: 12px; }
.error { color: var(--color-text-danger, light-dark(#d1242f, #f85149)); padding: 8px 0; }
.ok { color: var(--color-text-success, light-dark(#1a7f37, #3fb950)); padding: 8px 0; }
table { width: 100%; border-collapse: collapse; margin-top: 8px; }
th, td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--color-border-primary, light-dark(#d1d9e0, #3d444d)); }
th { font-size: 12px; color: var(--color-text-secondary, light-dark(#59636e, #9198a1)); font-weight: 600; }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
button {
  font: inherit; cursor: pointer; padding: 6px 12px; border-radius: 6px;
  border: 1px solid var(--color-border-primary, light-dark(#d1d9e0, #3d444d));
  background: var(--color-background-secondary, light-dark(#f6f8fa, #151b23));
  color: inherit;
}
button.primary { background: var(--color-background-inverse, light-dark(#1f2328, #e6edf3)); color: var(--color-text-inverse, light-dark(#ffffff, #0d1117)); border-color: transparent; }
button:disabled { opacity: 0.5; cursor: default; }
select, input {
  font: inherit; padding: 5px 8px; border-radius: 6px; color: inherit;
  border: 1px solid var(--color-border-primary, light-dark(#d1d9e0, #3d444d));
  background: var(--color-background-primary, light-dark(#ffffff, #0d1117));
}
.row { display: flex; gap: 8px; align-items: center; margin-top: 8px; flex-wrap: wrap; }
.bar { fill: var(--color-text-info, light-dark(#0969da, #4493f8)); }
.axis { fill: var(--color-text-secondary, light-dark(#59636e, #9198a1)); font-size: 11px; }
`;

export function Styles() {
  return <style>{CSS}</style>;
}
