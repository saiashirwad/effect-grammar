---
"effect-grammar": minor
---

Project `Ref` fields and add `G.derive` for computed wire fields.

- **Breaking:** `G.get(ref, "field")` is removed. Write `ref.field`, `ref.a.b`
  or `ref[0]`; each is a `Ref` to that field. Spreading, enumerating, coercing
  or interpolating a `Ref` still throws. Fields named like `Object.prototype`
  members are not projected.
- Add `G.derive(target, source, compute)`. Inside a `gen`, the printer computes
  `target` as `compute(source)`, so the gen may leave `target` out of its
  return; parsing checks the parsed target against the same computation with
  `Equal.equals`. `codec` leaves derived fields out of the value schema.
- `G.lengthPrefixed` and `G.countPrefixed` are now built on `G.derive`.
