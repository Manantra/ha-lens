const DEFAULT_VIEWER_URL = "/ha_lens_viewer/index.html";

class HaLensPanel extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = null;
    this._panel = null;
    this._selected = "";
    this._pendingMessage = null;
    this._messagePort = null;
    this._registryPromise = null;
    this._loadRequest = 0;
    this._loading = false;
    this._automationSignature = null;
    this._iconPathCache = new Map();
    this._automationItems = [];
    this._automationListPromise = null;
    this._diagnosticsText = "";
    this._filterQuery = "";
    this._language = "en";
    this._catalog = null;
    this._catalogPromise = null;
    this._targetOrigin = window.location.origin;
    this._channelNonce = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
    this._onWindowMessage = this._onWindowMessage.bind(this);
  }

  set hass(value) {
    const statesChanged = value?.states !== this._hass?.states;
    this._hass = value;
    this._updateMenuButton();
    const previousLanguage = this._language;
    this._language = this._normalizeLanguage(value?.locale?.language || value?.language || navigator.language);
    if (this.isConnected && previousLanguage !== this._language) {
      this._refreshLanguage();
      this._sendLocale();
    }
    if (this.isConnected && statesChanged && !this._automationListPromise) {
      void this._refreshAutomations();
    }
  }

  set panel(value) {
    this._panel = value;
    if (this.isConnected) this._applyPanelConfig();
  }

  set narrow(value) {
    this._narrow = Boolean(value);
    this.toggleAttribute("narrow", this._narrow);
    this._updateMenuButton();
  }

  connectedCallback() {
    this._render();
    window.addEventListener("message", this._onWindowMessage);
  }

  disconnectedCallback() {
    window.removeEventListener("message", this._onWindowMessage);
    this._messagePort?.close?.();
    this._messagePort = null;
  }

  /** Without Home Assistant's own header there is no other way to open the sidebar on phones. */
  _updateMenuButton() {
    if (!this._menu) return;
    this._menu.hidden = !(this._narrow || this._hass?.dockedSidebar === "always_hidden");
  }

  _viewerUrl() {
    return this._panel?.config?.viewer_url || DEFAULT_VIEWER_URL;
  }

  _normalizeLanguage(value) {
    const code = String(value || "en").trim().toLowerCase().replace(/_/g, "-").split("-")[0];
    return ["en", "de", "es", "pt", "tr", "pl", "ru"].includes(code) ? code : "en";
  }

  _t(key) {
    if (!this._catalog) return key;
    const languageIndex = this._catalog.languages?.indexOf(this._language) ?? -1;
    const translated = languageIndex >= 0 ? this._translations?.get(key)?.[languageIndex] : null;
    return typeof translated === "string" ? translated : key;
  }

  _loadLocaleCatalog() {
    if (this._catalogPromise) return this._catalogPromise;
    const version = this._panel?.config?.version || "";
    this._catalogPromise = fetch(`/ha_lens_static/i18n.json?v=${encodeURIComponent(String(version))}`, {
      credentials: "same-origin",
    })
      .then((response) => {
        if (!response.ok) throw new Error("Unable to load HA Lens translations");
        return response.json();
      })
      .then((data) => {
        if (!Array.isArray(data?.rows) || !Array.isArray(data?.languages)) throw new Error("Invalid HA Lens translations");
        this._catalog = data;
        this._translations = new Map(data.rows.map((row) => [row[0], row]));
        this._refreshLanguage();
      })
      .catch((error) => console.warn("HA Lens localization unavailable; using English", error));
    return this._catalogPromise;
  }

  _refreshLanguage() {
    if (!this._search) return;
    this._search.placeholder = this._t("Filter automations…");
    this._search.setAttribute("aria-label", this._t("Filter automations…"));
    this._version.title = this._t("Loaded HA Lens integration version") + " " + (this._panel?.config?.version || "");
    for (const [button, label] of [[this._menu, "Open sidebar"], [this._reloadButton, "Reload automation"]]) {
      button.title = this._t(label);
      button.setAttribute("aria-label", this._t(label));
    }
    this._syncAutomations();
    this._updateDiagnostics();
    this._showIdleStatus();
  }

  _showIdleStatus() {
    const chosen = this._automationItems.find((item) => item.entityId === this._selected);
    if (chosen) this._setStatus(
      chosen.name + (chosen.unavailable ? " · " + this._t("unavailable in Home Assistant") : "")
      + (this._diagnosticsText ? " · " + this._diagnosticsText : ""), Boolean(chosen.unavailable), true);
    else this._setStatus(this._automationItems.length
      ? this._t("Read-only") + " · " + this._diagnosticsText
      : this._t("No automations loaded by Home Assistant"), false, true);
  }

  _sendLocale() {
    const msg = { type: "ha-lens:locale", nonce: this._channelNonce, language: this._language };
    if (this._pendingMessage) this._pendingMessage.language = this._language;
    if (this._messagePort) this._messagePort.postMessage(msg);
    else this._frame?.contentWindow?.postMessage(msg, "*");
  }

  _updateDiagnostics() {
    const unavailable = this._automationItems.filter((item) => item.unavailable).length;
    const available = this._automationItems.length - unavailable;
    const details = [`${available} ${this._t("available")}`];
    if (unavailable) details.push(`${unavailable} ${this._t("unavailable")}`);
    details.push(`${this._automationItems.length} ${this._t("loaded by Home Assistant")}`);
    this._diagnosticsText = details.join(" · ");
  }

  _embeddedUrl() {
    const url = new URL(this._viewerUrl(), window.location.origin);
    const version = this._panel?.config?.version;
    if (version) url.searchParams.set("v", String(version));
    url.searchParams.set("embedded", "1");
    url.searchParams.set("lang", this._language);
    url.searchParams.set("channel", this._channelNonce);
    return url.toString();
  }

  _render() {
    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          width: 100%;
          height: 100vh;
          height: 100dvh;
          min-height: 100vh;
          min-height: 100dvh;
          overflow: hidden;
          color: var(--primary-text-color, #eef2ff);
          background: var(--primary-background-color, #0b0d12);
          font-family: var(--paper-font-body1_-_font-family, system-ui, sans-serif);
        }

        .shell {
          height: 100vh;
          height: 100dvh;
          min-height: 0;
          display: grid;
          grid-template-rows: auto minmax(0, 1fr);
          background: #0b0d12;
        }

        .toolbar {
          display: flex;
          align-items: center;
          gap: 12px;
          min-height: 58px;
          padding: 10px 14px;
          border-bottom: 1px solid rgba(127, 138, 160, .25);
          background: #10131a;
          box-sizing: border-box;
        }

        .brand {
          min-width: max-content;
          display: flex;
          align-items: center;
          gap: 7px;
          font-weight: 800;
          color: #eef2ff;
        }

        .brand-icon {
          width: 32px;
          height: 32px;
          flex: 0 0 32px;
          border-radius: 8px;
          object-fit: contain;
        }

        .brand-name {
          color: #eef2ff;
        }

        .brand .version {
          margin-left: 6px;
          color: #8d98af;
          font-size: 10px;
          font-weight: 750;
          letter-spacing: .02em;
        }

        .automation-search,
        select {
          flex: 1;
          min-width: 180px;
          max-width: 620px;
          height: 38px;
          border: 1px solid #343b4a;
          border-radius: 9px;
          padding: 0 10px;
          color: #e9eefc;
          background: #181d27;
          font: inherit;
        }

        .automation-search {
          max-width: 240px;
        }

        .status {
          margin-left: auto;
          color: #8d98af;
          font-size: 12px;
          text-align: right;
        }

        .tool {
          flex: 0 0 38px;
          height: 38px;
          padding: 0;
          border: 1px solid #343b4a;
          border-radius: 9px;
          color: #e9eefc;
          background: #181d27;
          font-size: 18px;
          line-height: 1;
          cursor: pointer;
        }

        .tool:disabled {
          opacity: .45;
          cursor: default;
        }

        .tool[hidden] {
          display: none;
        }

        .status[data-error="true"] {
          color: #ff9ca7;
        }

        iframe {
          display: block;
          width: 100%;
          height: 100%;
          min-height: 0;
          border: 0;
          background: #0b0d12;
        }

        @media (max-width: 720px) {
          .toolbar {
            align-items: stretch;
            flex-wrap: wrap;
          }

          .brand {
            flex: 1 0 calc(100% - 60px);
          }

          .automation-search {
            flex: 1 0 100%;
            max-width: none;
          }

          select {
            max-width: none;
          }

          .status {
            width: 100%;
            margin-left: 0;
            text-align: left;
          }
        }
      </style>
      <div class="shell">
        <div class="toolbar">
          <button class="tool menu" type="button" hidden>☰</button>
          <div class="brand"><img class="brand-icon" src="/ha_lens_static/brand/icon.png" alt="" aria-hidden="true" /><span class="brand-name">HA Lens</span><small class="version"></small></div>
          <input class="automation-search" type="search" placeholder="Filter automations…" aria-label="Filter automations" />
          <select aria-label="Home Assistant automation">
            <option value="">Select an automation…</option>
          </select>
          <button class="tool reload" type="button" disabled>⟳</button>
          <div class="status">Read-only · select an automation</div>
        </div>
        <iframe title="HA Lens automation analyzer" sandbox="allow-scripts allow-downloads"></iframe>
      </div>
    `;

    this._search = this.shadowRoot.querySelector(".automation-search");
    this._select = this.shadowRoot.querySelector("select");
    this._status = this.shadowRoot.querySelector(".status");
    this._menu = this.shadowRoot.querySelector(".menu");
    this._reloadButton = this.shadowRoot.querySelector(".reload");
    this._updateMenuButton();
    this._menu.addEventListener("click", () =>
      this.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true })));
    this._reloadButton.addEventListener("click", () => void this._reload());
    this._version = this.shadowRoot.querySelector(".version");
    this._brandIcon = this.shadowRoot.querySelector(".brand-icon");
    this._frame = this.shadowRoot.querySelector("iframe");
    this._language = this._normalizeLanguage(this._hass?.locale?.language || this._hass?.language || navigator.language);

    this._search.addEventListener("input", () => {
      this._filterQuery = this._search.value.trim().toLocaleLowerCase();
      this._syncAutomations();
    });

    this._select.addEventListener("change", () => {
      this._selected = this._select.value;
      if (this._selected) void this._loadAutomation(this._selected);
    });

    this._frame.addEventListener("load", () => this._bootstrapViewerChannel());
    this._applyPanelConfig();
    void this._loadLocaleCatalog();
    void this._refreshAutomations();
  }

  _applyPanelConfig() {
    if (!this._frame) return;
    const version = this._panel?.config?.version;
    if (this._version) {
      this._version.textContent = version ? "v" + String(version) : "";
      if (this._brandIcon && version) this._brandIcon.src = `/ha_lens_static/brand/icon.png?v=${encodeURIComponent(String(version))}`;
      this._version.title = version ? this._t("Loaded HA Lens integration version") + " " + String(version) : "";
    }
    const viewerUrl = new URL(this._viewerUrl(), window.location.origin);
    this._targetOrigin = viewerUrl.origin;
    const nextUrl = this._embeddedUrl();
    if (this._frame.src !== nextUrl) this._frame.src = nextUrl;
  }

  _automations() {
    return this._automationItems;
  }

  async _refreshAutomations() {
    if (!this._hass?.states) return;
    if (this._automationListPromise) return this._automationListPromise;

    this._automationListPromise = Promise.resolve()
      .then(() => {
        const states = Object.values(this._hass.states || {})
          .filter((state) => typeof state?.entity_id === "string" && state.entity_id.startsWith("automation."));

        const items = states
          .map((state) => ({
            entityId: state.entity_id,
            name: state.attributes?.friendly_name || state.entity_id,
            unavailable: state.state === "unavailable",
          }))
          .sort((left, right) => left.name.localeCompare(right.name));

        // Home Assistant hands over a new state object for every state change of any entity.
        // Rebuilding the picker each time would close it and wipe messages such as errors.
        const signature = JSON.stringify(items);
        if (signature === this._automationSignature) return;
        this._automationSignature = signature;
        this._automationItems = items;

        this._updateDiagnostics();
        this._syncAutomations();
        if (!this._loading && !this._stickyStatus) this._showIdleStatus();
      })
      .catch((error) => {
        console.error("HA Lens could not list automations", error);
        const message = error?.message || error?.code || String(error);
        this._setStatus(`${this._t("Could not list automations")}: ${message}`, true);
        this._automationItems = [];
        this._automationSignature = null;
        this._syncAutomations();
      })
      .finally(() => {
        this._automationListPromise = null;
      });

    return this._automationListPromise;
  }

  _syncAutomations() {
    if (!this._select) return;
    const automations = this._automations();
    const previous = this._selected || this._select.value;
    const query = this._filterQuery;
    const visible = query
      ? automations.filter((automation) =>
          automation.name.toLocaleLowerCase().includes(query)
          || automation.entityId.toLocaleLowerCase().includes(query)
        )
      : automations;

    this._select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = !automations.length
      ? this._t("No automations found")
      : visible.length
        ? this._t("Select an automation…")
        : this._t("No matching automations");
    this._select.append(placeholder);

    for (const automation of visible) {
      const option = document.createElement("option");
      option.value = automation.entityId;
      option.textContent = automation.unavailable ? `⚠ ${automation.name}` : automation.name;
      if (automation.unavailable) option.title = this._t("Home Assistant reports this automation as unavailable");
      this._select.append(option);
    }

    if (visible.some((automation) => automation.entityId === previous)) {
      this._select.value = previous;
      this._selected = previous;
    }
  }

  async _automationConfig(entityId) {
    if (!this._hass?.callWS) throw new Error(this._t("Home Assistant WebSocket API is unavailable."));
    const response = await this._hass.callWS({
      type: "automation/config",
      entity_id: entityId,
    });
    const config = response?.config;
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      throw new Error(`${this._t("Home Assistant did not return a readable config for")} ${entityId}.`);
    }
    return config;
  }

  async _automationRelated(entityId) {
    if (!this._hass?.callWS) return {};
    return this._hass.callWS({
      type: "search/related",
      item_type: "automation",
      item_id: entityId,
    }).catch((error) => {
      console.warn("HA Lens could not load Home Assistant related references", error);
      return {};
    });
  }

  _compactString(value, maxLength = 600) {
    if (value == null) return null;
    const text = String(value);
    return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
  }

  _compactTarget(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const output = {};
    for (const key of ["entity_id", "device_id", "area_id", "floor_id", "label_id"]) {
      const raw = value[key];
      const values = (Array.isArray(raw) ? raw : [raw])
        .filter((item) => typeof item === "string" && item.length > 0)
        .slice(0, 100)
        .map((item) => this._compactString(item, 300));
      if (values.length) output[key] = values;
    }
    return Object.keys(output).length ? output : null;
  }

  _compactTraceResult(value) {
    if (value == null || typeof value !== "object" || Array.isArray(value)) {
      if (["string", "number", "boolean"].includes(typeof value)) return value;
      return null;
    }

    const output = {};
    if (typeof value.result === "boolean") output.result = value.result;
    if (["string", "number", "boolean"].includes(typeof value.choice)) {
      output.choice = typeof value.choice === "string" ? this._compactString(value.choice, 160) : value.choice;
    }
    if (typeof value.timeout === "boolean") output.timeout = value.timeout;
    if (typeof value.enabled === "boolean") output.enabled = value.enabled;
    if (["string", "number", "boolean"].includes(typeof value.stop)) output.stop = this._compactString(value.stop, 300);
    if (["string", "number", "boolean"].includes(typeof value.delay)) output.delay = this._compactString(value.delay, 160);
    if (value.wait && typeof value.wait === "object" && typeof value.wait.completed === "boolean") {
      output.wait = { completed: value.wait.completed };
    }
    if (typeof value.domain === "string") output.domain = this._compactString(value.domain, 120);
    if (typeof value.service === "string") output.service = this._compactString(value.service, 120);
    const target = this._compactTarget(value.target);
    if (target) output.target = target;
    return Object.keys(output).length ? output : null;
  }

  _isDirectScriptAction(value) {
    return (
      typeof value === "string"
      && value.startsWith("script.")
      && !["script.turn_on", "script.turn_off", "script.toggle", "script.reload"].includes(value)
    );
  }

  /** Mirrors the static extraction of the viewer so that every listed entity gets metadata. */
  _collectEntityIds(value, output = new Set()) {
    if (typeof value === "string") {
      if (!/[{\[|(.]/.test(value)) return output;
      const helper = "states|is_state|is_state_attr|state_attr|state_translated|state_attr_translated|has_value|expand|device_id|device_name|area_id|area_name|floor_id|floor_name|labels|config_entry_id|is_hidden_entity";
      const quoted = "[\"']([a-z_][a-z0-9_]*\\.[a-z0-9_]+)[\"']";
      for (const source of [
        `\\b(?:${helper})\\(\\s*${quoted}`,
        `\\bstates\\[\\s*${quoted}\\s*\\]`,
        `${quoted}\\s*\\|\\s*(?:${helper})\\b`,
      ]) {
        for (const match of value.matchAll(new RegExp(source, "gi"))) output.add(match[1]);
      }
      for (const pattern of [/\bexpand\(([^)]*)\)/gi, /\[([^\]]*)\]\s*\|\s*expand\b/gi]) {
        for (const match of value.matchAll(pattern)) {
          for (const entity of match[1].matchAll(new RegExp(quoted, "gi"))) output.add(entity[1]);
        }
      }
      for (const match of value.matchAll(/\bstates\.([a-z0-9_]+)\.([a-z0-9_]+)\b/gi)) {
        output.add(`${match[1]}.${match[2]}`);
      }
      return output;
    }

    if (Array.isArray(value)) {
      for (const item of value) this._collectEntityIds(item, output);
      return output;
    }

    if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (["entity_id", "at", "above", "below", "zone", "scene", "entity"].includes(key)) {
          for (const item of Array.isArray(child) ? child : [child]) {
            if (typeof item !== "string") continue;
            for (const id of item.split(",").map((part) => part.trim())) {
              if (
                /^[a-z_][a-z0-9_]*\.[a-z0-9_]+$/i.test(id)
                || (key === "entity_id" && /^[a-f0-9]{20,}$/i.test(id))
              ) {
                output.add(id);
              }
            }
          }
        }
        if ((key === "action" || key === "service") && this._isDirectScriptAction(child)) {
          output.add(child);
        }
        this._collectEntityIds(child, output);
      }
    }

    return output;
  }

  async _registryData() {
    if (!this._hass?.callWS) return { areas: [], devices: [], entities: [], floors: [], labels: [] };

    if (!this._registryPromise) {
      const requests = {
        areas: { type: "config/area_registry/list" },
        devices: { type: "config/device_registry/list" },
        entities: { type: "config/entity_registry/list" },
        floors: { type: "config/floor_registry/list" },
        labels: { type: "config/label_registry/list" },
      };
      let complete = true;
      const promise = Promise.all(Object.entries(requests).map(async ([key, request]) => {
        try {
          return [key, await this._hass.callWS(request)];
        } catch (error) {
          complete = false;
          console.warn(`HA Lens could not load ${request.type}`, error);
          return [key, []];
        }
      })).then((entries) => {
        // Try failed registries again next time instead of caching the gap.
        if (!complete && this._registryPromise === promise) this._registryPromise = null;
        return Object.fromEntries(entries);
      });
      this._registryPromise = promise;
      return promise;
    }

    return this._registryPromise;
  }

  /** JSON with sorted keys, so that key order does not count as a difference. */
  _canonical(value) {
    return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([left], [right]) => (left < right ? -1 : 1)))
      : item);
  }

  async _traceDetails(itemId, summary, config = null) {
    if (!summary?.run_id) return null;
    const extended = await this._hass.callWS({
      type: "trace/get",
      domain: "automation",
      item_id: itemId,
      run_id: summary.run_id,
    });

    const traceEntries = Object.entries(extended?.trace || {});
    const allSteps = traceEntries
      .flatMap(([path, entries]) =>
        (Array.isArray(entries) ? entries : []).map((entry, occurrence) => {
          const repeatIndex = entry?.changed_variables?.repeat?.index;
          return {
            path: this._compactString(path, 500),
            occurrence,
            repeatIndex: Number.isInteger(repeatIndex) && repeatIndex > 0 ? repeatIndex : null,
            timestamp: entry?.timestamp || null,
            error: this._compactString(entry?.error, 1000),
            result: this._compactTraceResult(entry?.result),
            targets: this._compactTarget(entry?.result?.params?.target ?? entry?.result?.target),
          };
        })
      )
      .sort((left, right) => {
        const timeOrder = String(left.timestamp || "").localeCompare(String(right.timestamp || ""));
        return timeOrder || left.path.localeCompare(right.path) || left.occurrence - right.occurrence;
      });

    const stepLimit = 2000;
    const recorded = extended?.config;
    const configChanged = Boolean(config && recorded && typeof recorded === "object"
      && this._canonical(recorded) !== this._canonical(config));
    return {
      runId: extended?.run_id || summary.run_id,
      state: this._compactString(extended?.state || summary?.state, 120),
      scriptExecution: this._compactString(extended?.script_execution ?? summary?.script_execution, 120),
      startedAt: extended?.timestamp?.start || summary?.timestamp?.start || null,
      finishedAt: extended?.timestamp?.finish || summary?.timestamp?.finish || null,
      lastStep: this._compactString(extended?.last_step ?? summary?.last_step, 500),
      error: this._compactString(extended?.error || summary?.error, 1000),
      notTriggered: Boolean(extended?.not_triggered ?? summary?.not_triggered),
      paths: traceEntries.slice(0, stepLimit).map(([path]) => this._compactString(path, 500)),
      steps: allSteps.slice(0, stepLimit),
      truncated: allSteps.length > stepLimit || traceEntries.length > stepLimit,
      recordedConfig: configChanged ? recorded : null,
    };
  }

  async _latestTraces(automation) {
    if (!this._hass?.callWS) {
      return { execution: null, diagnostic: null, unavailableReason: "websocket_unavailable" };
    }
    if (!automation?.automationId) {
      // Home Assistant 2026.10.1 deliberately does not store automation traces
      // when the automation has no config ID (core #185161).
      return { execution: null, diagnostic: null, unavailableReason: "automation_without_id" };
    }

    try {
      const itemId = String(automation.automationId);
      const traces = await this._hass.callWS({
        type: "trace/list",
        domain: "automation",
        item_id: itemId,
      });
      if (!Array.isArray(traces) || !traces.length) {
        return { execution: null, diagnostic: null, unavailableReason: null };
      }

      const ordered = [...traces].sort((left, right) =>
        String(right?.timestamp?.start || "").localeCompare(String(left?.timestamp?.start || ""))
      );

      const executionSummary = ordered.find((summary) => summary?.not_triggered !== true) || null;
      const diagnosticSummary = ordered.find((summary) => summary?.not_triggered === true) || null;

      const [execution, diagnostic] = await Promise.all([
        executionSummary ? this._traceDetails(itemId, executionSummary, automation.config) : null,
        diagnosticSummary ? this._traceDetails(itemId, diagnosticSummary) : null,
      ]);

      return {
        execution: execution?.notTriggered ? null : execution,
        diagnostic: diagnostic?.notTriggered ? diagnostic : null,
        unavailableReason: null,
        runs: ordered.filter((summary) => summary?.run_id && summary.not_triggered !== true).slice(0, 50).map((summary) => ({
          runId: String(summary.run_id),
          startedAt: summary.timestamp?.start || null,
          state: this._compactString(summary.state, 120),
          scriptExecution: this._compactString(summary.script_execution, 120),
        })),
      };
    } catch (error) {
      console.warn("HA Lens could not load automation traces", error);
      return { execution: null, diagnostic: null, unavailableReason: "trace_api_error" };
    }
  }

  _cacheIcon(key, value) {
    if (this._iconPathCache.has(key)) this._iconPathCache.delete(key);
    this._iconPathCache.set(key, value);
    while (this._iconPathCache.size > 512) {
      const oldestKey = this._iconPathCache.keys().next().value;
      this._iconPathCache.delete(oldestKey);
    }
  }

  async _mapLimit(items, limit, mapper) {
    const results = new Array(items.length);
    let cursor = 0;
    const worker = async () => {
      while (cursor < items.length) {
        const index = cursor++;
        results[index] = await mapper(items[index], index);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
    return results;
  }

  async _readResolvedIcon(element, timeoutMs = 2500) {
    const started = Date.now();

    while (Date.now() - started < timeoutMs) {
      try {
        if (element.updateComplete) await Promise.race([
          element.updateComplete,
          new Promise((resolve) => setTimeout(resolve, 80)),
        ]);
      } catch (_error) {
        // Ignore render-cycle errors and keep polling until timeout.
      }

      const directSvg = element.shadowRoot?.querySelector("ha-svg-icon");
      const nestedHaIcon = element.shadowRoot?.querySelector("ha-icon");
      const nestedSvg = nestedHaIcon?.shadowRoot?.querySelector("ha-svg-icon");
      const svgIcon = nestedSvg || directSvg;

      if (svgIcon?.path) {
        return {
          icon: nestedHaIcon?.icon || element.icon || null,
          path: svgIcon.path,
          secondaryPath: svgIcon.secondaryPath || null,
          viewBox: svgIcon.viewBox || "0 0 24 24",
        };
      }

      await new Promise((resolve) => setTimeout(resolve, 30));
    }

    return null;
  }

  async _resolveEntityIcon(state, iconOverride) {
    const entityId = state?.entity_id || "";
    const stateValue = state?.state || "";
    const deviceClass = state?.attributes?.device_class || "";
    const cacheKey = [entityId, stateValue, deviceClass, iconOverride || ""].join("|");
    if (this._iconPathCache.has(cacheKey)) return this._iconPathCache.get(cacheKey);

    let element = null;
    if (state && customElements.get("ha-state-icon")) {
      element = document.createElement("ha-state-icon");
      element.stateObj = state;
      if (iconOverride) element.icon = iconOverride;
    } else if (iconOverride && customElements.get("ha-icon")) {
      element = document.createElement("ha-icon");
      element.icon = iconOverride;
    }

    if (!element) {
      this._cacheIcon(cacheKey, null);
      return null;
    }

    element.setAttribute("aria-hidden", "true");
    element.style.cssText = "position:absolute;left:-10000px;top:-10000px;width:24px;height:24px;visibility:hidden;pointer-events:none;";
    this.shadowRoot.append(element);

    try {
      const resolved = await this._readResolvedIcon(element);
      this._cacheIcon(cacheKey, resolved);
      return resolved;
    } finally {
      element.remove();
    }
  }

  _deviceAreaId(device, devicesById) {
    let current = device;
    const visited = new Set();
    for (let depth = 0; current && depth < 8; depth += 1) {
      if (current.area_id) return current.area_id;
      if (!current.parent_device_id || visited.has(current.parent_device_id)) break;
      visited.add(current.parent_device_id);
      current = devicesById.get(current.parent_device_id);
    }
    return null;
  }

  async _entityMetadata(config, related = {}, registryData = null) {
    const entityIds = this._collectEntityIds(config);
    for (const entityId of related?.entity || []) {
      if (typeof entityId === "string") entityIds.add(entityId);
    }
    const { areas, devices, entities } = registryData || await this._registryData();

    const areasById = new Map(areas.map((area) => [area.area_id, area]));
    const devicesById = new Map(devices.map((device) => [device.id, device]));
    const entitiesById = new Map(entities.map((entity) => [entity.entity_id, entity]));
    const entitiesByRegistryId = new Map(
      entities
        .filter((entity) => typeof entity.id === "string" && entity.id)
        .map((entity) => [entity.id, entity])
    );

    const entries = await this._mapLimit([...entityIds].slice(0, 5000), 6, async (entityId) => {
      const registry = entitiesById.get(entityId) || entitiesByRegistryId.get(entityId);
      const resolvedEntityId = registry?.entity_id || (/^[a-z0-9_]+\.[a-z0-9_]+$/i.test(entityId) ? entityId : null);
      const state = resolvedEntityId ? this._hass?.states?.[resolvedEntityId] : null;
      const device = registry?.device_id ? devicesById.get(registry.device_id) : null;
      const areaId = registry?.area_id || this._deviceAreaId(device, devicesById);
      const area = areaId ? areasById.get(areaId) : null;

      const iconOverride = registry?.icon || state?.attributes?.icon || null;
      const resolvedIcon = await this._resolveEntityIcon(state, iconOverride);
      return [entityId, {
        entityId: resolvedEntityId,
        name: registry?.name || state?.attributes?.friendly_name || registry?.original_name || resolvedEntityId || entityId,
        icon: resolvedIcon?.icon || iconOverride,
        iconPath: resolvedIcon?.path || null,
        iconSecondaryPath: resolvedIcon?.secondaryPath || null,
        iconViewBox: resolvedIcon?.viewBox || null,
        area: area?.name || null,
        device: device?.name_by_user || device?.name || null,
      }];
    });

    return Object.fromEntries(entries);
  }

  _targetIds(config, related = {}) {
    const kinds = {
      entity: new Set(related?.entity || []),
      device: new Set(related?.device || []),
      area: new Set(related?.area || []),
      floor: new Set(related?.floor || []),
      label: new Set(related?.label || []),
    };
    const keyMap = {
      entity_id: "entity",
      device_id: "device",
      area_id: "area",
      floor_id: "floor",
      label_id: "label",
    };
    const visit = (value) => {
      if (Array.isArray(value)) {
        value.forEach(visit);
        return;
      }
      if (!value || typeof value !== "object") return;
      for (const [key, child] of Object.entries(value)) {
        const kind = keyMap[key];
        if (kind) {
          const values = Array.isArray(child) ? child : [child];
          for (const id of values) {
            if (typeof id === "string" && id.length <= 300) kinds[kind].add(id);
          }
        }
        visit(child);
      }
    };
    visit(config);
    return kinds;
  }

  _relatedWithRuntimeTargets(related = {}, traces = {}) {
    const output = Object.fromEntries(
      Object.entries(related || {}).map(([kind, ids]) => [kind, Array.isArray(ids) ? [...ids] : []])
    );
    const keyMap = {
      entity_id: "entity",
      device_id: "device",
      area_id: "area",
      floor_id: "floor",
      label_id: "label",
    };
    const seen = new Map(Object.entries(output).map(([kind, ids]) => [kind, new Set(ids)]));
    for (const trace of [traces?.execution, traces?.diagnostic].filter(Boolean)) {
      for (const step of trace?.steps || []) {
        for (const [targetKey, ids] of Object.entries(step?.targets || {})) {
          const kind = keyMap[targetKey];
          if (!kind || !Array.isArray(ids)) continue;
          const set = seen.get(kind) || new Set();
          for (const id of ids) {
            if (typeof id === "string" && id.length <= 300) set.add(id);
          }
          seen.set(kind, set);
        }
      }
    }
    for (const [kind, ids] of seen) output[kind] = [...ids].slice(0, 5000);
    return output;
  }

  _targetMetadata(config, related, registryData, entityMetadata) {
    const ids = this._targetIds(config, related);
    const areas = new Map((registryData?.areas || []).map((item) => [item.area_id, item]));
    const devices = new Map((registryData?.devices || []).map((item) => [item.id, item]));
    const floors = new Map((registryData?.floors || []).map((item) => [item.floor_id, item]));
    const labels = new Map((registryData?.labels || []).map((item) => [item.label_id, item]));
    const output = {};
    const add = (kind, id, name) => {
      output[kind] ||= {};
      output[kind][id] = { name: this._compactString(name || id, 300) };
    };

    for (const id of [...ids.entity].slice(0, 5000)) add("entity", id, entityMetadata?.[id]?.name || id);
    for (const id of [...ids.device].slice(0, 5000)) {
      const item = devices.get(id);
      add("device", id, item?.name_by_user || item?.name || id);
    }
    for (const id of [...ids.area].slice(0, 5000)) add("area", id, areas.get(id)?.name || id);
    for (const id of [...ids.floor].slice(0, 5000)) add("floor", id, floors.get(id)?.name || id);
    for (const id of [...ids.label].slice(0, 5000)) add("label", id, labels.get(id)?.name || id);
    return output;
  }

  async _reload() {
    if (!this._selected) return;
    this._registryPromise = null;
    await this._loadAutomation(this._selected);
  }

  async _loadAutomation(entityId) {
    const request = ++this._loadRequest;
    this._runContext = null;
    const isCurrent = () => request === this._loadRequest;
    if (this._reloadButton) this._reloadButton.disabled = false;
    if (!this._hass?.callWS) {
      this._setStatus(this._t("Home Assistant WebSocket API is unavailable."), true);
      return;
    }

    this._loading = true;
    this._setStatus(this._t("Loading automation…"), false);

    try {
      const selected = this._automations().find((automation) => automation.entityId === entityId);
      const config = await this._automationConfig(entityId);
      const automationId = config?.id != null ? String(config.id) : null;
      const [related, traces, registryData] = await Promise.all([
        this._automationRelated(entityId),
        this._latestTraces({ automationId, config }),
        this._registryData(),
      ]);
      const resolvedReferences = this._relatedWithRuntimeTargets(related, traces);
      const entityMetadata = await this._entityMetadata(config, resolvedReferences, registryData);
      const targetMetadata = this._targetMetadata(config, resolvedReferences, registryData, entityMetadata);
      // Another automation was picked meanwhile; its answer must not be overwritten.
      if (!isCurrent()) return;

      this._pendingMessage = {
        type: "ha-lens:automation",
        version: 2,
        entityId,
        config,
        entityMetadata,
        targetMetadata,
        automationReferences: resolvedReferences,
        trace: traces.execution,
        runs: traces.runs || [],
        triggerDiagnostic: traces.diagnostic,
        traceUnavailableReason: traces.unavailableReason,
        homeAssistantUnavailable: Boolean(selected?.unavailable),
        homeAssistantVersion: this._compactString(this._hass?.config?.version, 80),
        language: this._language,
      };

      this._runContext = { itemId: automationId, config, related, diagnostic: traces.diagnostic, registryData };
      this._sendPending();
      this._showIdleStatus();
    } catch (error) {
      if (!isCurrent()) return;
      console.error("HA Lens could not load the automation", error);
      const message =
        error?.message
        || error?.code
        || (typeof error === "string" ? error : null)
        || "Unknown Home Assistant WebSocket error";
      this._setStatus(`${this._t("Could not read automation")}: ${message}`, true);
    } finally {
      if (isCurrent()) this._loading = false;
    }
  }

  /** Load one of the offered runs; the viewer asks for it by ID. */
  async _selectRun(runId) {
    const context = this._runContext;
    const opened = this._pendingMessage;
    const summary = opened?.runs?.find((run) => run.runId === runId);
    if (!context || !summary) return;
    const request = this._runRequest = (this._runRequest || 0) + 1;
    const isCurrent = () => request === this._runRequest && context === this._runContext;

    let update = { failed: true };
    try {
      const trace = await this._traceDetails(context.itemId, { run_id: runId }, context.config);
      const automationReferences = this._relatedWithRuntimeTargets(context.related, { execution: trace, diagnostic: context.diagnostic });
      const entityMetadata = await this._entityMetadata(context.config, automationReferences, context.registryData);
      const targetMetadata = this._targetMetadata(context.config, automationReferences, context.registryData, entityMetadata);
      update = { trace, automationReferences, entityMetadata, targetMetadata };
    } catch (error) {
      console.warn("HA Lens could not load the selected run", error);
    }
    if (!isCurrent()) return;
    // Keep the choice when the viewer reconnects.
    if (!update.failed) this._pendingMessage = { ...this._pendingMessage, ...update };
    this._post({ type: "ha-lens:trace", version: 2, runId, ...update });
  }

  _onViewerMessage(data) {
    if (data?.type === "ha-lens:ready") this._sendPending();
    if (data?.type === "ha-lens:select-run" && typeof data.runId === "string") void this._selectRun(data.runId);
  }

  _bootstrapViewerChannel() {
    if (!this._frame?.contentWindow) return;
    if (typeof MessageChannel !== "function") {
      this._sendPending();
      return;
    }

    this._messagePort?.close?.();
    const channel = new MessageChannel();
    this._messagePort = channel.port1;
    this._messagePort.onmessage = (event) => {
      if (event.data?.nonce !== this._channelNonce) return;
      this._onViewerMessage(event.data);
    };
    this._messagePort.start?.();

    this._frame.contentWindow.postMessage(
      { type: "ha-lens:channel", version: 3, nonce: this._channelNonce },
      "*",
      [channel.port2],
    );
  }

  _sendPending() {
    if (this._pendingMessage) this._post(this._pendingMessage);
  }

  _post(content) {
    if (!this._frame?.contentWindow) return;
    const message = { ...content, nonce: this._channelNonce };
    if (this._messagePort) {
      this._messagePort.postMessage(message);
      return;
    }
    // Legacy/fallback path for browsers without MessageChannel support.
    this._frame.contentWindow.postMessage(message, "*");
  }

  _onWindowMessage(event) {
    if (!this._frame?.contentWindow || event.source !== this._frame.contentWindow) return;
    if (event.data?.nonce !== this._channelNonce) return;
    if (event.data?.type === "ha-lens:channel-request") {
      this._bootstrapViewerChannel();
      return;
    }
    this._onViewerMessage(event.data);
  }

  _setStatus(message, error, idle = false) {
    // An idle status may be replaced by list updates; an error stays until the next action.
    this._stickyStatus = Boolean(error) && !idle;
    if (!this._status) return;
    this._status.textContent = message;
    this._status.dataset.error = error ? "true" : "false";
  }
}

if (!customElements.get("ha-lens-panel")) {
  customElements.define("ha-lens-panel", HaLensPanel);
}
