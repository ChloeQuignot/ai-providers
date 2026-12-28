// The compat entry point: Pi maps the package root to it as well, and it is the one
// that exports openAICompletionsApi when the tests run under plain Node.
import {
	createProvider,
	envApiKeyAuth,
	type Model,
	openAICompletionsApi,
	type RefreshModelsContext,
} from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

type ChatModel = Model<"openai-completions">;

/**
 * How a model handles reasoning, measured against the real servers:
 * - "toggle": chat_template_kwargs.enable_thinking switches reasoning on and off, nothing finer.
 * - "always": always reasons and ignores every switch.
 * - "none": no reasoning; any reasoning parameter makes the server fail.
 * - Efforts: the chat template also reads a reasoning_effort, given here as the value
 *   to send for each of Pi's low, medium and high levels.
 */
type Thinking = "toggle" | "always" | "none" | Efforts;

interface Efforts {
	low: string;
	medium: string;
	high: string;
}

interface ModelTuning {
	contextWindow?: number;
	maxTokens?: number;
	vision?: boolean;
	thinking?: Thinking;
	// Listed by the server but unusable for the course.
	hidden?: boolean;
}

export interface Endpoint {
	id: string;
	name: string;
	baseUrl: string;
	envVar: string;
	models: Record<string, ModelTuning>;
}

export const ENDPOINTS: Endpoint[] = [
	{
		id: "ilaas-aristote",
		name: "ILaaS (aristote)",
		baseUrl: "https://llm.aristote.education",
		envVar: "ILAAS_API_KEY",
		models: {
			// The load-balanced pool is heterogeneous: some backends render reasoning_effort
			// into the chat template, some silently drop it.
			"qwen-3.8-27b": { contextWindow: 256_000, vision: true, thinking: { low: "low", medium: "medium", high: "xhigh" } },
			"gemma-4-31b": { contextWindow: 128_000, vision: true, thinking: "toggle" },
			// chat_template_kwargs → 400 ("not supported for Mistral tokenizers"); the test image is silently dropped.
			"mistral-small-4-119b": { contextWindow: 128_000, vision: false, thinking: "none" },
			// Measured 2026-12-28: 102 500 tokens is OK, 112 500 fails. chat_template_kwargs → 500.
			"mistral-medium-latest": { contextWindow: 102_500, vision: true, thinking: "none" },
		},
	},
	{
		id: "albert",
		name: "Albert (DINUM)",
		baseUrl: "https://albert.api.etalab.gouv.fr/v1",
		envVar: "ALBERT_API_KEY",
		models: {
			// bge-m3, bge-reranker-v2-m3 and whisper-large-v3 are dropped by the type filter: no entries.
			// Mapping measured on GRICAD's ARES/DeepSeek-V4.1-Flash (same model family);
			// Albert returned 503 on 2026-12-28, to be re-verified.
			"deepseek-v4-flash-0731": { contextWindow: 131_072, thinking: { low: "low", medium: "high", high: "max" } },
			// DINUM docs: enable_thinking toggles reasoning; the live probe was 503 on 2026-12-28, to be re-verified.
			"gemma-4-31b-it": { contextWindow: 131_072, vision: true, thinking: "toggle" },
			// No off switch: enable_thinking and reasoning_effort "none" are both ignored.
			// Reasoning tokens count against the max_tokens budget (DINUM docs).
			"gpt-oss-120b": { contextWindow: 131_072, thinking: "always" },
			// An OCR pipeline, not a chat model.
			"lightonocr-3-4b": { hidden: true },
			// Vision per DINUM docs and its exact-RGB answer on the test image; a blue-square re-check is recommended.
			"ministral-3-8b-instruct-2512": { contextWindow: 262_144, vision: true, thinking: "none" },
		},
	},
];

const DEFAULT_CONTEXT_WINDOW = 128_000;
const DEFAULT_MAX_TOKENS = 32_768;
const FETCH_TIMEOUT_MS = 10_000;

type Reasoning = Pick<ChatModel, "reasoning" | "thinkingLevelMap"> & { compat: ChatModel["compat"] };

// Pi's levels without a counterpart on the server are mapped to null, which hides them.
function reasoningFor(thinking: Thinking): Reasoning {
	if (thinking === "none") return { reasoning: false, compat: {} };
	if (thinking === "always") {
		return { reasoning: true, thinkingLevelMap: { off: null, minimal: null, low: null, medium: null }, compat: {} };
	}
	if (thinking === "toggle") {
		return {
			reasoning: true,
			thinkingLevelMap: { minimal: null, low: null, medium: null },
			compat: { thinkingFormat: "qwen-chat-template" },
		};
	}
	return {
		reasoning: true,
		thinkingLevelMap: { minimal: null, ...thinking },
		compat: {
			thinkingFormat: "chat-template",
			chatTemplateKwargs: {
				enable_thinking: { $var: "thinking.enabled" },
				preserve_thinking: true,
				reasoning_effort: { $var: "thinking.effort", omitWhenOff: true },
			},
		},
	};
}

interface RemoteModel {
	id: string;
	// LiteLLM tags embedding and reranking models with a mode; they cannot chat.
	mode?: string;
	// Albert (DINUM) tags every model with a type; only text-generation can chat.
	type?: string;
	// vLLM reports max_model_len, LiteLLM max_input_tokens and max_output_tokens,
	// Albert max_context_length.
	max_model_len?: number;
	max_input_tokens?: number;
	max_output_tokens?: number;
	max_context_length?: number;
}

export function toModel(endpoint: Endpoint, remote: RemoteModel): ChatModel {
	const tuning = endpoint.models[remote.id] ?? {};
	const reasoning = reasoningFor(tuning.thinking ?? "none");
	const contextWindow =
		tuning.contextWindow ??
		remote.max_model_len ??
		remote.max_input_tokens ??
		remote.max_context_length ??
		DEFAULT_CONTEXT_WINDOW;
	const maxTokens = tuning.maxTokens ?? remote.max_output_tokens ?? DEFAULT_MAX_TOKENS;
	return {
		id: remote.id,
		name: remote.id,
		api: "openai-completions",
		provider: endpoint.id,
		baseUrl: endpoint.baseUrl,
		input: tuning.vision ? ["text", "image"] : ["text"],
		reasoning: reasoning.reasoning,
		thinkingLevelMap: reasoning.thinkingLevelMap,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
		contextWindow,
		maxTokens: Math.min(maxTokens, contextWindow),
		compat: {
			// These gateways reject the newer OpenAI-only fields.
			supportsDeveloperRole: false,
			supportsStore: false,
			// A top-level reasoning_effort is ignored by vLLM chat templates and crashes the
			// Mistral models; models that read an effort get it through the chat template.
			supportsReasoningEffort: false,
			...reasoning.compat,
		},
	};
}

async function fetchModels(endpoint: Endpoint, context: RefreshModelsContext): Promise<ChatModel[]> {
	const key = context.credential?.type === "api_key" ? context.credential.key : process.env[endpoint.envVar];
	if (!context.allowNetwork || !key) return [];

	const response = await fetch(`${endpoint.baseUrl}/models`, {
		headers: { Authorization: `Bearer ${key}` },
		signal: AbortSignal.any([context.signal, AbortSignal.timeout(FETCH_TIMEOUT_MS)]),
	});
	if (!response.ok) {
		throw new Error(`${endpoint.name}: GET /models a répondu ${response.status}`);
	}
	const body = (await response.json()) as { data?: RemoteModel[] };
	return (body.data ?? [])
		.filter((m) => typeof m.id === "string")
		// LiteLLM tags embedding and reranking models with a mode, Albert with a type;
		// only chat models belong in a chat provider.
		.filter(
			(m) => (m.mode === undefined || m.mode === "chat") && (m.type === undefined || m.type === "text-generation"),
		)
		.filter((m) => !endpoint.models[m.id]?.hidden)
		.map((m) => toModel(endpoint, m));
}

// <ID>_BASE_URL (ex: IA4DEV_ILAAS_BASE_URL) remplace l'URL par défaut, pour tester ou changer de serveur.
function withBaseUrl(base: Endpoint): Endpoint {
	const urlVar = `${base.id.toUpperCase().replaceAll("-", "_")}_BASE_URL`;
	return { ...base, baseUrl: process.env[urlVar] ?? base.baseUrl };
}

/**
 * The same providers as a pi models.json, for tools that read that file but load no
 * extension, such as trysquare. Built from the table alone: no server is asked, so a
 * given version of this package always writes the same file. The key stays a `$VAR`
 * reference that pi resolves from the environment.
 */
export function modelsJson(endpoints: Endpoint[] = ENDPOINTS) {
	const providers: Record<string, unknown> = {};
	for (const base of endpoints) {
		const endpoint = withBaseUrl(base);
		const models = Object.entries(endpoint.models)
			.filter(([, tuning]) => !tuning.hidden)
			.map(([id, tuning]) => {
				// Without a server to ask, the default would pass for a measured value.
				if (tuning.contextWindow === undefined) {
					throw new Error(`${endpoint.name}: ${id} has no contextWindow in the table`);
				}
				// The provider entry already says these three.
				const { provider, api, baseUrl, ...model } = toModel(endpoint, { id });
				return model;
			});
		providers[endpoint.id] = {
			name: endpoint.name,
			baseUrl: endpoint.baseUrl,
			api: "openai-completions",
			apiKey: `$${endpoint.envVar}`,
			models,
		};
	}
	return { providers };
}

export default function (pi: ExtensionAPI) {
	for (const base of ENDPOINTS) {
		const endpoint = withBaseUrl(base);
		pi.registerProvider(
			createProvider<"openai-completions">({
				id: endpoint.id,
				name: endpoint.name,
				baseUrl: endpoint.baseUrl,
				auth: { apiKey: envApiKeyAuth(`${endpoint.name} API key`, [endpoint.envVar]) },
				models: [],
				fetchModels: (context) => fetchModels(endpoint, context),
				api: openAICompletionsApi(),
			}),
		);
	}
}
