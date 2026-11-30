// An offline CLI must never call the real global fetch.
globalThis.fetch=async()=>{throw Error("OFFLINE_GLOBAL_FETCH_FORBIDDEN");};
