// Lists the Gemini models your API key can use, so you can pick CHAT_MODEL and EMBED_MODEL.
import { requireApiKey } from "./config.js";
import { createGemini } from "./gemini.js";

const ai = createGemini(requireApiKey());
const pager = await ai.models.list();
for await (const model of pager) {
  const actions = model.supportedActions ?? [];
  if (actions.includes("generateContent") || actions.includes("embedContent")) {
    console.log(`${(model.name ?? "").replace("models/", "").padEnd(40)} ${actions.join(", ")}`);
  }
}
