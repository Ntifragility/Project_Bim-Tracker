# Tray property source units
Own packages/viewer-core/src/tray-dimension-resolver.js, src/tagging/dimension-source-store.js, packages/ribbon-chrome/src/properties-palette.js, their dimension tests and the viewer vector below.
Show Width and Length source units at all times. Show Varies for mixed selections, Unit? for unknown scalar units and a dash for missing values. Disable if no scalar property is available.
A manual choice pins each eligible source independently and interprets the original scalar in the chosen unit, overriding text, property or project units. Store it in the existing fallbackUnit field. Auto in the unit menu clears manual units without changing the property. Auto in the property menu resumes automatic property selection. Preserve the other axis and skip unavailable or compound values. Export width in mm and length in m.
Offer only mm, cm and m for manual overrides. Auto restores detection. Preserve imported nonmetric values without offering them as choices.
