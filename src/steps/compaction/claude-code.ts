import type { Messages } from "../../core/types";
import { askInContext, defineCompaction, extractXmlTag, tokens } from "../../lib/compaction";
import { fileOps, handoffMessage, toolCalls } from "../../lib/msg";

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
/** Paths passed to file tools (directly or as literals in codemode scripts), most recent first. */
const recentFiles = (msgs: Messages) =>
  [...new Set(msgs.flatMap((m) => toolCalls(m)).flatMap(fileOps).map((f) => f.path).reverse())];

const trigger = (window: number) => window - Math.min(33_000, window / 4);

/** Claude Code: at window − min(33k, 25%), summarize in context with the 9-section prompt, then attach the current
 *  contents of up to `maxFiles` recently touched files (through io.readFile, an explicit capability). */
export const claudeCodeCompact = ({ maxFiles = 5, fileChars = 20_000, maxTokens = undefined as number | undefined } = {}) => defineCompaction({
  name: "claude-code",
  when: (msgs, ctx) => tokens(msgs) > trigger(ctx.window),
  trigger: (ctx) => trigger(ctx.window),
  async rewrite(msgs, ctx) {
    const answer = await askInContext(msgs, PROMPT, ctx, { maxTokens });
    const summary = extractXmlTag(answer, "summary") ?? answer.replace(/<analysis>[\s\S]*?<\/analysis>/, "").trim();
    const out = [handoffMessage("claude-code-summary", `${CONTINUE}\n${summary}`, msgs)];
    for (const path of recentFiles(msgs).slice(0, maxFiles)) {
      const text = await ctx.io.readFile(path, ctx.signal);
      if (text !== undefined) out.push(handoffMessage("claude-code-file",
        `Note: ${path} was read before the conversation was summarized. Current contents:\n${text.slice(0, fileChars)}`, msgs));
    }
    return out;
  },
});
