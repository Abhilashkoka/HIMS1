---
name: bwip-js import under bundler resolution
description: Why a bare `import from "bwip-js"` fails typecheck and the subpath fix
---

Under `moduleResolution: bundler` (set in `tsconfig.base.json`), a bare
`import bwipjs from "bwip-js"` fails with TS2307 "Cannot find module 'bwip-js'
or its corresponding type declarations" even though the package is installed and
ships `.d.ts` files in `dist/`.

**Why:** bwip-js's package `exports` map puts the `browser` condition first under
`"."` with no top-level `types`/`default`, so bundler-condition resolution does
not land on a `types` entry for the bare specifier.

**How to apply:** import the explicit Node subpath instead —
`import bwipjs from "bwip-js/node"`. The `"./node"` export points types at
`dist/bwip-js-node.d.ts` and runtime at `dist/bwip-js-node.js`, which is also the
package `main`, so runtime behavior is identical.
