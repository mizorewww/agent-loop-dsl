import type { Ctx, Messages } from "../../core/types";
import { askInContext, defineCompaction, extractXmlTag, remainingTokensBelow } from "../../lib/compaction";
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

interface ClaudeCodeOptions {
  maxFiles?: number;
  fileChars?: number;
  maxTokens?: number;
}

/** Paths passed to file tools (directly or as literals in codemode scripts), most recent first. */
function recentFiles(msgs: Messages) {
  const calls = msgs.flatMap((m) => toolCalls(m));
  const ops = calls.flatMap(fileOps);
  const paths = ops.map((op) => op.path);
  const newestFirst = paths.toReversed();
  return [...new Set(newestFirst)];
}

/** Attach the current contents of recently used files after the model's nine-section summary. */
async function summarizeWithFiles(history: Messages, ctx: Ctx, options: ClaudeCodeOptions) {
  const { maxFiles = 5, fileChars = 20_000, maxTokens } = options;
  const answer = await askInContext(history, PROMPT, ctx, { maxTokens });
  const summary = extractXmlTag(answer, "summary") ?? answer.replace(/<analysis>[\s\S]*?<\/analysis>/, "").trim();
  const out = [handoffMessage("claude-code-summary", `${CONTINUE}\n${summary}`, history)];

  for (const path of recentFiles(history).slice(0, maxFiles)) {
    const text = await ctx.io.readFile(path, ctx.signal);
    if (text === undefined) continue;
    const note = `Note: ${path} was read before the conversation was summarized. Current contents:`;
    out.push(handoffMessage("claude-code-file", `${note}\n${text.slice(0, fileChars)}`, history));
  }
  return out;
}

export function claudeCodeCompact({ maxFiles, fileChars, maxTokens }: ClaudeCodeOptions = {}) {
  const options = { maxFiles, fileChars, maxTokens };
  return defineCompaction({
    name: "claude-code",
    when: remainingTokensBelow((window) => Math.min(33_000, window / 4)),
    rewrite: (history, ctx) => summarizeWithFiles(history, ctx, options),
  });
}
