import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig((ctx) => {
	switch (ctx.mode) {
		case "staging": {
			return {
				worker: {
					name: "learn-mcp-step-19-staging",
					compatibilityDate: "2026-12-12",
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
							deadLetterQueue: "learn-mcp-step-19-staging-order-imports-dlq",
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxConcurrency: 2,
							maxRetries: 3,
							name: "learn-mcp-step-19-staging-order-imports",
							retryDelay: 30,
						}),
						triggers.queue({
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxRetries: 3,
							name: "learn-mcp-step-19-staging-order-imports-dlq",
							retryDelay: 60,
						}),
						triggers.queue({
							deadLetterQueue: "learn-mcp-step-19-staging-events-dlq",
							maxBatchSize: 10,
							maxBatchTimeout: 2,
							maxConcurrency: 2,
							maxRetries: 3,
							name: "learn-mcp-step-19-staging-events",
							retryDelay: 30,
						}),
						triggers.queue({
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxRetries: 3,
							name: "learn-mcp-step-19-staging-events-dlq",
							retryDelay: 60,
						}),
					],
					env: {
						BETTER_AUTH_SECRET: bindings.secret(),
						CONFIRM_STATE_KEY: bindings.secret(),
						BETTER_AUTH_URL: bindings.text("https://learn-mcp-step-19-staging.daniyal-fde3.workers.dev"),
						AUTH_DB: bindings.d1({
							name: "learn-mcp-step-19-staging-auth",
							id: process.env.STEP19_STAGING_AUTH_DB_ID ?? "unconfigured-STAGING_AUTH_DB",
						}),
						HYPERDRIVE: bindings.hyperdrive({
							id: process.env.STEP19_STAGING_HYPERDRIVE_ID ?? "unconfigured-STAGING_HYPERDRIVE",
						}),
						HYPERDRIVE_TENANT_ENTERPRISE: bindings.hyperdrive({
							id: process.env.STEP19_STAGING_HYPERDRIVE_TENANT_ENTERPRISE_ID ?? "unconfigured-STAGING_HYPERDRIVE_TENANT_ENTERPRISE",
						}),
						TENANT_CACHE: bindings.kv({
							id: process.env.STEP19_STAGING_TENANT_CACHE_ID ?? "unconfigured-STAGING_TENANT_CACHE",
						}),
						ORDER_IMPORTS: bindings.queue({
							name: "learn-mcp-step-19-staging-order-imports",
						}),
						EVENTS: bindings.queue({
							name: "learn-mcp-step-19-staging-events",
						}),
						SALES_REPORT: bindings.workflow({
							worker: "learn-mcp-step-19-staging",
							name: "learn-mcp-step-19-staging-sales-report",
							exportName: "SalesReportWorkflow",
						}),
						AI: bindings.ai({}),
						TOOL_CALLS: bindings.rateLimit({
							namespace: "1912",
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
						SalesReportWorkflow: exports.workflow({
							name: "learn-mcp-step-19-staging-sales-report",
						}),
					},
				},
			};
		}
		default: {
			return {
				worker: {
					name: "learn-mcp-step-19",
					compatibilityDate: "2026-12-12",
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
							deadLetterQueue: "learn-mcp-step-19-order-imports-dlq",
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxConcurrency: 2,
							maxRetries: 3,
							name: "learn-mcp-step-19-order-imports",
							retryDelay: 30,
						}),
						triggers.queue({
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxRetries: 3,
							name: "learn-mcp-step-19-order-imports-dlq",
							retryDelay: 60,
						}),
						triggers.queue({
							deadLetterQueue: "learn-mcp-step-19-events-dlq",
							maxBatchSize: 10,
							maxBatchTimeout: 2,
							maxConcurrency: 2,
							maxRetries: 3,
							name: "learn-mcp-step-19-events",
							retryDelay: 30,
						}),
						triggers.queue({
							maxBatchSize: 10,
							maxBatchTimeout: 5,
							maxRetries: 3,
							name: "learn-mcp-step-19-events-dlq",
							retryDelay: 60,
						}),
					],
					env: {
						BETTER_AUTH_SECRET: bindings.secret(),
						CONFIRM_STATE_KEY: bindings.secret(),
						BETTER_AUTH_URL: bindings.text(ctx.mode === "development" ? "http://localhost:8787" : "https://learn-mcp-step-19.daniyal-fde3.workers.dev"),
						AUTH_DB: bindings.d1({
							name: "learn-mcp-step-19-auth",
							id: "61dddaf0-7415-4091-91d5-cfab8099e98b",
						}),
						HYPERDRIVE: bindings.hyperdrive({
							id: "c8d0382e77214ed4a08821d8c65d52d0",
						}),
						HYPERDRIVE_TENANT_ENTERPRISE: bindings.hyperdrive({
							id: "3dc4ef88f8ad4d8b8ac4a8bf7de1afed",
						}),
						TENANT_CACHE: bindings.kv({
							id: "9842c6a9da184823bcea2a013cca01cf",
						}),
						ORDER_IMPORTS: bindings.queue({
							name: "learn-mcp-step-19-order-imports",
						}),
						EVENTS: bindings.queue({
							name: "learn-mcp-step-19-events",
						}),
						SALES_REPORT: bindings.workflow({
							worker: "learn-mcp-step-19",
							name: "learn-mcp-step-19-sales-report",
							exportName: "SalesReportWorkflow",
						}),
						AI: bindings.ai({}),
						TOOL_CALLS: bindings.rateLimit({
							namespace: "1911",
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
						SalesReportWorkflow: exports.workflow({
							name: "learn-mcp-step-19-sales-report",
						}),
					},
				},
			};
		}
	}
});


