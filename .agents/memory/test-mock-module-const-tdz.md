---
name: vitest mock referencing module-level const hits TDZ at bootstrap
description: why a shared capture array used inside a vi.mock factory must be vi.hoisted in api-server route tests
---

When an api-server route test mocks `@workspace/db` and the route module runs
bootstrap (e.g. `bootstrapApiKeys`, webhook table creation) at import time, the
mock's `db.execute` fires during the hoisted `import publicApiRouter` — before any
plain `const` declared later in the test file is initialized.

**Rule:** any variable the mock's `execute` references *unconditionally* (e.g. an
array recording emitted SQL for assertions) must be created with
`const { x } = vi.hoisted(() => ({ x: [] }))`, not a plain `const x = []`.

**Why:** ES imports are hoisted above const declarations. A plain const is in the
temporal dead zone when bootstrap-time `execute` runs, throwing
"Cannot access 'x' before initialization". Lazily-accessed vars (only touched
inside conditionals that don't match bootstrap SQL) survive because they're
read later, but unconditional references crash.

**How to apply:** mirrors the existing `toastSpy` / `mockedRoles` pattern in the
hims test suite. `subs`/`deliveries` style arrays are usually fine (accessed
lazily); a top-of-execute `executedSql.push(text)` is not.
