# HA Lens Home Assistant companion

The HA Lens companion is intentionally read-only and admin-only.

## What it does

- Adds **HA Lens** to the Home Assistant sidebar.
- Lists loaded `automation.*` entities from Home Assistant state.
- Fetches only the selected automation using Home Assistant's official `automation/config` WebSocket command.
- Resolves referenced entities, devices, areas, floors and labels with official `search/related` plus local registries.
- Marks Home Assistant automations that are `unavailable` while still allowing their raw configuration to be inspected when `automation/config` is available.
- Handles child-device area inheritance when registry metadata is available.
- Resolves native Home Assistant entity icons and passes only SVG path data to the viewer.
- Loads the latest real automation execution and the latest `not_triggered` trigger diagnostic separately.
- Shows resolved runtime service targets from the Home Assistant trace where available.
- Provides the Trace inspector, Structure/Last run coverage, readable runtime breadcrumbs, repeat iteration counts and parallel branch coverage.
- Captures a local Diff baseline and compares local YAML edits without registering any write command.
- Saves and opens local HA Lens snapshots containing only automation YAML plus minimal snapshot metadata; traces and registry metadata are not exported.
- Offers opt-in local lint checks whose findings are advisory and separate from Home Assistant validation.
- Shows the connected Home Assistant version and explains when Last run data is unavailable because a 2026.10.1 automation has no configuration ID.
- Keeps templated targets marked as runtime-resolved and understands 2026.10 Triggered by generated/shared/dangling ID semantics.
- Does not register a Home Assistant action/service that can modify or execute an automation.

## Architecture

```text
Home Assistant admin panel
  ├─ hass.states → automation picker
  ├─ automation/config → selected config only
  ├─ search/related → HA-resolved references
  ├─ entity/device/area/floor/label registries → friendly metadata
  ├─ trace/list + trace/get → execution + trigger diagnostic
  └─ compact + bounded MessageChannel payload + random nonce
            ↓
  sandboxed bundled HA Lens viewer
  /ha_lens_static/app/index.html
```

The compiled visualizer is shipped inside `custom_components/ha_lens/frontend/app`. It therefore works without GitHub Pages and does not need an external HA Lens backend.

The viewer iframe is sandboxed without `allow-same-origin`. Because a sandboxed iframe has an opaque origin, its bundled HTML/JS/CSS is served from the dedicated read-only `/ha_lens_viewer/` endpoint with CORS enabled; this endpoint exposes only static viewer files, never Home Assistant data or credentials. Parent/child data uses a per-instance nonce-authenticated MessageChannel when supported; the window-message path remains only as a nonce-checked compatibility/bootstrap fallback. Incoming trace/reference metadata is schema-filtered and bounded before use.

## Language and localization

HA Lens adopts Home Assistant's active user-interface language (`hass.locale.language`). Supported languages are **English, German, Spanish, Portuguese, Turkish, Polish, and Russian**; regional variants such as `de-DE` and `pt-BR` use their base language. Unsupported languages use English. A change of the Home Assistant UI language updates the viewer over the authenticated, nonce-checked message channel without modifying automation YAML or saving a preference.

The embedded panel and React viewer share the same offline translation catalogue bundled in `custom_components/ha_lens/frontend/i18n.json`. The standalone web viewer also allows selecting a supported language manually. Technical identifiers (YAML properties, entity IDs, user-defined aliases, Home Assistant product names, trace paths) remain unchanged so diagnostics stay accurate.

## Home Assistant compatibility

The repository contains an automated contract workflow for the official Home Assistant interfaces HA Lens depends on. The current hardening line checks:

- Home Assistant **2026.9.4** as a previous-stable regression guard
- Home Assistant **2026.12.3**, the current stable release
- Home Assistant **2026.10.1**
- Home Assistant **2026.10.0b7**, the final 2026.10 beta tag, pinned to its exact upstream commit

The checked contracts include `automation/config`, `search/related`, `trace/list`, `trace/get`, dynamic `trigger_platforms/subscribe` and `condition_platforms/subscribe`, floor/label registry commands, boolean-or-template `enabled`, the 2026.10.1 trace-without-ID rule, and the stricter 2026.10 state-condition duration validation. HA Lens no longer imports Home Assistant's private automation component storage or exposes its own automation-config dump WebSocket command.

## HACS custom-repository install

Until HA Lens is published in a default HACS catalog:

1. Add `https://github.com/Manantra/ha-lens` as a HACS custom repository of type **Integration**.
2. Download HA Lens.
3. Restart Home Assistant.
4. Go to **Settings → Devices & services → Add integration** and add **HA Lens**.
5. Open **HA Lens** from the sidebar.


## Branding and icons

Home Assistant 2026.3+ reads HA Lens branding from `custom_components/ha_lens/brand/icon.png` and `logo.png` via its local Brands API. The HA Lens panel header also loads the bundled icon directly from `/ha_lens_static/brand/icon.png`. A full Home Assistant restart after installing a new branded HACS version may be needed for brand discovery.

The sidebar navigation icon intentionally remains `mdi:vector-polyline`: Home Assistant's custom panel registration accepts an icon identifier there rather than a PNG logo.

**Known upstream HACS issue:** As of October 2026, HACS's own store cards may still show "Icon not available" for custom integrations using the official local-brand mechanism. This is a HACS frontend issue (see [HACS #5402](https://github.com/hacs/integration/issues/5402) and [HACS frontend #937](https://github.com/hacs/frontend/pull/937)), not missing HA Lens assets. Check the integration card under Home Assistant Settings → Devices & services and the HA Lens toolbar to verify the actual local branding.

## Deliberate limitations

- Read-only and admin-only.
- Templates are not executed by HA Lens.
- Exact runtime behavior remains Home Assistant's authority; static path expansion is bounded and loops/parallel interleavings stay symbolic.
- If Home Assistant cannot resolve an entity icon, HA Lens falls back to an offline domain-aware glyph.
- Trace-to-graph mapping is best-effort for unusually deep or mixed control-flow structures.
