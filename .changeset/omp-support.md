---
"lat.md": minor
---

Add OMP support to `lat init`. Selecting OMP installs the OMP extension (`.omp/extensions/lat.ts`) registering `lat_search`, `lat_section`, `lat_locate`, `lat_check`, `lat_expand`, and `lat_refs` as native OMP tools, plus lifecycle hooks that surface a search reminder at the start of each turn and run `lat check` with a `lat.md/` sync check when the agent finishes. The `lat-md` skill is installed to `.omp/skills/lat-md/SKILL.md`, and `.omp` is added to `.gitignore`. The experimental commit-hooks variant for OMP is intentionally excluded to keep this change minimal; it is planned as a follow-up.
