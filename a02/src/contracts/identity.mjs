// Canonical catalog identity is distinct from trade authorization.
// The old v1 worker only knows VERIFIED/UNCONFIRMED. Preserve the actual
// catalog classification in provenance; only external verification qualifies
// for the old VERIFIED label. Technical verification is not external proof.
export const IDENTITY_STATES=Object.freeze(["UNCONFIRMED","TECHNICALLY_VERIFIED","EXTERNALLY_VERIFIED"]);
export function catalogIdentity(value){
 return IDENTITY_STATES.includes(value)?value:"UNCONFIRMED";
}
export function legacyDot1Identity(value){
 return catalogIdentity(value)==="EXTERNALLY_VERIFIED"?"VERIFIED":"UNCONFIRMED";
}
export function identityGaps(value){
 const identity=catalogIdentity(value);
 return identity==="EXTERNALLY_VERIFIED"?[]:identity==="TECHNICALLY_VERIFIED"?["EXTERNAL_IDENTITY_UNCONFIRMED"]:["IDENTITY_UNCONFIRMED"];
}
