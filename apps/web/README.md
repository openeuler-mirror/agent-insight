# Agent Insight Web

The independent Next.js frontend owns its dependencies. Quickstart links to project login, Trace, and datasets. Trace supports importing and exporting JSON and inspecting Span relationships, timestamps, and attributes. Datasets support listing, creating, and editing manual ideal-output and trajectory cases, with readback of past revisions. The evaluator page lists registered evaluators and their required inputs.

## Run

Start the observation REST server first, then:

```sh
cd apps/web
npm ci
AGENT_INSIGHT_API_URL=http://127.0.0.1:4310 OBS_PROJECT_ID=acceptance npm run dev
```

Open `http://127.0.0.1:4311/quickstart`. Connect using the configured project token. The Next server verifies it with the project identity endpoint and creates an HttpOnly, SameSite=Strict `obs_session` cookie. The cookie also uses Secure over HTTPS. This setup uses a deployment token for the configured project.

The project comes from server-side `OBS_PROJECT_ID`, defaulting to `acceptance`. It grants no permission itself: the API validates the session and project on every operation. `AGENT_INSIGHT_API_URL` is server-only, defaults to `http://127.0.0.1:4310`, and supplies the destination of the same-origin `/v1/*` rewrite.

## Verify

```sh
npm test
npm run typecheck
npm run build
npm start
```

Visit `/trace`, import a supported JSON fixture, and open the returned root Trace. A malformed file or forbidden operation must show the backend error code, `error_id` and `request_id`. No sample records or successful fallback responses are generated in the frontend. Cancelling navigation aborts the associated read request. The Trace list supports an API-provided next cursor.

Visit `/experiments/new` and select a dataset version and evaluator. For Trace scoring, associate at least one case with an indexed output Span. If an execution target is configured, select it to run the dataset inputs and score the resulting outputs. After saving, start the experiment from its detail page and read the status and case scores there.

## Preserved frontend source

`migration/src/` preserves the previous frontend's page, component, hook, provider and locale sources. Its page files are deliberately outside Next's `src/app` router and outside the active TypeScript build. Old API handlers and callback server routes are excluded. These sources still describe the previous API and have not all been adapted to new contracts; their presence is not a claim that their pages run.

The active app reuses the previous design tokens in `src/app/globals.css`, public assets, PageContainer, Button, Input, EmptyState, utilities and theme provider. New active code depends only on files owned by this package and its declared dependencies. Bring further pages and their required frontend helpers into the active tree together with their new REST contracts and verification.
