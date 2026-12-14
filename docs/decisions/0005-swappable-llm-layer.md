# A swappable LLM layer ("the battery")

Model providers change prices, rate limits and model names often, and free tiers come and go. The application must not care.

## Options
1. **Call provider SDKs where needed.** Simple at first; switching providers means editing every caller.
2. **Use one multi-provider SDK everywhere.** Better, but app code still depends on a third-party abstraction.
3. **Own interface + adapters (chosen).** `LLMProvider` with `generate`, `stream` and `embed`; adapters for OpenAI-compatible APIs (OpenAI, Groq, Gemini, DeepSeek, OpenRouter, Ollama), Anthropic and Bedrock.

## Decision
App code asks for an alias (`fast`, `smart`, `embed`). Config maps each alias to an ordered chain of provider/model targets with prices. The gateway:
- checks the user's daily quota before calling,
- retries retryable errors (429, 5xx, timeouts) with exponential backoff and jitter,
- falls back to the next target on failure,
- reports tokens, cost and latency for every attempt to `llm_calls`.

Streaming can fall back only until the first chunk reaches the user; after that, an error surfaces instead of a silently restarted answer.

## Trade-offs
- Provider-specific features (prompt caching, extended thinking) are not exposed through the common interface.
- Embeddings from different models cannot be compared: each vector stores `embedding_model`, and changing the embed alias means re-embedding.
- Tool-calling and JSON quality vary by model: `generateObject` validates against a zod schema and retries once with the validation error.
