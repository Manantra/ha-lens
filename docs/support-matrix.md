# HA Lens support matrix

HA Lens is a static, read-only analyzer. “Supported” means a construct is preserved in the semantic model and represented meaningfully; Home Assistant remains the authority for actual execution semantics.

| Home Assistant construct | Current behavior |
| --- | --- |
| `trigger` / `triggers` | Parsed and visualized; nested Trigger Lists are flattened into Home Assistant leaf/runtime order |
| purpose-specific triggers | Generic readable dotted type + entity/device/area/floor/label target context + compact integration-specific scalar details, without hard-coding every integration |
| `enabled` boolean / template | Disabled elements remain visible but are excluded from execution paths; templated enabled state is marked runtime-dependent and static paths include both run/skip possibilities |
| `condition` / `conditions` | Parsed as stop/continue decisions with common summaries |
| logical condition shorthands | `condition: [...]`, `and`, `or`, and `not` are normalized, including inline action conditions |
| purpose-specific conditions | Generic readable dotted type + target context + compact integration-specific scalar details |
| `action` / `actions` / `service` | Parsed and inventoried |
| `service_template` | Preserved as a service action |
| `sequence` | Nested ordered sequence |
| `event` | Event action node |
| `set_conversation_response` | Conversation-response action node |
| `if` / `then` / `else` | Branches + merge |
| `choose` / `default` | Ordered branch visualization + fallback |
| `delay` | Action node |
| `wait_template` | Wait node; timeout behavior represented |
| `wait_for_trigger` | Wait node; timeout behavior represented; nested trigger targets included in static target analysis |
| `repeat` | Symbolic loop; body parsed; while/until targets included in static target analysis |
| `parallel` | Branches + join; path engine keeps interleavings symbolic |
| `variables` | Action node |
| `stop` / `error` | Terminal node; error stops are called out |
| `note` / `continue_on_error` / `response_variable` | Surfaced in graph/insights where applicable |
| target entity/device/area/floor/label | Collected semantically; template target strings are marked runtime-resolved and are never misreported as concrete IDs |
| scene and script shortcuts | Normalized/inventoried where statically resolvable |
| Home Assistant device actions | Parsed as supported action nodes, including entity-registry IDs |
| Jinja templates | Preserved; common static entity references extracted but not evaluated |
| unknown/new syntax | Preserved as an unknown node instead of crashing |
| pathological nesting | Rejected with a clear safety-limit error before browser stack exhaustion |

## Home Assistant companion data

| Companion feature | Current behavior |
| --- | --- |
| Loaded automations | Listed from Home Assistant state; selected config fetched through official `automation/config` |
| Unavailable automation | Clearly marked while remaining inspectable when Home Assistant can return its config |
| HA-resolved references | `search/related` resolves entities/devices/areas/floors/labels and is compared with HA Lens static extraction |
| Friendly metadata | Local entity/device/area/floor/label registries, including child-device area inheritance |
| Entity icons | Home Assistant resolves the current icon; HA Lens renders resulting SVG path data locally |
| Latest execution | Latest trace whose summary is not `not_triggered` |
| Trigger diagnostic | Latest `not_triggered` trace shown separately and never used as Last run execution coverage |
| Runtime targets | Resolved service-call targets from trace `result.params.target` when available |
| Runtime breadcrumbs | Nested `if`, `choose`, repeat, parallel and sequence context derived only from the actual Home Assistant trace path |
| Structure vs. Last run | Complete static graph vs conservative execution coverage |
| Branch coverage | Taken branches green; known sibling non-taken branches orange/dashed; unreached graph dimmed |
| Repeat runtime coverage | Observed iteration count and concrete iteration index where available |
| Parallel runtime coverage | Observed/configured branch counts; only observed branches marked executed |
| Wait outcomes | `on_complete` / `on_timeout` branches of Home Assistant 2027.1 (checked against its development version) in graph, paths, diff, lint and Last run |
| Triggers and conditions with `options` | Built-in types read like their direct form; purpose-specific types show thresholds, behavior and other options in words |
| Stored runs | Every run Home Assistant still stores can be selected; only the selected run is loaded, read-only. Runs recorded with a different configuration are flagged and can be viewed with that configuration |
| Export | Whole graph as PNG or SVG and Mermaid text, also inside the Home Assistant panel |
| Automation diff | Local baseline comparison for added / changed / removed graph nodes; generated HA trigger IDs and matching Triggered by references can churn without creating false changes |
| Local snapshots | Versioned local JSON containing automation YAML plus minimal snapshot metadata only; trace and registry metadata are intentionally excluded |
| Optional lint | User-triggered advisory checks only; includes shared/dangling Triggered by diagnostics and state-condition duration restrictions of the connected Home Assistant version; findings never replace Home Assistant validation |
| Localization | English, German, Spanish, Portuguese, Turkish, Polish, Russian; follows Home Assistant user locale, regional variants mapped to base language, unsupported locales fall back to English |
| Localized presentation | Automation picker, viewer navigation, graph badges and known HA Lens-generated guidance; YAML, entity IDs, user labels and raw integration/runtime strings remain unchanged |
| Write-back | Not implemented; integration remains read-only |

## Security and compatibility guardrails

- Companion viewer is sandboxed and uses a nonce-authenticated MessageChannel when available, with a bounded nonce-checked postMessage fallback.
- Sandboxed opaque-origin viewer assets are served from a dedicated CORS-enabled static route; Home Assistant data still crosses only the bounded nonce-authenticated message channel.
- Incoming trace/reference payloads are schema-filtered and bounded.
- Parser nesting and execution-path expansion are bounded.
- Dependency installation is lockfile-based; CI audits dependencies and produces a CycloneDX SBOM.
- GitHub Actions are pinned by immutable SHAs and write permission is restricted to publish/release jobs.
- Automated contract checks cover Home Assistant 2026.9.4, 2026.10.1, current 2026.12.3 Stable, and the final 2026.10 beta tag, including dynamic trigger/condition platform subscriptions, boolean-or-template `enabled`, no-ID trace storage, and stricter 2026.10 state-duration validation.

## Deliberate limitations

- HA Lens never executes actions or modifies automation YAML in Home Assistant.
- Templates are not evaluated against Home Assistant state.
- Loop iteration counts are not guessed statically when they depend on runtime state.
- Parallel interleavings are not expanded combinatorially.
- Runtime trace mapping remains best-effort for unusually deep or mixed control flow.
- Home Assistant and third-party integrations can provide arbitrary error text, service names, aliases and values. These are displayed verbatim rather than mechanically translated.
- Automated locale/catalog, TypeScript and Home Assistant contract tests do not replace manual cross-language visual QA on desktop and mobile; that remains pending for v0.1.38.
