import type { Tool, ToolInfo, Toolset } from "../../core/types";

/** A world tool's declaration as the model gets it. */
export const declaration = (t: ToolInfo): Tool => ({ name: t.name, description: t.description, parameters: t.parameters });

/** Today's default: every world tool is declared and called directly. */
export const direct: Toolset = { name: "direct", declare: (world) => world.map(declaration) };
