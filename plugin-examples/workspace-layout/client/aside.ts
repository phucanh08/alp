import type { PluginClientContext } from "@alp/plugin/client";

/** `/aside <message>` asks a child agent, whose chat opens as a tab in the Explorer. */
export function addAsideCommand(client: PluginClientContext) {
  client.addSlashCommand({
    name: "aside",
    description: "Ask a side question without interrupting this agent",
    argumentHint: "<message>",
    context: "agent",
    async onSubmit({ args, agent, workspace, alp, workspaceLayout }) {
      if (!agent.model) throw new Error("This agent has no model to start an aside with");
      const aside = await alp.workspaces.ref(workspace.id).agents.create({
        config: { provider: `${agent.provider}/${agent.model}` },
        // A child agent: Alp does not open a main-pane tab for it by itself.
        parent: agent.id,
        prompt: args,
      });
      workspaceLayout.open(
        { panelId: "alp/agent", params: { agentId: aside.id } },
        { placement: { type: "explorer" } },
      );
    },
  });
}
