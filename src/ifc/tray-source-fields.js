// Encode each component separately so STEP quotes and arbitrary IFC names round-trip.
const encode = name => encodeURIComponent(name).replaceAll("'", '%27');
const units = new Set(['mm','cm','m','ft','in']);

export function sourceFields(axis, resolved, mapping) {
  const ref = mapping || resolved?.chosenRef;
  const mode = mapping?.mode || resolved?.mode;
  if (!mode) return [];
  const manual = mapping?.fallbackUnit || resolved?.fallbackUnit;
  const unit = manual || resolved?.sourceUnit;
  const source = ref?.propertyName ? [ref.psetName, ref.propertyName].map(encode).join('::') : null;
  const detail = mode === 'auto' ? 'auto' : [
    'property', ref.origin || 'instance', ref.isQuantity ? 'quantity' : 'property',
    ref.occurrenceIndex || 0, manual ? 'manual' : 'detected',
  ].join(':');
  return [[axis+'Source',source], [axis+'SourceUnit',units.has(unit) ? unit : null],
    [axis+'SourceMode',detail]];
}

export function readSourceFields(values) {
  const result = {};
  for (const axis of ['width','length']) {
    const get = suffix => values.get(axis+'source'+suffix)?.value;
    const mode = get('mode');
    if (mode === 'auto') {
      result[axis] = {mode};
      continue;
    }
    const match = /^property:(instance|type|unknown):(quantity|property):(\d+):(manual|detected)$/.exec(mode);
    const parts = get('')?.split('::');
    if (!match || parts?.length !== 2 || !Number.isSafeInteger(Number(match[3]))) continue;
    let names;
    try { names = parts.map(decodeURIComponent); } catch { continue; }
    const [psetName,propertyName] = names;
    if (!psetName.trim() || !propertyName.trim() || /^CCP_/i.test(psetName.trim())) continue;
    const unit = get('unit');
    if (match[4] === 'manual' && !units.has(unit)) continue;
    result[axis] = {mode:'property',psetName,propertyName,origin:match[1],
      isQuantity:match[2] === 'quantity',occurrenceIndex:Number(match[3]),
      ...(match[4] === 'manual' ? {fallbackUnit:unit} : {})};
  }
  return Object.keys(result).length ? result : null;
}
