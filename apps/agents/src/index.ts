import { serve } from "@hono/node-server";
import { createAgentApp } from "./app";
import { loadEnv } from "./env";
import { llmConfig } from "./llm";

const env = loadEnv();
const app = createAgentApp({ env });
serve({ fetch: app.fetch, port: env.PORT }, (info) => {
  const providers = Object.entries(llmConfig.aliases)
    .map(([alias, targets]) => `${alias}=${targets.map((t) => `${t.provider}/${t.model}`).join(">")}`)
    .join("  ");
  console.log(`agents listening on :${info.port}  ${providers}`);
});
