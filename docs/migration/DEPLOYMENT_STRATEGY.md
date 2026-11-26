# Deployment strategy

The existing Procfile builds and serves the Node/Vite app, and the release command runs Prisma. Preserve current host and public API origin during development. M1 runs Python in local or CI isolation. A separately authorized Heroku staging build will test a Python artifact selected from the monorepo without reconfiguring the current production app.

Heroku's official Python buildpack supports Python 3.13 and detects uv files at the build root. A lockfile under `backend/` alone will not satisfy that root layout. Evaluate a scoped artifact/subdirectory build and a container build if stock Node/Python buildpacks cannot express asset and release ownership cleanly. Keep Vite's Node build phase, lockfiles and SPA behavior, including public sitemap, metadata, redirects and custom domain behavior. The final Python runtime can serve or use a compatible static asset delivery path after those contracts are captured. Node remains the frontend build tool. [Heroku build behavior](https://devcenter.heroku.com/articles/python-behavior-in-heroku) · [Runtime selection](https://devcenter.heroku.com/articles/python-runtimes)

| Process | Coexistence |
| --- | --- |
| Web and routing | Legacy stays public initially. Stage versioned Python routes behind explicit ownership and health checks. Preserve timeouts, raw webhook handling, origin, request IDs, response headers and static paths. |
| Workers | Independently scaled processes under explicit runtime ownership. Use bounded queues and drain during termination. |
| Release | One Prisma migration runner. Review SQL and release logs. Evaluate Alembic handover only with schema parity and approved rollout. |
| Data and services | Shared staging PostgreSQL only under compatible schemas and roles. Keep staging Redis, R2, Sentry and mock providers isolated. Include listening connections and worker pools when budgeting SQL connections. |

Preflight actual target buildpacks, stack, Postgres/TLS settings, allowed extension set, budgets, Redis topology, private R2 and rollout switches before staging. Report release compatibility, health probes, worker readiness, secrets injection/redaction and graceful shutdown. Production promotion requires M9 approval.
