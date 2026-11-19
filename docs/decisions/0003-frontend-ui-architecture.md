# ADR 0003: Frontend UI architecture without a framework

## Status

Accepted (Phase 1).

## Context

The stack mandates Vanilla JavaScript with no UI framework (ADR 0001). The POS still needs a consistent design system, accessible interactive components, client-side routing and both light and dark themes, without the codebase sliding into ad-hoc `innerHTML` templating (an XSS risk with product names and customer data) or duplicated widget logic.

## Decision

1. **DOM builder, not string templates.** All UI is built with a tiny `h(tag, props, ...children)` helper that creates text nodes for strings and sets attributes with `setAttribute`. `innerHTML` with dynamic data is not used.
2. **Factory components.** Each component is a `create*()` function returning an element (simple components) or a small controller object `{ el, ...methods }` (stateful ones). No base class, no virtual DOM, no reactivity layer — pages re-render the parts they own.
3. **Native platform first.** `<dialog>`/`showModal()` for modals and drawers, native `<select>`, the History API for routing. These give correct focus and keyboard behaviour for free and work well on touch tills.
4. **CSS custom-property design tokens** with co-located component stylesheets imported from JS. Dark mode overrides tokens under `[data-theme='dark']`; a pre-paint script resolves the theme to avoid a flash.
5. **Lazy routes and a single page contract** (`render(outlet, ctx) → cleanup?`, with an `AbortSignal`) so each screen is its own chunk and cleans up after itself.
6. **Dependencies limited to** Lucide (icons, named in the spec) and a self-hosted Inter font (consistent typography that works offline). Vitest + jsdom and Playwright are dev-only.

## Consequences

- Components are small, framework-free and unit-testable in jsdom.
- No automatic re-rendering: stateful screens (cart, product lists) must update their DOM explicitly. If a later phase shows this becoming error-prone, introduce a minimal observable-store helper in `core/` rather than adopting a framework.
- Accessibility behaviour (focus management, ARIA patterns) is our responsibility and is covered by unit and e2e tests.
- Placeholder screens for later phases render an honest "arrives in Phase N" page instead of mock data, in line with the rule that a frontend mockup is not "done".
