# Cable Tray dimension sync
Scope includes src/tagging, src/ui, packages/supabase-io, routing-core tests, gateway and SQL migration.
Sync by project, source and IFC GlobalId. Persist nullable width in mm and length in m alongside the source reference, Auto mode and unit selection. An absent axis preserves existing data. Restore mappings in the properties panel, compare the saved snapshot against live IFC values and warn on disagreement. Never change the native IFC. Respect fill-empty, stale edits and verified acknowledgments.
Deploy migration then gateway then viewer. Legacy clients can keep using the previous RPC. Roll back the viewer and gateway before disabling the new RPC. Retain the column for recovery.

The tray_tag_registry.dimensions JSONB column stores width and length independently.
Each entry includes value, mode, source (property set, name, origin, quantity flag and occurrence), sourceUnit and fallbackUnit.
Generated width_mm and length_m columns expose numeric snapshots for reporting.
Null value means unresolved. A missing axis leaves the previous axis untouched.
The gateway uses push_with_dimensions so an older gateway fails before writing any part of a dimension batch.
From DB restores explicit references or Auto and saves them locally. The property tooltip includes the last DB measurement.
If native data differs, exports continue using the live resolver. Pull reports the mismatch and excludes that row from new baselines.
