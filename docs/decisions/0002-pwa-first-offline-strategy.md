# ADR 0002: PWA-first installability, Electron deferred

## Status

Accepted.

## Context

The blueprint asks for an installable desktop-style experience with offline-aware checkout, and separately floats a future Electron wrapper for deeper hardware access. Building both at once would duplicate effort before the core business workflow (checkout, inventory, payments) even exists.

## Decision

Support three deployment modes sharing one frontend and one set of API contracts (master prompt §12B):

1. Browser-based web app (always available).
2. Installable PWA — the first and only desktop-style experience built now. Manifest + service worker application-shell caching are Phase 0 scaffolding; the full offline transaction engine (IndexedDB/Dexie queue, sync, conflict resolution) is Phase 9.
3. A future, optional Electron desktop wrapper — explicitly deferred. It is a packaging and hardware-integration enhancement for later, not a Phase 0/1 requirement, and must reuse the same Vite frontend and backend contracts rather than becoming a second application.

Hardware integrations (scanner, printer, cash drawer) are kept behind adapter interfaces from the start specifically so an Electron wrapper can later swap in direct USB/serial communication without touching POS business logic.

## Consequences

- No Electron code, dependencies, or IPC surface exists yet. When it is introduced, it must use context isolation, sandboxing, no Node integration in the renderer, and a narrowly allowlisted preload/IPC interface (master prompt §12A).
- The service worker in Phase 0 only caches the app shell, not API data — caching policy for business data is an explicit Phase 9 decision, not an accidental side effect of "it works offline now."
- Placeholder PWA icons (`frontend/scripts/generate-placeholder-icons.mjs`) must be replaced with real branded artwork before any public release; they exist only so the manifest resolves to valid, correctly-sized files during development.
