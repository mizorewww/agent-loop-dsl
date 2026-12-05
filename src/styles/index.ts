import type { Program } from "../core/types";
import pi from "./pi";
import codex from "./codex";
import claudeCode from "./claude-code";
import sweAgent from "./swe-agent";
import geminiCli from "./gemini-cli";
import openhands from "./openhands";
import planExecute from "./plan-execute";
import piCodemode from "./pi-codemode";
import sweAgentCodemode from "./swe-agent-codemode";

export const styles: Record<string, Program> = {
  pi, codex, "claude-code": claudeCode, "swe-agent": sweAgent, "gemini-cli": geminiCli, openhands, "plan-execute": planExecute,
  "pi-codemode": piCodemode, "swe-agent-codemode": sweAgentCodemode,
};
