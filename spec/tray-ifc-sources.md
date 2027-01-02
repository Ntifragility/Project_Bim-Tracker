# Portable tray dimension sources
Own src/ifc/{tray-dimensions,ifc-tag-exporter,tray-source-fields}.js, src/ui/{model-loader,properties-panel}.js, and the tray-ifc-dimensions tests.
Write per-axis Source (escaped property set::property), SourceUnit and SourceMode under CCP_TRAY_SYSTEM. SourceMode identifies mode, origin, quantity flag, duplicate index and override status. Restore direct assignments from IFC first, including untagged elements. Preserve Auto, unknown units and native data. Use browser mappings only for axes without embedded metadata. Keep output units mm and m.
Re-export reopened IFCs in full and selection scope. Replace stale Auto metadata even when the numeric measurement stays unchanged.
