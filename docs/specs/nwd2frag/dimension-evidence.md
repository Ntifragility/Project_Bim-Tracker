# nwd2frag / unavailable dimensions
Own tools/nwd2frag, this spec and spec/vectors/nwd2frag/dimension-evidence.json.
Keep the P2 values, sources and original-zero review unchanged. Explain each
unavailable axis in Dimension Sources. Classify a missing shortest extent with
two positive measured extents as planar at measurement precision. Distinguish
other insufficient extents. Point to a nonempty element Thickness, Espesor or
Grosor field for review without assuming it is a height, copying it or inferring
units. Ignore partition properties. Do not infer thickness from adjacent faces.
Count by occurrence in manifests and completion summaries. Require reason counts
to reconcile with P2 unavailable totals. Disable diagnostics with --no-dims.
No viewer, reader, geometry or guard changes. Synthetic vectors test source
precedence, missing measurements and mixed cases. Full raw model validation
depends on system headroom.

The compiler-specific workflow also covers stacked compiler PRs targeting
infra/nwd-* so the Windows CLI is tested before the prerequisite lands.
Scope includes .github/workflows/nwd2frag.yml only for this branch filter.
