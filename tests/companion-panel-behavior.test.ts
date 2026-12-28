import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";

type Panel = Record<string, any>;
let PanelClass: new () => Panel;

beforeAll(() => {
  const source = readFileSync("custom_components/ha_lens/frontend/ha-lens-panel.js", "utf8");
  class FakeElement {
    isConnected = true;
    attachShadow() { return {}; }
  }
  PanelClass = new Function("HTMLElement", "window", "customElements", "navigator", `${source}\nreturn HaLensPanel;`)(
    FakeElement,
    { location: { origin: "http://ha.local" }, addEventListener() {}, removeEventListener() {} },
    { get: () => true, define() {} },
    { language: "en" },
  );
});

const state = (id: string, name: string, value = "on") => ({ entity_id: id, state: value, attributes: { friendly_name: name } });

function createPanel(callWS: (message: any) => Promise<any>) {
  const panel = new PanelClass();
  panel._status = { textContent: "", dataset: {} };
  panel._syncAutomations = vi.fn();
  panel._sendPending = vi.fn();
  panel._entityMetadata = async () => ({});
  const states = { a: state("automation.a", "A"), b: state("automation.b", "B") };
  panel._hass = { states, callWS };
  return { panel, states, callWS };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("companion panel behaviour", () => {
  it("does not rebuild the picker or clear messages on unrelated state changes", async () => {
    const { panel, states, callWS } = createPanel(async () => ({}));
    panel.hass = { states: { ...states }, callWS };
    await settle();
    expect(panel._syncAutomations).toHaveBeenCalledTimes(1);

    panel._setStatus("Could not read automation: boom", true);
    panel.hass = { states: { ...states, x: state("sensor.x", "X", "21.5") }, callWS };
    await settle();
    expect(panel._syncAutomations).toHaveBeenCalledTimes(1);
    expect(panel._status.textContent).toBe("Could not read automation: boom");

    panel.hass = { states: { ...states, c: state("automation.c", "C") }, callWS };
    await settle();
    expect(panel._syncAutomations).toHaveBeenCalledTimes(2);
    expect(panel._status.textContent).toBe("Could not read automation: boom");
  });

  it("ignores a slow answer for an automation that is no longer selected", async () => {
    let releaseA = (_value: unknown) => {};
    const { panel } = createPanel((message) => {
      if (message.type === "automation/config") {
        return message.entity_id === "automation.a"
          ? new Promise((resolve) => { releaseA = resolve; })
          : Promise.resolve({ config: { alias: "B" } });
      }
      return Promise.resolve([]);
    });
    panel._selected = "automation.a";
    const first = panel._loadAutomation("automation.a");
    panel._selected = "automation.b";
    await panel._loadAutomation("automation.b");
    releaseA({ config: { alias: "A" } });
    await first;
    expect(panel._pendingMessage.config.alias).toBe("B");
    expect(panel._sendPending).toHaveBeenCalledTimes(1);
  });

  it("keeps working registries when one fails and retries the failed one", async () => {
    let fail = true;
    const { panel } = createPanel(async (message) => {
      if (message.type === "config/label_registry/list" && fail) throw new Error("unavailable");
      return [message.type];
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const first = await panel._registryData();
    expect(first.areas).toEqual(["config/area_registry/list"]);
    expect(first.labels).toEqual([]);
    fail = false;
    expect((await panel._registryData()).labels).toEqual(["config/label_registry/list"]);
  });

  it("reads references and registries again on reload", async () => {
    const calls: string[] = [];
    const { panel } = createPanel(async (message) => {
      calls.push(message.type);
      return message.type === "automation/config" ? { config: { alias: "A" } } : [];
    });
    panel._selected = "automation.a";
    await panel._loadAutomation("automation.a");
    calls.length = 0;
    await panel._reload();
    expect(calls).toEqual(expect.arrayContaining(["automation/config", "search/related", "config/area_registry/list"]));
  });

  describe("stored runs", () => {
    const config = { id: "1", alias: "A", actions: [{ action: "light.turn_on", target: { entity_id: "light.a" } }] };
    const older = { ...config, actions: [] };
    const summary = (run_id: string, hour: string, extra = {}) => ({ run_id, state: "stopped", script_execution: "finished", timestamp: { start: `2026-12-27T${hour}:00:00Z` }, ...extra });
    const runs = [summary("old", "08"), summary("new", "10"), summary("skipped", "11", { not_triggered: true })];
    const setup = async (get: (message: any) => Promise<any> = async (message) => ({
      ...runs.find((run) => run.run_id === message.run_id),
      trace: { "action/0": [{ timestamp: "2026-12-27T08:00:00Z" }] },
      // Same content in a different key order is not a different version.
      config: message.run_id === "old" ? older : Object.fromEntries(Object.entries(config).reverse()),
    })) => {
      const calls: any[] = [];
      const { panel } = createPanel(async (message) => {
        calls.push(message);
        if (message.type === "automation/config") return { config };
        if (message.type === "trace/list") return runs;
        if (message.type === "trace/get") return get(message);
        return [];
      });
      const sent: any[] = [];
      panel._post = (message: any) => sent.push(message);
      panel._selected = "automation.a";
      await panel._loadAutomation("automation.a");
      return { panel, sent, calls };
    };

    it("offers real runs newest first and loads only the newest", async () => {
      const { panel, calls } = await setup();
      expect(panel._pendingMessage.runs.map((run: any) => run.runId)).toEqual(["new", "old"]);
      expect(panel._pendingMessage.trace.runId).toBe("new");
      expect(panel._pendingMessage.trace.recordedConfig).toBeNull();
      expect(calls.filter((call) => call.type === "trace/get").map((call) => call.run_id)).toEqual(["new", "skipped"]);
    });

    it("loads a chosen run and reports the version it was recorded with", async () => {
      const { panel, sent } = await setup();
      await panel._selectRun("old");
      expect(sent.at(-1)).toMatchObject({ type: "ha-lens:trace", runId: "old", trace: { runId: "old", recordedConfig: older } });
      expect(panel._pendingMessage.trace.runId).toBe("old");
    });

    it("ignores runs that were not offered", async () => {
      const { panel, sent, calls } = await setup();
      const before = calls.length;
      await panel._selectRun("skipped");
      await panel._selectRun({ evil: true });
      expect(calls.length).toBe(before);
      expect(sent).toEqual([]);
    });

    it("keeps the shown run when a stored run can no longer be read", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const { panel, sent } = await setup(async (message) => {
        if (message.run_id === "old") throw new Error("not found");
        return { ...summary(message.run_id, "10"), trace: {}, config };
      });
      await panel._selectRun("old");
      expect(sent.at(-1)).toMatchObject({ type: "ha-lens:trace", runId: "old", failed: true });
      expect(panel._pendingMessage.trace.runId).toBe("new");
    });

    it("drops a slow run after another automation was opened", async () => {
      let release = (_value: unknown) => {};
      const { panel, sent } = await setup((message) => message.run_id === "old"
        ? new Promise((resolve) => { release = resolve; })
        : Promise.resolve({ ...summary(message.run_id, "10"), trace: {}, config }));
      const pending = panel._selectRun("old");
      panel._selected = "automation.b";
      await panel._loadAutomation("automation.b");
      release({ ...summary("old", "08"), trace: {}, config });
      await pending;
      expect(sent).toEqual([]);
      expect(panel._pendingMessage.entityId).toBe("automation.b");
    });
  });
});
