const REQUIRED=["getHealth","getMarketSnapshots"];
export function validateMarketProvider(provider){
  if(!provider||typeof provider.providerId!=="string"||!provider.providerId.trim())throw new TypeError("Market provider requires providerId");
  for(const method of REQUIRED)if(typeof provider[method]!=="function")throw new TypeError("Market provider missing "+method);
  return provider;
}
export class MarketProviderRegistry{
  #providers=new Map();
  register(provider){
    validateMarketProvider(provider);
    const key=provider.providerId.trim().toLowerCase();
    if(this.#providers.has(key))throw new Error("Market provider already registered: "+key);
    this.#providers.set(key,provider);return key;
  }
  get(providerId){return this.#providers.get(String(providerId).toLowerCase())??null;}
  list(){return [...this.#providers.values()].sort((a,b)=>a.providerId.localeCompare(b.providerId));}
  ids(){return [...this.#providers.keys()].sort();}
}
