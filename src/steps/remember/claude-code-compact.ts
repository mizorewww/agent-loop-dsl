import { compaction, over } from "../../lib/compaction";
import { textOf, toolCalls, user } from "../../lib/msg";

// Condensed from Claude Code's public /compact prompt.
const PROMPT = `Your task is to create a detailed summary of the conversation so far, paying close attention to the user's explicit requests and your previous actions. Capture technical details, code patterns and decisions needed to continue the work without losing context. Do not call tools.

First wrap your analysis in <analysis> tags. Then write the summary in <summary></summary> tags with these sections:
1. Primary Request and Intent
2. Key Technical Concepts
3. Files and Code Sections (with important snippets)
4. Errors and fixes
5. Problem Solving
6. All user messages
7. Pending Tasks
8. Current Work
9. Optional Next Step`;
const CONTINUE = "This session is being continued from a previous conversation that ran out of context. The conversation is summarized below:";

/** Claude Code: at window − min(33k, 25%) summarize everything with the 9-section prompt, then re-read up to
 *  5 recently touched files (≤ ~5k tokens each) and attach them after the summary. */
export const claudeCodeCompact = (o: { maxFiles?: number; fileChars?: number } = {}) =>
  compaction("claude-code", over((w) => w - Math.min(33_000, w / 4)), async (s, io) => {
    const a = await io.llm({ system: s.system, messages: [...s.messages, user(PROMPT)], tools: true });
    const text = textOf(a);
    const summary = (text.match(/<summary>([\s\S]*?)<\/summary>/)?.[1] ?? text.replace(/<analysis>[\s\S]*?<\/analysis>/, "")).trim();
    const paths = [...new Set(s.messages.flatMap((m) => toolCalls(m)).map((c) => c.arguments.path).filter((p): p is string => typeof p === "string").reverse())]
      .slice(0, o.maxFiles ?? 5);
    const files = [];
    for (const [i, path] of paths.entries()) {
      const r = await io.tool({ type: "toolCall", id: `cc_reread_${i}`, name: "read", arguments: { path } });
      if (!r.isError) files.push(user(`Note: ${path} was read before the conversation was summarized. Current contents:\n${textOf(r).slice(0, o.fileChars ?? 20_000)}`));
    }
    return { ...s, messages: [user(`${CONTINUE}\n${summary}`), ...files] };
  });
