/** One summarization call: pi serializes the conversation, the style supplies the instructions. */
import type { AgentMessage, IO } from "../core";
import { serialize } from "../pi";
import { textOf, user } from "./msg";

const SYSTEM = "You are a context summarization assistant. Do NOT continue the conversation. ONLY output the summary.";

export async function summarize(io: IO, msgs: AgentMessage[], instructions: string): Promise<string> {
  const prompt = `<conversation>\n${serialize(msgs)}\n</conversation>\n\n${instructions}`;
  return textOf(await io.llm({ system: SYSTEM, messages: [user(prompt)] })).trim();
}
