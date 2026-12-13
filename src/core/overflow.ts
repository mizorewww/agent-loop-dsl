/** Adapter boundary for context-overflow detection: uses the world's detector when provided, else pi-ai's. */
import { isContextOverflow as piIsContextOverflow } from "@earendil-works/pi-ai";
import type { AssistantMessage, World } from "./types";

/** Whether `reply` failed because the request exceeded the model's real context window. */
export function isContextOverflow(reply: AssistantMessage, world: Pick<World, "model" | "isOverflow">): boolean {
  return world.isOverflow ? world.isOverflow(reply) : piIsContextOverflow(reply, world.model.contextWindow);
}
