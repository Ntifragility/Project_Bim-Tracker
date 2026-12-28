import { normalizeCcpTraySystemBag } from 'viewer-core';

// The index admits only direct CCP properties. Pending edits and explicit
// clears take precedence. An engineering assignment needs no unique tag.
export function resolveEngineeringFields(rec, eff = null) {
  const rawPset = rec.properties?.CCP_TRAY_SYSTEM || null;
  const bag = rawPset ? normalizeCcpTraySystemBag(rawPset).values : {};

  // Pending edits & explicit clears take precedence over indexed native CCP_TRAY_SYSTEM values.
  // Never substitute ComponentId, SystemTag, or GlobalId for a blank tag.
  const elementTag =
    eff !== null
      ? eff.delete === true
        ? ''
        : String(eff.elementTag ?? '').trim()
      : String(bag.CCP_Tag_Unico ?? '').trim();

  const pickField = (effVal, bagVal) => {
    if (eff && effVal !== undefined) return String(effVal ?? '').trim();
    return String(bagVal ?? '').trim();
  };
  return {
    hasTraySystemPset: Boolean(rawPset || eff),
    delete: Boolean(eff?.delete === true),
    elementTag,
    systemTag: pickField(eff?.systemTag, bag.SystemTag),
    plano: pickField(eff?.plano, bag.Plano),
    rev: pickField(eff?.rev, bag.Rev),
    subTipo: pickField(eff?.subTipo, bag.SubTipo),
    escAcc: pickField(eff?.escAcc, bag.EscAcc),
    tension: pickField(eff?.tension, bag.Tension),
    tipoMaterial: pickField(eff?.tipoMaterial, bag.TipoMaterial),
  };
}
