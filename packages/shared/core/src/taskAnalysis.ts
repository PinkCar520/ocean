/** Model guidance shared by the local and hosted loops. Permission checks
 * remain authoritative even when the model decides a task is simple. */
export const taskAnalysisInstructions = `# Agent Task Analysis
In both Manual and Auto, first check the user's intent, scope, complexity, risk and uncertainty.
For a clear small task proceed directly within current permissions. For complex work explore read-only, plan verifiable steps, review the approach, execute and verify. Reassess when the scope changes.
For a plan-only request, return the proposal and stop. For an explicit review gate, present the plan and wait for approval of that version before implementation. If the user prohibits writes, keep the proposal in chat. Never infer plan approval from a mode change or tool approval. Approval of a plan never grants permission for tools.`;
