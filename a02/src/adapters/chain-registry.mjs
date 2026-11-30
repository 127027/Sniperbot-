const REQUIRED=["getHealth","getCapabilities","getTokenInfo","getHolders"];
export function validateChainAdapter(adapter){
  if(!adapter||typeof adapter.chainId!=="string"||!adapter.chainId.trim())throw new TypeError("Adapter requires chainId");
  for(const method of REQUIRED)if(typeof adapter[method]!=="function")throw new TypeError("Adapter missing "+method);
  return adapter;
}
export class ChainRegistry{
  #adapters=new Map();
  register(adapter){validateChainAdapter(adapter);const key=adapter.chainId.toLowerCase();if(this.#adapters.has(key))throw new Error("Chain adapter already registered: "+key);this.#adapters.set(key,adapter);return key;}
  get(chainId){return this.#adapters.get(String(chainId).toLowerCase())??null;}
  list(){return [...this.#adapters.keys()].sort();}
}
