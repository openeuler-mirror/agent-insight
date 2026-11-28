# Agent Insight Web

The independent Next.js frontend owns its dependencies and does not import or build files from `legacy/`. Its current running slice is observation: connect a constrained session, import a Trace JSON file, list traces, and inspect Span IDs, parent relationships, timestamps and attributes. Other product capabilities are awaiting migration; they are not presented as working routes.

## Run

Start the observation REST server first, then:

```sh
cd apps/web
npm ci
AGENT_INSIGHT_API_URL=http://127.0.0.1:4310 OBS_PROJECT_ID=acceptance npm run dev
```

Open `http://127.0.0.1:4311/login`. Paste the deployment's constrained project token. The Next server verifies it against the configured project's Trace list and creates an HttpOnly, SameSite=Strict `obs_session` cookie. The token stays out of browser local storage and URLs. Production HTTPS sessions also set Secure. This local session exchange does not replace production IAM. Do not expose this local frontend publicly without the deployment's normal transport and identity controls.

The project comes from server-side `OBS_PROJECT_ID`, defaulting to `acceptance`. It grants no permission itself: the API validates the session and project on every operation. `AGENT_INSIGHT_API_URL` is server-only, defaults to `http://127.0.0.1:4310`, and supplies the destination of the same-origin `/v1/*` rewrite.

## Verify

```sh
npm test
npm run typecheck
npm run build
npm start
```

Visit `/trace`, import a supported JSON fixture, and open the returned root Trace. A malformed file or forbidden operation must show the backend error code, `error_id` and `request_id`. No sample records or successful fallback responses are generated in the frontend. Cancelling navigation aborts the associated read request. The Trace list supports an API-provided next cursor.

## Preserved frontend source

`migration/src/` preserves the previous frontend's page, component, hook, provider and locale sources. Its page files are deliberately outside Next's `src/app` router and outside the active TypeScript build. Old API handlers and callback server routes are excluded. These sources still describe the previous API and have not all been adapted to new contracts; their presence is not a claim that their pages run.

The active app reuses the previous design tokens in `src/app/globals.css`, public assets, PageContainer, Button, Input, EmptyState, utilities and theme provider. New active code depends only on files owned by this package and its declared dependencies. Bring further pages and their required frontend helpers into the active tree together with their new REST contracts and verification.
