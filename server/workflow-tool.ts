import { WORKFLOW_TOOL_SPEC as base } from "../remote-worker/src/workflow-tool.js";
export { WORKFLOW_TOOL_NAME, callWorkflowTool } from "../remote-worker/src/workflow-tool.js";

export const WORKFLOW_TOOL_SPEC = {
  ...base,
  description: base.description + " suspend binds an existing verification wake and checkpoint after all exclusive work has exited.",
  inputSchema: { ...base.inputSchema, properties: { ...base.inputSchema.properties,
    action: {type:"string",enum:[...base.inputSchema.properties.action.enum,"suspend"]},
    wakePlanId:{type:"string"}, checkpoint:{type:"string",maxLength:2000}, exclusiveWorkFinished:{type:"boolean"},
  } },
};
