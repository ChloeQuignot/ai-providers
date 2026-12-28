import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import {
	type Credential,
	getSupportedThinkingLevels,
	hasApi,
	normalizeContext,
	type Provider,
	type ThinkingLevel,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import extension, { toModel, type Endpoint } from "../extensions/index.ts";

interface Request {
	url: string;
	authorization: string | null;
}

let requests: Request[] = [];
// Bodies of the chat requests, as the model server receives them.
let sent: Record<string, unknown>[] = [];
let catalog: unknown = { data: [] };
let status = 200;
const realFetch = globalThis.fetch;

beforeEach(() => {
	requests = [];
	sent = [];
	catalog = { data: [] };
	status = 200;
	globalThis.fetch = async (input, init) => {
		if (String(input).endsWith("/chat/completions")) {
			sent.push(JSON.parse(String(init?.body)));
			const reply = 'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
			return new Response(reply, { headers: { "content-type": "text/event-stream" } });
		}
		requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
		return new Response(JSON.stringify(catalog), { status });
	};
});

afterEach(() => {
	globalThis.fetch = realFetch;
	delete process.env.ILAAS_API_KEY;
	delete process.env.ALBERT_API_KEY;
	delete process.env.ILAAS_ARISTOTE_BASE_URL;
	delete process.env.ALBERT_BASE_URL;
});

function load(): Map<string, Provider> {
	const providers = new Map<string, Provider>();
	const pi = { registerProvider: (provider: Provider) => providers.set(provider.id, provider) };
	extension(pi as unknown as ExtensionAPI);
	return providers;
}

function provider(id: string): Provider {
	const found = load().get(id);
	assert.ok(found, `provider ${id} is registered`);
	return found;
}

async function refresh(target: Provider, options: { credential?: Credential; allowNetwork?: boolean } = {}) {
	assert.ok(target.refreshModels, "provider discovers its models");
	await target.refreshModels({
		credential: options.credential,
		allowNetwork: options.allowNetwork ?? true,
		signal: new AbortController().signal,
		publish: async ({ update }) => {
			update?.();
			return true;
		},
	});
	return target.getModels();
}

function model(models: ReturnType<Provider["getModels"]>, id: string) {
	const found = models.find((m) => m.id === id);
	assert.ok(found, `model ${id} is listed`);
	assert.ok(hasApi(found, "openai-completions"), `model ${id} speaks the OpenAI Chat Completions API`);
	return found;
}

const key: Credential = { type: "api_key", key: "sk-test" };

/** Sends one prompt at the given thinking level and returns the reasoning fields of the request. */
async function reasoningSent(providerId: string, modelId: string, level: ThinkingLevel | "off") {
	catalog = { data: [{ id: modelId }] };
	const target = provider(providerId);
	const chat = model(await refresh(target, { credential: key }), modelId);
	const context = normalizeContext({ messages: [{ role: "user", content: "hi", timestamp: 0 }] });
	const stream = target.streamSimple(chat, context, { apiKey: "sk-test", reasoning: level === "off" ? undefined : level });
	for await (const event of stream) {
		if (event.type === "error") assert.fail(event.error.errorMessage);
	}
	const body = sent.at(-1);
	assert.ok(body, "a chat request was sent");
	return { chat_template_kwargs: body.chat_template_kwargs, reasoning_effort: body.reasoning_effort };
}

describe("registration", () => {
	it("registers the ILaaS (aristote) and Albert providers on their servers", () => {
		const providers = load();
		assert.deepEqual(
			[...providers.values()].map((p) => [p.id, p.baseUrl]),
			[
				["ilaas-aristote", "https://llm.aristote.education"],
				["albert", "https://albert.api.etalab.gouv.fr/v1"],
			],
		);
	});

	it("takes the base URL from <ID>_BASE_URL, with dashes turned into underscores", () => {
		process.env.ILAAS_ARISTOTE_BASE_URL = "http://localhost:1234/v1";
		assert.equal(provider("ilaas-aristote").baseUrl, "http://localhost:1234/v1");
	});
});

describe("authentication", () => {
	it("offers an API key login named after the server", () => {
		const auth = provider("ilaas-aristote").auth.apiKey;
		assert.equal(auth?.name, "ILaaS (aristote) API key");
		assert.ok(auth?.login, "/login can prompt for the key");
	});

	it("falls back to the server's environment variable", async () => {
		const auth = provider("albert").auth.apiKey;
		const result = await auth?.resolve({
			ctx: { env: async (name) => (name === "ALBERT_API_KEY" ? "sk-env" : undefined), fileExists: async () => false },
			signal: new AbortController().signal,
		});
		assert.equal(result?.auth.apiKey, "sk-env");
	});
});

describe("model discovery", () => {
	it("asks the server's /models endpoint with the stored key", async () => {
		await refresh(provider("ilaas-aristote"), { credential: key });
		assert.deepEqual(requests, [{ url: "https://llm.aristote.education/models", authorization: "Bearer sk-test" }]);
	});

	it("uses the environment variable when nothing is stored", async () => {
		process.env.ILAAS_API_KEY = "sk-env";
		await refresh(provider("ilaas-aristote"));
		assert.equal(requests[0]?.authorization, "Bearer sk-env");
	});

	it("stays offline without a key or without network access", async () => {
		assert.deepEqual(await refresh(provider("ilaas-aristote")), []);
		assert.deepEqual(await refresh(provider("ilaas-aristote"), { credential: key, allowNetwork: false }), []);
		assert.equal(requests.length, 0);
	});

	it("drops embedding and rerank models listed by a LiteLLM server", async () => {
		catalog = {
			data: [
				{ id: "gemma-4-31b" },
				{ id: "qwen-3.8-27b" },
				{ id: "bge-m3", mode: "embedding" },
				{ id: "bge-reranker-v2-m3", mode: "rerank" },
			],
		};
		const models = await refresh(provider("ilaas-aristote"), { credential: key });
		assert.deepEqual(models.map((m) => m.id), ["gemma-4-31b", "qwen-3.8-27b"]);
	});

	it("drops non-chat model types and hidden models listed by Albert", async () => {
		catalog = {
			data: [
				{ id: "gpt-oss-120b", type: "text-generation", max_context_length: 131_072 },
				{ id: "bge-m3", type: "text-embeddings-inference", max_context_length: 8_192 },
				{ id: "bge-reranker-v2-m3", type: "text-classification" },
				{ id: "whisper-large-v3", type: "automatic-speech-recognition" },
				{ id: "lightonocr-3-4b", type: "text-generation", max_context_length: 262_144 },
			],
		};
		const models = await refresh(provider("albert"), { credential: key });
		assert.deepEqual(models.map((m) => m.id), ["gpt-oss-120b"]);
	});

	it("reports a server error instead of listing nothing", async () => {
		status = 401;
		await assert.rejects(refresh(provider("ilaas-aristote"), { credential: key }), /401/);
	});
});

describe("model tuning", () => {
	it("lets a toggle model switch reasoning on and off through the chat template", async () => {
		catalog = { data: [{ id: "gemma-4-31b", max_model_len: 159_488 }] };
		const gemma = model(await refresh(provider("ilaas-aristote"), { credential: key }), "gemma-4-31b");
		assert.equal(gemma.reasoning, true);
		assert.deepEqual(getSupportedThinkingLevels(gemma), ["off", "high"]);
		assert.equal(gemma.compat?.thinkingFormat, "qwen-chat-template");
		assert.deepEqual(gemma.input, ["text", "image"]);
	});

	it("offers only high for a model that always reasons", () => {
		// Neither current server has an always-reasoning model, so test the mapping
		// through a synthetic endpoint.
		const synthetic: Endpoint = {
			id: "synthetic",
			name: "Synthetic",
			baseUrl: "https://example.invalid/v1",
			envVar: "SYNTHETIC_API_KEY",
			models: { "ghost-model": { thinking: "always" } },
		};
		const ghost = toModel(synthetic, { id: "ghost-model" });
		assert.deepEqual(getSupportedThinkingLevels(ghost), ["high"]);
		assert.equal(ghost.compat?.thinkingFormat, undefined);
		assert.deepEqual(ghost.input, ["text"]);
	});

	it("sends no reasoning parameter to a model without reasoning", async () => {
		catalog = { data: [{ id: "mistral-small-4-119b", mode: "chat" }] };
		const mistral = model(await refresh(provider("ilaas-aristote"), { credential: key }), "mistral-small-4-119b");
		assert.equal(mistral.reasoning, false);
		assert.deepEqual(getSupportedThinkingLevels(mistral), ["off"]);
		assert.equal(mistral.compat?.supportsReasoningEffort, false);
	});

	it("prefers measured limits over what the server announces", async () => {
		catalog = { data: [{ id: "gemma-4-31b", max_input_tokens: 1_000 }] };
		const gemma = model(await refresh(provider("ilaas-aristote"), { credential: key }), "gemma-4-31b");
		assert.equal(gemma.contextWindow, 128_000);
	});

	it("takes an unknown model's limits from the server, then from safe defaults", async () => {
		catalog = {
			data: [
				{ id: "vllm-model", max_model_len: 1_048_576 },
				{ id: "litellm-model", max_input_tokens: 64_000, max_output_tokens: 4_096 },
				{ id: "albert-model", max_context_length: 131_072 },
				{ id: "bare-model" },
				{ id: "small-model", max_model_len: 8_192 },
			],
		};
		const models = await refresh(provider("albert"), { credential: key });
		const limits = (id: string) => {
			const m = model(models, id);
			return [m.contextWindow, m.maxTokens, m.reasoning, m.input];
		};
		assert.deepEqual(limits("vllm-model"), [1_048_576, 32_768, false, ["text"]]);
		assert.deepEqual(limits("litellm-model"), [64_000, 4_096, false, ["text"]]);
		assert.deepEqual(limits("albert-model"), [131_072, 32_768, false, ["text"]]);
		assert.deepEqual(limits("bare-model"), [128_000, 32_768, false, ["text"]]);
		// The output limit never exceeds the context it has to fit in.
		assert.deepEqual(limits("small-model"), [8_192, 8_192, false, ["text"]]);
	});
});

describe("reasoning sent to the server", () => {
	it("maps each level to Qwen 3.8's reasoning effort", async () => {
		const sentAt = (level: ThinkingLevel | "off") => reasoningSent("ilaas-aristote", "qwen-3.8-27b", level);
		assert.deepEqual(await sentAt("off"), {
			chat_template_kwargs: { enable_thinking: false, preserve_thinking: true },
			reasoning_effort: undefined,
		});
		for (const [level, effort] of [["low", "low"], ["medium", "medium"], ["high", "xhigh"]] as const) {
			assert.deepEqual(await sentAt(level), {
				chat_template_kwargs: { enable_thinking: true, preserve_thinking: true, reasoning_effort: effort },
				reasoning_effort: undefined,
			});
		}
	});

	it("offers off, low, medium and high for an effort model", async () => {
		catalog = { data: [{ id: "qwen-3.8-27b" }] };
		const qwen = model(await refresh(provider("ilaas-aristote"), { credential: key }), "qwen-3.8-27b");
		assert.deepEqual(getSupportedThinkingLevels(qwen), ["off", "low", "medium", "high"]);
	});

	it("only switches a toggle model on and off", async () => {
		assert.deepEqual(await reasoningSent("ilaas-aristote", "gemma-4-31b", "high"), {
			chat_template_kwargs: { enable_thinking: true, preserve_thinking: true },
			reasoning_effort: undefined,
		});
		assert.deepEqual(await reasoningSent("ilaas-aristote", "gemma-4-31b", "off"), {
			chat_template_kwargs: { enable_thinking: false, preserve_thinking: true },
			reasoning_effort: undefined,
		});
	});

	it("sends nothing to models that always reason or never do", async () => {
		const nothing = { chat_template_kwargs: undefined, reasoning_effort: undefined };
		assert.deepEqual(await reasoningSent("albert", "gpt-oss-120b", "high"), nothing);
		assert.deepEqual(await reasoningSent("ilaas-aristote", "mistral-small-4-119b", "off"), nothing);
	});
});
