# Agent Insight Web

The independent Next.js frontend owns its dependencies. Quickstart links to project login, Trace, and datasets. Trace supports importing and exporting JSON and inspecting Span relationships, timestamps, and attributes. Datasets support listing, creating, and editing manual ideal-output and trajectory cases, with readback of past revisions. The evaluator page lists registered evaluators and their required inputs.

## Source layout

Routes and page composition live in `src/app/`. Keep rendering and interaction in `src/components/` and non-rendering logic in `src/lib/`. Both use `shared/` for cross-domain code and `modules/<domain>/` for domain-specific code.

Keep common HTTP and event stream handling in `src/lib/api/shared/`. Place REST clients in `src/lib/api/modules/<owner>/` using the module path of the [Server contract](../server/rest-interfaces/). See the [Web placement rules](../../docs/en/how-to/platform/extend-web.md) and [中文开发指南](../../docs/zh/how-to/platform/extend-web.md).

## Run

Start the observation REST server first, then:

```sh
cd apps/web
npm ci
AGENT_INSIGHT_API_URL=http://127.0.0.1:4310 npm run dev
```

Open `http://127.0.0.1:4311/quickstart` and sign in with the configured deployment credentials. The Next server verifies the deployment token with the project identity endpoint and creates an HttpOnly, SameSite=Strict `obs_session` cookie. The cookie also uses Secure over HTTPS.

The Web and API services use the fixed internal scope `default`. Users sign in and use the platform directly without setting a project ID.

Set `AGENT_INSIGHT_API_URL` on the Web server at runtime. It defaults to `http://127.0.0.1:4310`. The Web proxy forwards `/install`, `/v1` and `/v1/*` to this base URL. Page and session checks use the same backend. To reuse a build with another API, restart Web with the new value. See [deployment](../../docs/en/how-to/platform/deploy.md).

## Verify

```sh
npm test
npm exec -- next typegen
npm run typecheck
npm run build
npm start
```

Regenerate the route types after moving or removing a route. The TypeScript check uses the generated route validators in `.next/types/` and excludes the development cache under `.next/dev/types/`.

Visit `/trace`, import a supported JSON fixture, and open the returned root Trace. A malformed file or forbidden operation must show the backend error code, `error_id` and `request_id`. No sample records or successful fallback responses are generated in the frontend. Cancelling navigation aborts the associated read request. The Trace list supports an API-provided next cursor.

Visit `/experiments/new` and select a dataset version and evaluator. For Trace scoring, associate at least one case with an indexed output Span. If an execution target is configured, select it to run the dataset inputs and score the resulting outputs. After saving, start the experiment from its detail page and read the status and case scores there.

## Interface language

Choose Chinese or English from the sign-in page or the main navigation. The browser keeps the selection across pages and reloads. The frontend also reads the language preference saved by the previous interface.

Edit existing UI copy in [zh.json](src/i18n/zh.json) and [en.json](src/i18n/en.json). Keep the same key and interpolation parameters (for example, {{count}}) in both files. The words can change independently of page components and API contracts. The dictionaries ship with the web build, so publish a new web build to deliver copy changes. Trace content, user-entered text and server-provided details are displayed as received.

## Migration status

The [page and REST coverage table](../../design/platform/frontend-backend-separation/目标REST接口总表与存量行为覆盖.md#页面迁移进度) tracks migrated pages, current operations, and legacy capabilities still to migrate. Specifications marked `contract-only` under [REST interfaces](../server/rest-interfaces) describe endpoints awaiting service wiring. Pages keep the platform's error and request identifiers when those endpoints return a coded failure.

Benchmark environment preparation is available from the new experiment form. The experiment detail starts the run and links to the report and downloadable artifacts. Skill evaluation links to the trajectory workspace, which supports independent batches and experiment-backed batches. The Skill workbench exposes static and experiment evaluation, and Trace evidence includes diagnosis and Skills analysis.

Web unit tests live under `test/UT/apps/web/`, grouped by module. Run `npm test` from this package for the Web subset, or from the repository root for the full unit suite.
