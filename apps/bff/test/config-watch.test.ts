import { describe, expect, it } from "vitest";
import { ConfigWatch } from "../src/alerts/config-watch.js";

describe("settings changed outside the panel", () => {
  const base = { tools: { profile: "coding" }, agents: { entries: { mentor: { tools: { deny: ["notion__*"] }, model: { primary: "a/x" } } } } };

  it("names the changed paths, and only the watched ones", () => {
    const watch = new ConfigWatch();
    expect(watch.check(base, false)).toEqual([]);
    expect(watch.check(base, false)).toEqual([]);
    // A model is the panel's own setting with its own screen: not watched.
    expect(watch.check({ ...base, agents: { entries: { mentor: { ...base.agents.entries.mentor, model: { primary: "b/y" } } } } }, false)).toEqual([]);
    const edited = { ...base, mcp: { servers: {} }, agents: { entries: { mentor: { tools: { deny: [] } } } } };
    expect(watch.check(edited, false)).toEqual(["agents.entries.mentor.tools", "mcp"]);
  });

  it("stays silent about a round in which the panel itself changed something", () => {
    const watch = new ConfigWatch();
    watch.check(base, false);
    expect(watch.check({ ...base, tools: { profile: "full" } }, true)).toEqual([]);
    expect(watch.check({ ...base, tools: { profile: "full" } }, false)).toEqual([]);
  });
});
