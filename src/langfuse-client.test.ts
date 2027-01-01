import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { Config } from "./config.js";
import {
	flushClient,
	getLastRuntimeError,
	getRuntime,
	getRuntimeRegistrySizeForTest,
	setRuntimeTimeoutsForTest,
	shutdownClient,
} from "./langfuse-client.js";
import { recordRuntimeError } from "./runtime-diagnostics.js";

const mocks = vi.hoisted(() => {
	const records: Array<Record<string, unknown>> = [];
	let nextId = 0;
	let currentSpan: { id: string; traceId: string } | undefined;

	function observation(
		name: string,
		body: Record<string, unknown>,
		parent?: { id: string; traceId: string },
		traceId = parent?.traceId || `trace-${++nextId}`,
	) {
		const record: Record<string, unknown> = {
			kind: "observation",
			id: `${name}-${++nextId}`,
			name,
			traceId,
			parentObservationId: parent?.id,
			...body,
		};
		records.push(record);
		const raw = {
			id: String(record.id),
			traceId,
			otelSpan: { id: String(record.id), traceId },
			update: vi.fn((update: Record<string, unknown>) => {
				record.lastUpdate = update;
				record.updateCalls = [
					...((record.updateCalls as
						| Array<Record<string, unknown>>
						| undefined) ?? []),
					update,
				];
			}),
			end: vi.fn(() => {
				record.end = record.lastUpdate;
			}),
			setTraceIO: vi.fn(),
			setTraceAsPublic: vi.fn(() => {
				record.setTraceAsPublicCalls =
					Number(record.setTraceAsPublicCalls ?? 0) + 1;
			}),
			startObservation: vi.fn(
				(
					childName: string,
					childBody: Record<string, unknown>,
					_options?: Record<string, unknown>,
				) => observation(childName, childBody, raw, traceId),
			),
		};
		return raw;
	}

	const scoresCreate = vi.fn(
		async (
			_body: Record<string, unknown>,
			_options?: unknown,
		): Promise<{ id: string }> => ({ id: "created-score" }),
	);
	const client = {
		api: {
			scores: { create: scoresCreate },
		},
		score: {
			create: vi.fn(),
			flush: vi.fn(async () => undefined),
			shutdown: vi.fn(async () => undefined),
		},
		flush: vi.fn(async () => undefined),
		shutdown: vi.fn(async () => undefined),
	};
	const LangfuseClient = vi.fn(() => client);
	const LangfuseSpanProcessor = vi.fn((_params?: Record<string, unknown>) => ({
		forceFlush: vi.fn(async () => undefined),
		shutdown: vi.fn(async () => undefined),
	}));
	const tracerProviders: Array<{
		forceFlush: ReturnType<typeof vi.fn>;
		shutdown: ReturnType<typeof vi.fn>;
	}> = [];
	const BasicTracerProvider = vi.fn(() => {
		const provider = {
			forceFlush: vi.fn(async () => undefined),
			shutdown: vi.fn(async () => undefined),
		};
		tracerProviders.push(provider);
		return provider;
	});
	const AsyncLocalStorageContextManager = vi.fn(() => ({
		enable: vi.fn(function (this: unknown) {
			return this;
		}),
		disable: vi.fn(),
	}));
	const context = {
		active: vi.fn(() => (currentSpan ? { span: currentSpan } : {})),
		setGlobalContextManager: vi.fn(() => true),
		with: vi.fn(
			(next: { span?: { id: string; traceId: string } }, fn: () => unknown) => {
				const previous = currentSpan;
				currentSpan = next.span;
				const result = fn();
				if (result && typeof (result as Promise<unknown>).then === "function") {
					return (result as Promise<unknown>).finally(() => {
						currentSpan = previous;
					});
				}
				currentSpan = previous;
				return result;
			},
		),
	};
	const trace = {
		setSpan: vi.fn(
			(_current: unknown, span: { id: string; traceId: string }) => ({
				span,
			}),
		),
		deleteSpan: vi.fn((_current: { span?: unknown }) => ({ span: undefined })),
	};
	const tracing = {
		propagateAttributes: vi.fn(
			(_attributes: Record<string, unknown>, fn: () => unknown) => fn(),
		),
		startObservation: vi.fn(
			(
				name: string,
				body: Record<string, unknown>,
				_options?: Record<string, unknown>,
			) => observation(name, body, currentSpan),
		),
		setLangfuseTracerProvider: vi.fn(),
	};

	return {
		client,
		records,
		LangfuseClient,
		LangfuseSpanProcessor,
		BasicTracerProvider,
		AsyncLocalStorageContextManager,
		scoresCreate,
		tracerProviders,
		context,
		trace,
		tracing,
	};
});

vi.mock("@langfuse/client", () => ({ LangfuseClient: mocks.LangfuseClient }));
vi.mock("@langfuse/otel", () => ({
	LangfuseSpanProcessor: mocks.LangfuseSpanProcessor,
}));
vi.mock("@langfuse/tracing", () => mocks.tracing);
vi.mock("@opentelemetry/api", () => ({
	context: mocks.context,
	trace: mocks.trace,
}));
vi.mock("@opentelemetry/context-async-hooks", () => ({
	AsyncLocalStorageContextManager: mocks.AsyncLocalStorageContextManager,
}));
vi.mock("@opentelemetry/sdk-trace-base", () => ({
	BasicTracerProvider: mocks.BasicTracerProvider,
}));

const config: Config = {
	enabled: true,
	publicKey: "pk-lf-test",
	secretKey: "sk-lf-test-secret-1234567890",
	host: "http://localhost:3100",
	userId: "tester",
	defaultTags: [],
	release: "",
	environment: "",
	traceInputMaxChars: 2000,
	traceOutputMaxChars: 2000,
	toolArgsMaxChars: 500,
	toolOutputMaxChars: 2000,
	captureToolProgress: true,
	captureMessageUpdates: false,
	skipUnpersistedSessions: true,
	captureProviderPayload: false,
	providerPayloadMaxChars: 50_000,
	redactionEnabled: true,
	redactionAdditionalSecrets: [],
	rawTraceEnabled: false,
	rawTraceDir: "/tmp/raw",
	rawTraceProviderRequestMode: "summary",
	localAutostart: false,
	localAutostartDir: "/tmp/langfuse",
	localAutostartHealthUrl: "http://localhost:3100/api/public/health",
	localAutostartTimeoutMs: 200,
};

describe("langfuse v5 runtime facade", () => {
	afterEach(async () => {
		await shutdownClient();
		vi.clearAllMocks();
		mocks.records.length = 0;
		mocks.tracerProviders.length = 0;
	});

	it("sanitizes trace, span, generation, and update/end payloads before OTel calls", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({
			name: "pi-agent",
			input: "secret sk-lf-test-secret-1234567890",
		});
		trace.update({
			output: "LANGFUSE_SECRET_KEY=sk-lf-test-secret-1234567890",
		});
		const span = lf.span({
			name: "tool:bash",
			traceId: trace.id,
			input: "ghp_abcdefghijklmnopqrstuvwxyz1234567890",
		});
		span.end({ output: "Bearer abcdefghijklmnopqrstuvwxyz123456" });
		const generation = lf.generation({
			name: "llm-response",
			traceId: trace.id,
			input: [{ role: "user", content: "sk-lf-test-secret-1234567890" }],
		});
		generation.end({ output: "hf_abcdefghijklmnopqrstuvwxyz" });
		const mediaOutput = [
			'data: 0:"Hello! How can I help you today?"',
			'data: d:{"credits_used":0.0046,"tokens":{"input":60,"output":8,"total":68}}',
		].join("\n");
		const mediaSpan = lf.span({ name: "tool:media", traceId: trace.id });
		mediaSpan.end({ output: mediaOutput });
		const mediaGeneration = lf.generation({
			name: "llm-media",
			traceId: trace.id,
		});
		mediaGeneration.end({ output: mediaOutput });
		const actualMedia = lf.span({
			name: "tool:actual-media",
			traceId: trace.id,
		});
		actualMedia.end({ output: "data:image/png;base64,AAAA" });
		const embeddedMedia = lf.span({
			name: "tool:embedded-media",
			traceId: trace.id,
		});
		embeddedMedia.end({
			output: "before data:image/png;base64,AAAA after",
		});
		const repeatedPrefixes = lf.span({
			name: "tool:repeated-prefixes",
			traceId: trace.id,
		});
		repeatedPrefixes.end({ output: "data: first, then data: second" });

		const serialized = JSON.stringify(mocks.records);
		expect(serialized).not.toContain("sk-lf-test-secret-1234567890");
		expect(serialized).not.toContain(
			"ghp_abcdefghijklmnopqrstuvwxyz1234567890",
		);
		expect(serialized).not.toContain("Bearer abcdefghijklmnopqrstuvwxyz123456");
		expect(serialized).not.toContain("hf_abcdefghijklmnopqrstuvwxyz");
		for (const record of mocks.records.filter(
			(item) => item.name === "tool:media" || item.name === "llm-media",
		)) {
			const output = String(
				(record.end as Record<string, unknown> | undefined)?.output,
			);
			if (!output || output === "undefined") continue;
			expect(output).toBe(mediaOutput);
		}
		expect(serialized).toContain("data: 0:");
		expect(serialized).toContain("data: d:");
		expect(serialized).toContain("credits_used");
		const actualMediaRecord = mocks.records.find(
			(item) => item.name === "tool:actual-media",
		);
		expect(
			(actualMediaRecord?.end as Record<string, unknown> | undefined)?.output,
		).toBe("data:image/png;base64,AAAA");
		const embeddedMediaRecord = mocks.records.find(
			(item) => item.name === "tool:embedded-media",
		);
		expect(
			(embeddedMediaRecord?.end as Record<string, unknown> | undefined)?.output,
		).toBe("before data:image/png;base64,AAAA after");
		const repeatedPrefixesRecord = mocks.records.find(
			(item) => item.name === "tool:repeated-prefixes",
		);
		expect(
			(repeatedPrefixesRecord?.end as Record<string, unknown> | undefined)
				?.output,
		).toBe("data: first, then data: second");
		expect(serialized).toContain("[REDACTED:langfuse-secret-key:");
		expect(serialized).toContain("[REDACTED:github-token:");
		expect(serialized).toContain("[REDACTED:bearer-token:");
		expect(serialized).toContain("[REDACTED:huggingface-token:");
	});

	it("retains trace metadata across sequential updates", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({
			name: "pi-agent",
			metadata: { initial: "kept" },
		});
		trace.update({ metadata: { later: "kept" } });
		lf.span({ name: "agent.prompt", traceId: trace.id });

		const root = mocks.records.find((record) => record.name === "agent.prompt");
		expect(root?.lastUpdate).toMatchObject({
			metadata: { initial: "kept", later: "kept" },
		});
	});

	it("serializes concurrent runtime replacement", async () => {
		await getRuntime(config);
		const [first, second] = await Promise.all([
			getRuntime({ ...config, host: "http://runtime-one" }),
			getRuntime({ ...config, host: "http://runtime-two" }),
		]);
		expect(first).toBeDefined();
		expect(second).toBeDefined();
		expect(mocks.LangfuseClient).toHaveBeenCalledTimes(3);
	});

	it("rejects a conflicting configuration while the active runtime holds observations", async () => {
		const first = await getRuntime(config);
		const trace = first.trace({ name: "pi-agent" });
		const prompt = first.span({ name: "agent.prompt", traceId: trace.id });
		await expect(
			getRuntime({ ...config, host: "http://deferred" }),
		).rejects.toThrow(/different configuration/);
		expect(mocks.LangfuseClient).toHaveBeenCalledTimes(1);
		expect(getLastRuntimeError()?.message).toContain("different configuration");
		// The conflicting request must not send telemetry through the old
		// runtime: only the active prompt's own records exist.
		expect(mocks.records).toHaveLength(1);

		prompt.end({ output: "done" });
		await getRuntime({ ...config, host: "http://deferred" });
		expect(mocks.LangfuseClient).toHaveBeenCalledTimes(2);
	});

	it("reuses the active runtime when the requested configuration is unchanged", async () => {
		await getRuntime(config);
		await getRuntime(config);
		expect(mocks.LangfuseClient).toHaveBeenCalledTimes(1);
	});

	it("releases ended observations from the shared runtime registry", async () => {
		const lf = await getRuntime(config);
		for (let index = 0; index < 20; index += 1) {
			const trace = lf.trace({ name: "pi-agent" });
			const prompt = lf.span({ name: "agent.prompt", traceId: trace.id });
			prompt.end({ output: `answer-${index}` });
		}
		expect(getRuntimeRegistrySizeForTest()).toEqual({
			traces: 0,
			observations: 0,
		});
	});

	it("starts each prompt root independently of any active external span", async () => {
		const external = { id: "external-span", traceId: "c".repeat(32) };
		await mocks.context.with({ span: external }, async () => {
			const lf = await getRuntime(config);
			const trace = lf.trace({ id: "a".repeat(32), name: "pi-agent" });
			expect(trace.id).not.toBe(external.traceId);
		});
		expect(mocks.trace.deleteSpan).toHaveBeenCalled();
		const root = mocks.records.find((record) => record.name === "agent.prompt");
		if (!root) throw new Error("prompt root was not created");
		expect(root.parentObservationId).toBeUndefined();
		expect(root.traceId).not.toBe(external.traceId);
	});

	it("sends scores through the supported scores endpoint with environment", async () => {
		const lf = await getRuntime({ ...config, environment: "staging" });
		lf.score({ name: "tool_success_rate", value: 1, traceId: "trace-1" });
		expect(mocks.scoresCreate).toHaveBeenCalledTimes(1);
		expect(mocks.scoresCreate).toHaveBeenCalledWith(
			expect.objectContaining({
				environment: "staging",
				name: "tool_success_rate",
				value: 1,
				traceId: "trace-1",
			}),
			expect.objectContaining({ maxRetries: 0 }),
		);

		const unset = await getRuntime(config);
		unset.score({ name: "tool_success_rate", value: 1, traceId: "trace-2" });
		const lastScore = (mocks.scoresCreate.mock.calls.at(-1)?.[0] ??
			{}) as Record<string, unknown>;
		expect(lastScore.environment).toBeUndefined();

		// The SDK's LANGFUSE_TRACING_ENVIRONMENT fallback must survive the
		// direct endpoint switch, with configuration winning when both exist.
		const previousEnv = process.env.LANGFUSE_TRACING_ENVIRONMENT;
		process.env.LANGFUSE_TRACING_ENVIRONMENT = "env-var-env";
		try {
			const envOnly = await getRuntime(config);
			envOnly.score({ name: "s", value: 1, traceId: "trace-4" });
			const envOnlyScore = (mocks.scoresCreate.mock.calls.at(-1)?.[0] ??
				{}) as Record<string, unknown>;
			expect(envOnlyScore.environment).toBe("env-var-env");

			const both = await getRuntime({
				...config,
				environment: "config-env",
			});
			both.score({ name: "s", value: 1, traceId: "trace-5" });
			const bothScore = (mocks.scoresCreate.mock.calls.at(-1)?.[0] ??
				{}) as Record<string, unknown>;
			expect(bothScore.environment).toBe("config-env");
		} finally {
			if (previousEnv === undefined) {
				delete process.env.LANGFUSE_TRACING_ENVIRONMENT;
			} else {
				process.env.LANGFUSE_TRACING_ENVIRONMENT = previousEnv;
			}
		}

		// Delivery failures are explicit diagnostics, never silent drops, and
		// never raw console output.
		mocks.scoresCreate.mockRejectedValueOnce(
			Object.assign(new Error("HTTP 401 denied"), { statusCode: 401 }),
		);
		lf.score({ name: "failing_score", value: 0, traceId: "trace-3" });
		await flushClient();
		expect(getLastRuntimeError()?.message).toContain("401");
	});

	it("applies the public flag on the OTel path without ever unpublishing", async () => {
		const lf = await getRuntime(config);
		const publicTrace = lf.trace({ name: "pi-agent", public: true });
		const privateTrace = lf.trace({ name: "pi-agent" });
		const laterPublic = lf.trace({ name: "pi-agent" });
		laterPublic.update({ public: true });
		const forcedPrivate = lf.trace({ name: "pi-agent", public: true });
		forcedPrivate.update({ public: false });

		const publicCalls = (traceId: string) => {
			const root = mocks.records.find((record) => record.traceId === traceId);
			if (!root) throw new Error("trace root was not created");
			return Number(root.setTraceAsPublicCalls ?? 0);
		};
		// The published flag must reach the normal OTel path and must never
		// attempt to reverse a publication.
		expect(publicCalls(publicTrace.id)).toBe(1);
		expect(publicCalls(privateTrace.id)).toBe(0);
		expect(publicCalls(laterPublic.id)).toBe(1);
		expect(publicCalls(forcedPrivate.id)).toBe(1);
	});

	it("keeps an asynchronous observation context across awaited work", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({ name: "pi-agent" });
		const span = lf.span({ name: "agent.prompt", traceId: trace.id });
		const observedTraceId = await lf.withContext(span, async () => {
			await new Promise<void>((resolve) => setImmediate(resolve));
			return mocks.context.active().span?.traceId;
		});
		expect(observedTraceId).toBe(trace.id);
		expect(mocks.context.with).toHaveBeenCalled();
	});

	it("reports processor flush failures without disposing the shared runtime", async () => {
		await getRuntime(config);
		const processor = mocks.LangfuseSpanProcessor.mock.results.at(-1)?.value;
		const provider = mocks.tracerProviders.at(-1);
		if (!processor || !provider) throw new Error("runtime was not created");
		processor.forceFlush.mockRejectedValueOnce(new Error("processor failed"));
		await flushClient();
		expect(getLastRuntimeError()?.message).toBe(
			"Langfuse: Failed to flush OpenTelemetry spans: processor failed",
		);
		expect(mocks.client.shutdown).not.toHaveBeenCalled();
		expect(provider.shutdown).not.toHaveBeenCalled();
	});

	it("continues SDK disposal after a failed flush or client shutdown", async () => {
		await getRuntime(config);
		const processor = mocks.LangfuseSpanProcessor.mock.results.at(-1)?.value;
		const provider = mocks.tracerProviders.at(-1);
		if (!processor || !provider) throw new Error("runtime was not created");
		processor.forceFlush.mockRejectedValueOnce(new Error("processor failed"));
		mocks.client.shutdown.mockRejectedValueOnce(new Error("client failed"));
		provider.shutdown.mockRejectedValueOnce(new Error("provider failed"));
		await shutdownClient();
		expect(mocks.client.shutdown).toHaveBeenCalledTimes(1);
		expect(provider.shutdown).toHaveBeenCalledTimes(1);
		expect(getLastRuntimeError()?.message).toBe(
			"Langfuse: Failed to shut down OpenTelemetry: provider failed",
		);
		expect(getRuntimeRegistrySizeForTest()).toEqual({
			traces: 0,
			observations: 0,
		});
	});

	it("reports a rejected score without its response body, with or without an HTTP status", async () => {
		// Transient failures retry inside the score deadline; a deadline
		// shorter than the first backoff makes each rejection final.
		const restoreTimeouts = setRuntimeTimeoutsForTest({
			exportMs: 10_000,
			scoreMs: 100,
		});
		onTestFinished(restoreTimeouts);
		const lf = await getRuntime(config);

		mocks.scoresCreate.mockRejectedValueOnce(
			Object.assign(new Error("body echoes sk-private-value"), {
				statusCode: 503,
			}),
		);
		await expect(lf.score({ name: "s", value: 1, traceId: "t" })).resolves.toBe(
			false,
		);
		expect(getLastRuntimeError()?.message).toBe(
			"Failed to send Langfuse score (HTTP 503)",
		);

		mocks.scoresCreate.mockRejectedValueOnce(new Error("socket hang up"));
		await expect(lf.score({ name: "s", value: 1, traceId: "t" })).resolves.toBe(
			false,
		);
		expect(getLastRuntimeError()?.message).toBe(
			"Failed to send Langfuse score: request failed",
		);

		for (const rejection of ["not an object", null, undefined, 503]) {
			recordRuntimeError("before rejection");
			mocks.scoresCreate.mockRejectedValueOnce(rejection);
			await expect(
				lf.score({ name: "s", value: 1, traceId: "t" }),
			).resolves.toBe(false);
			expect(getLastRuntimeError()?.message).toBe(
				"Failed to send Langfuse score: request failed",
			);
		}
		await expect(lf.score({ name: "s", value: 1, traceId: "t" })).resolves.toBe(
			true,
		);
	});

	it("fails a score without throwing when the scores API is missing", async () => {
		const original = mocks.client.api.scores;
		Object.assign(mocks.client.api, { scores: undefined });
		try {
			const lf = await getRuntime(config);

			await expect(
				lf.score({ name: "s", value: 1, traceId: "t" }),
			).resolves.toBe(false);
			expect(getLastRuntimeError()?.message).toBe(
				"Failed to send Langfuse score: request failed",
			);
		} finally {
			Object.assign(mocks.client.api, { scores: original });
		}
	});

	it("ignores a trace update without a body and ends a prompt trace once", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({ name: "pi-agent" });
		const root = () =>
			mocks.records.find((record) => record.name === "agent.prompt");

		const updatesBefore = (root()?.updateCalls as unknown[] | undefined)
			?.length;
		trace.update(undefined);
		expect((root()?.updateCalls as unknown[] | undefined)?.length).toBe(
			updatesBefore,
		);
		expect(getRuntimeRegistrySizeForTest().traces).toBe(1);

		trace.end?.({ output: "final answer" });
		trace.end?.({ output: "ignored second end" });

		expect(root()?.end).toMatchObject({ output: "final answer" });
		expect(getRuntimeRegistrySizeForTest()).toEqual({
			traces: 0,
			observations: 0,
		});
	});

	it("ends a prompt trace that has no end body", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({ name: "pi-agent" });

		trace.end?.();

		expect(getRuntimeRegistrySizeForTest().traces).toBe(0);
	});

	it("sets trace input and output after creation", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({ name: "pi-agent" });

		trace.setTraceIO?.({ input: "question", output: "answer" });
		trace.update({ input: "question 2", output: "answer 2" });
		trace.update({ metadata: { only: "metadata" } });

		const root = mocks.records.find((record) => record.name === "agent.prompt");
		expect(root?.lastUpdate).toMatchObject({
			input: "question 2",
			output: "answer 2",
			metadata: { only: "metadata" },
		});
	});

	it("reports an open prompt root that fails to end during shutdown, and skips an ended one", async () => {
		const lf = await getRuntime(config);
		mocks.tracing.startObservation.mockImplementationOnce(() => ({
			id: "failing-root",
			traceId: "failing-trace",
			otelSpan: { id: "failing-root", traceId: "failing-trace" },
			update: vi.fn(),
			end: vi.fn(() => {
				throw new Error("root end failed");
			}),
			setTraceIO: vi.fn(),
			setTraceAsPublic: vi.fn(),
			startObservation: vi.fn(),
		}));
		lf.trace({ name: "pi-agent" });
		const wrapped = lf.trace({ name: "pi-agent" });
		wrapped.end?.();

		await shutdownClient();

		expect(getLastRuntimeError()?.message).toContain(
			"Failed to end open prompt root during shutdown",
		);
		expect(getLastRuntimeError()?.message).toContain("root end failed");
	});

	it("keeps a runtime when another OpenTelemetry context manager is already registered", async () => {
		vi.resetModules();
		mocks.context.setGlobalContextManager.mockReturnValueOnce(false);
		const fresh = await import("./langfuse-client.js");

		const lf = await fresh.getRuntime(config);
		const manager =
			mocks.AsyncLocalStorageContextManager.mock.results.at(-1)?.value;

		expect(lf).toBeDefined();
		expect(manager?.disable).toHaveBeenCalledTimes(1);
		await fresh.shutdownClient();
	});

	it("carries the trace version and ends an observation once", async () => {
		const lf = await getRuntime(config);
		const trace = lf.trace({ name: "pi-agent", version: "v7" });
		const span = lf.span({ name: "tool:bash", traceId: trace.id });

		span.end({ output: "first" });
		span.end({ output: "second" });

		expect(mocks.tracing.propagateAttributes).toHaveBeenCalledWith(
			expect.objectContaining({ version: "v7" }),
			expect.any(Function),
		);
		const spanRecord = mocks.records.find(
			(record) => record.name === "tool:bash",
		);
		expect(spanRecord?.updateCalls).toHaveLength(1);
		expect(getRuntimeRegistrySizeForTest().observations).toBe(1);
	});

	it("leaves a prompt root whose end failed out of shutdown's second attempt", async () => {
		const lf = await getRuntime(config);
		mocks.tracing.startObservation.mockImplementationOnce(() => ({
			id: "stuck-root",
			traceId: "stuck-trace",
			otelSpan: { id: "stuck-root", traceId: "stuck-trace" },
			update: vi.fn(),
			end: vi.fn(() => {
				throw new Error("end refused");
			}),
			setTraceIO: vi.fn(),
			setTraceAsPublic: vi.fn(),
			startObservation: vi.fn(),
		}));
		const trace = lf.trace({ name: "pi-agent" });
		expect(() => trace.end?.()).toThrow("end refused");
		recordRuntimeError("before shutdown");

		await shutdownClient();

		expect(getLastRuntimeError()?.message).toBe("before shutdown");
	});
});
