# Extend a Web page

[Documentation](../../../README.md) · [简体中文](../../../zh/how-to/platform/extend-web.md)

Follow the collaboration graph from the Trace search page. Check the [Web instructions](../../../../apps/web/AGENTS.md) and [module boundaries](refactor-module-boundaries.md) first.

## Locate the change

| Change | Example | Check |
| --- | --- | --- |
| Page and layout | [Observation routes](../../../../apps/web/src/app/%28main%29/%28observation%29/observe/) | Group by module under `(main)`. The public URL remains `/observe/collaborations`. Preserve deep links, refresh and back navigation |
| Navigation | [Sidebar](../../../../apps/web/src/components/shell/sidebar-navigation.ts) | The graph matches the Trace menu through `matchPrefixes` |
| Interaction | [Search](../../../../apps/web/src/components/observation/TraceSearch.tsx) and [graph](../../../../apps/web/src/components/observation/CollaborationExplorer.tsx) | Separate list, detail, filters and paging. Cancel stale requests on query changes |
| API | [Web client](../../../../apps/web/src/lib/api/collaborations.ts) and [service contracts](../../../../apps/server/rest-interfaces/) | Keep request parameters, response checks and error mapping in the client. Contracts belong on the server. Pages must avoid direct Core or database access |

## Style and language

- Reuse buttons, inputs, dialogs and pagination from [UI components](../../../../apps/web/src/components/ui/). Check `:root` and dark theme variables in [globals.css](../../../../apps/web/src/app/globals.css). Keep pagination below tables and scrolling inside long dialogs. Check narrow screens, focus and contrast.
- Maintain matching keys and interpolation parameters in [Chinese](../../../../apps/web/src/i18n/zh.json) and [English](../../../../apps/web/src/i18n/en.json). Use `t` from `useI18n()` inside [I18nProvider](../../../../apps/web/src/i18n/provider.tsx). Cover headings, empty states, feedback, errors, hints and accessible names. Preserve user text, IDs and raw logs.
- Retain the error ID, request ID and retry flag from [API errors](../../../../apps/web/src/lib/errors/api-request.ts). Distinguish cancellation, missing permissions, empty results and unavailable services. A failed request should be visible.

## Verify

```sh
node --import tsx --test test/UT/apps/web/shared/*.test.ts test/UT/apps/web/foundation/client-install.test.ts test/UT/apps/web/foundation/client-ras-config.test.ts test/UT/apps/web/foundation/fault-history-client.test.ts
```

These tests cover dictionaries, error mapping and selected configuration requests. For UI changes also start at the actual browser entry point, follow deep links, switch languages and themes, paginate, go back and test expired sessions and retries. Record account role and data scope. Remove credentials before taking screenshots.
