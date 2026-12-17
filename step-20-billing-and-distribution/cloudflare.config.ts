import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig((ctx) => {
	switch (ctx.mode) {
		default: {
			return {
				worker: {
					name: "learn-mcp-step-20",
					compatibilityDate: "2026-12-16",
					entrypoint,
					observability: {
						enabled: true,
						logs: {
							enabled: true,
							invocationLogs: true,
							headSamplingRate: 1,
						},
						traces: {
							enabled: true,
							headSamplingRate: 1,
						},
					},
					triggers: [
						triggers.queue({
							deadLetterQueue: "learn-mcp-step-20-order-imports-dlq",
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxConcurrency: 2,
							maxRetries: 3,
							name: "learn-mcp-step-20-order-imports",
							retryDelay: 30,
						}),
						triggers.queue({
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxRetries: 3,
							name: "learn-mcp-step-20-order-imports-dlq",
							retryDelay: 60,
						}),
						triggers.queue({
							deadLetterQueue: "learn-mcp-step-20-events-dlq",
							maxBatchSize: 10,
							maxBatchTimeout: 2,
							maxConcurrency: 2,
							maxRetries: 3,
							name: "learn-mcp-step-20-events",
							retryDelay: 30,
						}),
						triggers.queue({
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxRetries: 3,
							name: "learn-mcp-step-20-events-dlq",
							retryDelay: 60,
						}),
					],
					env: {
						BETTER_AUTH_SECRET: bindings.secret(),
						CONFIRM_STATE_KEY: bindings.secret(),
						// Step 20: Stripe in TEST mode. Both are Worker secrets, set by Daniyal
						// with `npx cf workers secrets update <NAME>` (never in git or chat).
						STRIPE_SECRET_KEY: bindings.secret(),
						STRIPE_WEBHOOK_SECRET: bindings.secret(),
						// The Stripe price ids of the paid plans (not secrets): printed by
						// `npm run stripe:setup`. Empty = upgrades switched off.
						STRIPE_PRICE_PRO: bindings.text("price_1UnNfQRr06yGwVonXAH9aO62"),
						STRIPE_PRICE_TEAM: bindings.text("price_1UnNfSRr06yGwVonwAYmUsz4"),

						BETTER_AUTH_URL: bindings.text(ctx.mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-20.daniyal-fde3.workers.dev"),
						AUTH_DB: bindings.d1({
							name: "learn-mcp-step-20-auth",
							id: "b9e63ad6-f296-421c-95d8-fc7371f7bc56",
						}),
						HYPERDRIVE: bindings.hyperdrive({
							id: "ab2f086059664cc8b10a67a2a74d85ab",
						}),
						HYPERDRIVE_TENANT_ENTERPRISE: bindings.hyperdrive({
							id: "c71da229cae740c89315450073c86b95",
						}),
						TENANT_CACHE: bindings.kv({
							id: "0bc8ddd0a1f54995be8ccbe85ae7a650",
						}),
						ORDER_IMPORTS: bindings.queue({
							name: "learn-mcp-step-20-order-imports",
						}),
						EVENTS: bindings.queue({
							name: "learn-mcp-step-20-events",
						}),
						SALES_REPORT: bindings.workflow({
							worker: "learn-mcp-step-20",
							name: "learn-mcp-step-20-sales-report",
							exportName: "SalesReportWorkflow",
						}),
						AI: bindings.ai({}),
						TOOL_CALLS: bindings.rateLimit({
							namespace: "2011",
							simple: {
								limit: 120,
								period: 60,
							},
						}),
					},
					exports: {
						UserState: exports.durableObject({
							storage: "sqlite",
						}),
						// Step 20: one per company (org:<orgId>), its monthly usage.
						CompanyUsage: exports.durableObject({
							storage: "sqlite",
						}),
						SalesReportWorkflow: exports.workflow({
							name: "learn-mcp-step-20-sales-report",
						}),
					},
				},
			};
		}
	}
});


