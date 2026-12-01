// Pilot capacity policy, not a calibrated trade rule or executable quote.
// USD reserve value is not EUR stake, pool depth, or proof of sellability.
export const PILOT_MIN_POOL_LIQUIDITY_USD=1000;
export function qualifiesForTargetedResearch(liquidity){
 return typeof liquidity==="number"&&Number.isFinite(liquidity)&&liquidity>=PILOT_MIN_POOL_LIQUIDITY_USD;
}
