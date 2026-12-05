import type { Step } from "../../core";

export const CODING_AGENT = `You are an autonomous coding agent working in a terminal. Use the tools (bash, read, edit, write) to inspect the repository, make changes, and verify them by running code or tests. Work until the task is fully done, then reply with a short summary and no tool calls. Never ask the user questions.`;

/** Set the system prompt. */
export const systemPrompt = (text: string = CODING_AGENT): Step => async (s) => ({ ...s, system: text });
