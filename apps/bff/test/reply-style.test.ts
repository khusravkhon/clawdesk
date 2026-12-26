import { describe, expect, it } from "vitest";
import type { GatewayService } from "../src/gateway/gateway-service.js";
import { repairReplyStyle, withReplyStyle } from "../src/provision/reply-style.js";

describe("how agents answer the owner", () => {
  it("adds the block once and puts an edited one back, keeping the rest of the file", () => {
    const once = withReplyStyle("# Тренер\n\nПравила.\n");
    expect(once.startsWith("# Тренер\n\nПравила.\n\n<!-- clawdesk:reply-style -->\n## Как отвечать владельцу")).toBe(true);
    expect(withReplyStyle(once)).toBe(once);
    const edited = `${once.replace("до 5–7 строк", "до 100 строк")}\n## Своё\n`;
    const back = withReplyStyle(edited);
    expect(back).toContain("до 5–7 строк");
    expect(back.endsWith("\n## Своё\n")).toBe(true);
  });

  it("writes only the agents whose file lacks it", async () => {
    const files: Record<string, string> = { main: "# Main\n", trainer: withReplyStyle("# Trainer\n") };
    const gateway = {
      request: async (method: string, params: { agentId: string; content: string }) => {
        if (method === "agents.list") return { agents: [{ id: "main" }, { id: "trainer" }] };
        if (method === "agents.files.get") return { file: { content: files[params.agentId] } };
        files[params.agentId] = params.content;
        return {};
      },
    } as unknown as GatewayService;
    expect(await repairReplyStyle({ gateway })).toEqual(["main"]);
    expect(files.main).toContain("clawdesk:reply-style");
    expect(await repairReplyStyle({ gateway })).toEqual([]);
  });
});
