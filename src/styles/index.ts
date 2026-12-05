import type { Program } from "../core/types";
import pi from "./pi";
import codex from "./codex";
import claudeCode from "./claude-code";
import sweAgent from "./swe-agent";
import sweAgentBounded from "./swe-agent-bounded";
import geminiCli from "./gemini-cli";
import planExecute from "./plan-execute";
import piCodemode from "./pi-codemode";
import sweAgentCodemode from "./swe-agent-codemode";
import none from "./none";
import truncate from "./truncate";

export const styles: Record<string, Program> = {
  pi, codex, "claude-code": claudeCode, "swe-agent": sweAgent, "gemini-cli": geminiCli, "plan-execute": planExecute,
  "swe-agent-bounded": sweAgentBounded,
  none, truncate,
  "pi-codemode": piCodemode, "swe-agent-codemode": sweAgentCodemode,
};
