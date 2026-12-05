import type { Step } from "../core";
import pi from "./pi";
import codex from "./codex";
import claudeCode from "./claude-code";
import sweAgent from "./swe-agent";
import geminiCli from "./gemini-cli";
import openhands from "./openhands";
import planExecute from "./plan-execute";

export const styles: Record<string, Step> = {
  pi, codex, "claude-code": claudeCode, "swe-agent": sweAgent, "gemini-cli": geminiCli, openhands, "plan-execute": planExecute,
};
