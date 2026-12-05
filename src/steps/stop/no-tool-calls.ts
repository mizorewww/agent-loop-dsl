import type { Stop } from "../../core/types";
import { toolCalls } from "../../lib/msg";

/** Stop when the model answers without calling a tool. */
export const noToolCalls: Stop = ({ reply }) => toolCalls(reply).length === 0;
