# API documentation

The backend serves live OpenAPI/Swagger documentation at `/docs` (via `@fastify/swagger` + `@fastify/swagger-ui`, registered in `backend/src/app.ts`) — run the backend and visit http://localhost:4000/docs rather than hand-maintaining a duplicate spec here.

Currently documented:
- `GET /health` — unauthenticated liveness probe.

Business endpoints (auth, products, POS, etc.) are added module-by-module from Phase 2 onward. Each new route should carry a Fastify JSON schema so it appears in Swagger automatically.
