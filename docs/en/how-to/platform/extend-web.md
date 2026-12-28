# Extend a Web page

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/platform/extend-web.md)

Follow the collaboration graph from the Trace search page. Check the [Web instructions](../../../../apps/web/AGENTS.md) and [module boundaries](refactor-module-boundaries.md) first.

## Choose a file location

Choose the responsibility first, then the domain. Paths are relative to `apps/web/src/`.

| Responsibility | Location | Examples |
| --- | --- | --- |
| Routes and page composition | `app/(main)/(<domain>)/` and `app/(main)/layout.tsx` | Compose search and detail views without changing public URLs |
| Shared components | `components/shared/{layout,ui,feedback}/` | Navigation, controls, empty states and error displays |
| Domain components | `components/modules/<domain>/` | Trace timeline, experiment reports, diagnosis runs, Skill management and optimization, usage |
| Shared utilities | `lib/shared/` | General utilities at the root, browser code in `client/`, Web server code in `server/` and request errors in `errors/` |
| Domain helpers | `lib/modules/<domain>/` | Trace trees, evaluation forms, diagnosis links, Skill file diffs and the model provider catalog |
| Shared HTTP handling | `lib/api/shared/` | JSON requests, response errors and server-sent event (SSE) parsing |
| REST clients | `lib/api/modules/<owner>/` | Build requests, validate responses and convert protocol data for a Server contract |
| Localization | `i18n/` | Dictionaries, translations and language selection |

Use the route group names `observation`, `evaluation`, `diagnosis`, `optimization` and `platform`. Keep Skill library components in `components/modules/optimization/library/`. Place Skill optimization components in `components/modules/optimization/` and their state and data transformations in `lib/modules/optimization/`. Experiment report progress belongs to evaluation. Usage belongs to platform.

- Keep components with domain-specific meaning in that domain even when several pages use them. For example, the paginator that uses the diagnosis dictionary belongs to diagnosis.
- Components may use `lib/` and keep private styles, state and interactions nearby. Keep pages and components out of `lib/` imports. Keep `components/shared/` and `lib/shared/` independent of pages, `components/modules/` and `lib/modules/`. The shared layout may call the login, session, device installation and usage API clients. Compose features in pages or the workbench.
- When moving files, update imports, re-exports, dynamic imports, types, style references, test paths and documentation links. Preserve client and server boundaries, import order and public URLs. Review behavior changes separately.

## REST client ownership

Find the module in the [Server contract tree](../../../../apps/server/rest-interfaces/) and use the same module path under `lib/api/modules/`. A page may call clients from several modules. For example, the platform usage page calls the [usage client](../../../../apps/web/src/lib/api/modules/foundation/usage/usage.ts) for the [usage contract](../../../../apps/server/rest-interfaces/foundation/usage/usage-admin.openapi.json).

- Use `observation/`, `evaluation/`, `diagnosis/` and `optimization/` for the corresponding contracts. The batch evaluation client belongs in `evaluation/` with its contract even though its URL includes `diagnosis/batch-tasks`.
- Place accounts and sessions in `project-auth/`. Use the corresponding submodule of `foundation/` for device management, model configuration, the agent runtime, quickstart and usage.
- Keep generic protocol handling in `lib/api/shared/` independent of `lib/api/modules/`. The existing demo client stays at `lib/api/coding-demo.ts`.

## Locate the change

| Change | Example | Check |
| --- | --- | --- |
| Page and layout | [Observation routes](../../../../apps/web/src/app/%28main%29/%28observation%29/observe/) | Group by module under `(main)`. The public URL remains `/observe/collaborations`. Preserve deep links, refresh and back navigation |
| Navigation | [Sidebar](../../../../apps/web/src/components/shared/layout/sidebar-navigation.ts) | The graph matches the Trace menu through `matchPrefixes` |
| Interaction | [Search](../../../../apps/web/src/components/modules/observation/TraceSearch.tsx) and [graph](../../../../apps/web/src/components/modules/observation/CollaborationExplorer.tsx) | Separate list, detail, filters and paging. Cancel stale requests on query changes |
| API | [Web client](../../../../apps/web/src/lib/api/modules/observation/collaborations.ts) and [service contracts](../../../../apps/server/rest-interfaces/) | Keep request parameters, response checks and error mapping in the client. Contracts belong on the server. Pages must avoid direct Core or database access |

## Style and language

- Reuse buttons, inputs and dialogs from [UI components](../../../../apps/web/src/components/shared/ui/). Check `:root` and dark theme variables in [globals.css](../../../../apps/web/src/app/globals.css). Keep pagination below tables and scrolling inside long dialogs. Check narrow screens, focus and contrast.
- Maintain matching keys and interpolation parameters in [Chinese](../../../../apps/web/src/i18n/zh.json) and [English](../../../../apps/web/src/i18n/en.json). Use `t` from `useI18n()` inside [I18nProvider](../../../../apps/web/src/i18n/provider.tsx). Cover headings, empty states, feedback, errors, hints and accessible names. Preserve user text, IDs and raw logs.
- Retain the error ID, request ID and retry flag from [API errors](../../../../apps/web/src/lib/shared/errors/api-request.ts). Distinguish cancellation, missing permissions, empty results and unavailable services. A failed request should be visible.

## Verify

```sh
node --import tsx --test test/UT/apps/web/shared/*.test.ts test/UT/apps/web/foundation/client-install.test.ts test/UT/apps/web/foundation/client-ras-config.test.ts test/UT/apps/web/foundation/fault-history-client.test.ts
```

These tests cover dictionaries, error mapping and selected configuration requests. For UI changes also start at the actual browser entry point, follow deep links, switch languages and themes, paginate, go back and test expired sessions and retries. Record account role and data scope. Remove credentials before taking screenshots.
