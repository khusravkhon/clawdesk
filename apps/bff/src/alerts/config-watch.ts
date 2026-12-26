// The main agent may edit OpenClaw's settings itself (it changed another agent's tool rights on 26.12.2026), and
// the owner learned of it only from the agent's own report. The panel cannot stop that without taking the agent's
// shell away, so it tells the owner: the parts of the config that decide what agents may do are compared from
// one check to the next, and a difference the panel did not make is an alert.

type Config = {
  tools?: unknown;
  mcp?: unknown;
  plugins?: { allow?: unknown; deny?: unknown };
  agents?: { entries?: Record<string, { tools?: unknown; sandbox?: unknown; [other: string]: unknown }> };
};

/** Path → value as text, for every watched part that is set. */
export function watchedParts(config: Config): Record<string, string> {
  const parts: [string, unknown][] = [
    ["tools", config.tools],
    ["mcp", config.mcp],
    ["plugins.allow", config.plugins?.allow],
    ["plugins.deny", config.plugins?.deny],
    ...Object.entries(config.agents?.entries ?? {}).flatMap(([id, entry]): [string, unknown][] => [
      [`agents.entries.${id}.tools`, entry?.tools],
      [`agents.entries.${id}.sandbox`, entry?.sandbox],
    ]),
  ];
  return Object.fromEntries(parts.filter(([, value]) => value !== undefined).map(([path, value]) => [path, JSON.stringify(value)]));
}

export class ConfigWatch {
  #before: Record<string, string> | null = null;

  /**
   * The watched paths that differ from the last check. Empty on the first check, and when the panel itself sent
   * a change in between: its own writes are not told apart from the agent's then, so that round is skipped.
   */
  check(config: Config, panelChanged: boolean): string[] {
    const now = watchedParts(config);
    const before = this.#before;
    this.#before = now;
    if (!before || panelChanged) return [];
    return [...new Set([...Object.keys(before), ...Object.keys(now)])].filter((path) => before[path] !== now[path]).sort();
  }
}
