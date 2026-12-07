# Release checklist

The block `release` ends with, and the walk of its step 2: tick a line only where it was checked.

- [ ] CI green on `<promotion.from>`; migrate diff clean; tripwires green
- [ ] API version pins agree on `apiVersion.expected`; webhook topics subscribed and handled, compliance handlers present
- [ ] Range is `<promotion.from>` -> `<promotion.to>`; protected workflows untouched or reviewed
- [ ] Migrations in this release: count; scale to zero first when `scaleToZeroBeforeMigrate`; server target `<workflow>` on push to `<branch>`
- [ ] Extension version to release `<handle>-<N>`, verified in an asset URL after deploy (or none)
- [ ] Billing live: no plan or price change, or the change reviewed; for a public app the App Store review summary attached and the BFS design walk done
- [ ] No `app dev` session left on the dev registration (run `app dev clean`)

Sources: app-1 (ops doc).
