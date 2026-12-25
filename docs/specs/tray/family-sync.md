# Tray family selection and SUB_TIPO synchronization

Owned files are src/ui/{tag-finder-panel,family-panel,tagging-aux-bar}.js, src/tagging/family-filter.js, packages/routing-core/test/tray-family.test.js and this spec and its vector.

Use one selected element as reference. Match the same IFC class and normalized family/type in visible indexed models. Allow refining by common and varying properties, including explicit dimensions and live annotations. Never infer a family from only an IFC class. Include untagged elements. Show counts and classification differences before editing. Select the exact preview, reject stale selection, and synchronize SUB_TIPO in one undoable batch without altering identifiers or PLANO. Sequential tagging skips assigned elements with a short warning.

Multiple reference elements of the same IFC class can identify shared values. Display how many items in the class have each shared value, distinguish differing sample properties, and require an explicit filter for ambiguous references. Skip blank keys and instance IDs as default criteria.
