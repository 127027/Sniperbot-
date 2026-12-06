// Layouts from pump-fun/pump-public-docs, idl/pump_amm.json, 2026-01-09 through 2026-10-07.
// Latest checked revision 8cda1fa30ea658b20909d8aedf002047119388d2.
// SHA-256 b7d8c57a4d9c4dd0109a9ab893052352333252d4eedced10ac091d4d66cab89b.
export const PUMPSWAP_PROGRAM_ID = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";

// Anchor's ["__event_authority"] PDA for the PumpSwap program, bump 255.
const EVENT_AUTHORITY = "GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR";
const ANCHOR_CPI_TAG = Buffer.from("e445a52e51cb9a1d", "hex");
const BASE58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_TEXT = /^[1-9A-HJ-NP-Za-km-z]+$/u;
const PROGRAM_KEY = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/u;
const INVOKE = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) invoke \[([1-9][0-9]*)\]$/u;
const SUCCESS = /^Program ([1-9A-HJ-NP-Za-km-z]{32,44}) success$/u;
const POSSIBLE_FRAME = /^Program \S+ (?:invoke|success|failed)(?:\b|$)/u;
const EVENT_LOG = /^Program [Dd]ata: ([A-Za-z0-9+/]+={0,2})$/u;
const MAX_EVENT_BASE64_LENGTH = 768;
const MAX_CPI_BASE58_LENGTH = 768;
const MAX_LOG_LINES = 2048;
const MAX_LOG_LINE_LENGTH = 16384;
const MAX_DATE_SECONDS = 8_640_000_000_000n;

const CREATE_POOL = "b1310cd2a076a774";
const BUY = "67f4521f2cf57777";
const SELL = "3e2f370aa503dc2a";
const CREATE_POOL_LENGTHS = new Set([334, 344]);
// Appended fields in the six published IDLs: cashback, buyback, reserves, and rewards.
const SWAP_TAIL_LENGTHS = new Set([0, 16, 32, 57, 73, 81]);
const BUY_NAME_LENGTH_OFFSET = 401;
const BUY_NAME_OFFSET = BUY_NAME_LENGTH_OFFSET + 4;
const SWAP_POOL_OFFSET = 120;
const SWAP_NAMES = new Set(["Buy", "BuyExactQuoteIn", "Sell"]);

function isIndex(value, length) {
  return Number.isSafeInteger(value) && value >= 0 && value < length;
}

function decodeBase58(value, maxLength) {
  if (typeof value !== "string" || value.length > maxLength || !BASE58_TEXT.test(value)) {
    return null;
  }
  const leadingZeros = value.match(/^1*/u)[0].length;
  let number = 0n;
  for (const digit of value.slice(leadingZeros)) {
    number = number * 58n + BigInt(BASE58.indexOf(digit));
  }
  const hex = number === 0n ? "" : number.toString(16);
  const evenHex = hex.length % 2 === 0 ? hex : `0${hex}`;
  return Buffer.concat([Buffer.alloc(leadingZeros), Buffer.from(evenHex, "hex")]);
}

function readPubkey(bytes, offset) {
  const publicKey = bytes.subarray(offset, offset + 32);
  if (publicKey.length !== 32 || publicKey.every(byte => byte === 0)) return null;
  let value = BigInt(`0x${publicKey.toString("hex")}`);
  let address = "";
  while (value > 0n) {
    address = BASE58[Number(value % 58n)] + address;
    value /= 58n;
  }
  for (const byte of publicKey) {
    if (byte !== 0) break;
    address = `1${address}`;
  }
  return address;
}

function validEnvelope(signature, slot) {
  return Number.isSafeInteger(slot) && slot > 0 && decodeBase58(signature, 88)?.length === 64;
}

function decodeEvent(body) {
  if (body.length < 16) return null;
  const eventTimestamp = body.readBigInt64LE(8);
  if (eventTimestamp <= 0n || eventTimestamp > MAX_DATE_SECONDS) return null;
  const event_timestamp_seconds = Number(eventTimestamp);
  const discriminator = body.toString("hex", 0, 8);

  if (discriminator === CREATE_POOL) {
    if (!CREATE_POOL_LENGTHS.has(body.length)) return null;
    if (body[333] > 1 || (body.length === 344 && (body[342] > 1 || body[343] > 1))) return null;
    const base_mint = readPubkey(body, 50);
    const quote_mint = readPubkey(body, 82);
    const pool_address = readPubkey(body, 173);
    if (!pool_address || !base_mint || !quote_mint || base_mint === quote_mint ||
        pool_address === base_mint || pool_address === quote_mint) return null;
    return { event_type: "CreatePoolEvent", pool_address, base_mint, quote_mint, event_timestamp_seconds };
  }

  if (discriminator !== BUY && discriminator !== SELL) return null;
  let tailOffset = 360;
  if (discriminator === BUY) {
    if (body.length < BUY_NAME_OFFSET || body[360] > 1) return null;
    const nameLength = body.readUInt32LE(BUY_NAME_LENGTH_OFFSET);
    if (nameLength !== 3 && nameLength !== 18) return null;
    tailOffset = BUY_NAME_OFFSET + nameLength;
    const name = body.toString("utf8", BUY_NAME_OFFSET, tailOffset);
    if (name !== "buy" && name !== "buy_exact_quote_in") return null;
  }
  const tailLength = body.length - tailOffset;
  if (!SWAP_TAIL_LENGTHS.has(tailLength) || (tailLength >= 57 && body[tailOffset + 48] > 1)) {
    return null;
  }
  const pool_address = readPubkey(body, SWAP_POOL_OFFSET);
  if (!pool_address) return null;
  return {
    event_type: discriminator === BUY ? "BuyEvent" : "SellEvent",
    pool_address,
    base_mint: null,
    quote_mint: null,
    event_timestamp_seconds,
  };
}

function walkPumpSwapLogs(logs, visit) {
  if (!Array.isArray(logs) || logs.length > MAX_LOG_LINES) return false;
  const frames = [];
  for (const [index, line] of logs.entries()) {
    if (typeof line !== "string" || line.length > MAX_LOG_LINE_LENGTH ||
        /^Log truncated\b/iu.test(line)) return false;

    const invocation = INVOKE.exec(line);
    if (invocation) {
      if (Number(invocation[2]) !== frames.length + 1) return false;
      frames.push(invocation[1]);
      continue;
    }

    const success = SUCCESS.exec(line);
    if (success) {
      if (frames.pop() !== success[1]) return false;
      continue;
    }

    // Failed frames and malformed boundaries invalidate the attribution.
    if (POSSIBLE_FRAME.test(line)) return false;
    if (frames.at(-1) === PUMPSWAP_PROGRAM_ID) visit(line, index);
  }
  return frames.length === 0;
}

export function hasScopedPumpSwapInstruction(logs, options) {
  let found = false;
  const valid = walkPumpSwapLogs(logs, line => {
    const prefix = "Program log: Instruction: ";
    if (!line.startsWith(prefix)) return;
    const name = line.slice(prefix.length);
    if (name === "CreatePool" || (options?.includeSwaps === true && SWAP_NAMES.has(name))) found = true;
  });
  return valid && found;
}

export function decodePumpSwapLogs(notification) {
  const { signature, slot, err, logs } = notification ?? {};
  if (err !== null || !validEnvelope(signature, slot)) return [];
  const events = [];
  const valid = walkPumpSwapLogs(logs, (line, log_index) => {
    const encoded = EVENT_LOG.exec(line)?.[1];
    if (!encoded || encoded.length > MAX_EVENT_BASE64_LENGTH) return;
    const body = Buffer.from(encoded, "base64");
    // Node's Base64 decoder otherwise silently tolerates malformed input.
    if (body.toString("base64") !== encoded) return;
    const event = decodeEvent(body);
    if (event) events.push({ signature, slot, ...event, log_index, event_source: "PROGRAM_DATA_LOG" });
  });
  return valid ? events : [];
}

// transaction is the complete getTransaction result using encoding: "json".
export function decodePumpSwapTransaction(envelope) {
  const { signature, slot, transaction } = envelope ?? {};
  const { meta, transaction: confirmed } = transaction ?? {};
  const message = confirmed?.message;
  if (!validEnvelope(signature, slot) || transaction?.slot !== slot || meta?.err !== null ||
      confirmed?.signatures?.[0] !== signature || !Array.isArray(meta?.innerInstructions) ||
      !Array.isArray(message?.accountKeys) || !Array.isArray(message?.instructions)) return [];

  const writable = meta.loadedAddresses?.writable ?? [];
  const readonly = meta.loadedAddresses?.readonly ?? [];
  if (!Array.isArray(writable) || !Array.isArray(readonly)) return [];
  const keys = [...message.accountKeys, ...writable, ...readonly];
  if (keys.length > 256 || !keys.every(key => typeof key === "string" && PROGRAM_KEY.test(key))) return [];

  const events = [];
  const seenGroups = new Set();
  for (const group of meta.innerInstructions) {
    const instruction_index = group?.index;
    if (!isIndex(instruction_index, message.instructions.length) || !Array.isArray(group.instructions) ||
        seenGroups.has(instruction_index)) return [];
    seenGroups.add(instruction_index);
    const outerProgramIndex = message.instructions[instruction_index]?.programIdIndex;
    if (!isIndex(outerProgramIndex, keys.length)) return [];
    const frames = [keys[outerProgramIndex]];

    for (const [inner_instruction_index, instruction] of group.instructions.entries()) {
      const depth = instruction?.stackHeight;
      const programIndex = instruction?.programIdIndex;
      if (!Number.isSafeInteger(depth) || depth < 2 || depth > frames.length + 1 ||
          !isIndex(programIndex, keys.length)) return [];

      frames.length = depth - 1;
      const parent = frames.at(-1);
      const program = keys[programIndex];
      frames.push(program);
      if (parent !== PUMPSWAP_PROGRAM_ID || program !== PUMPSWAP_PROGRAM_ID) continue;

      // Anchor self-CPI uses the single event-authority PDA account.
      const accounts = instruction.accounts;
      if (!Array.isArray(accounts) || accounts.length !== 1 || !isIndex(accounts[0], keys.length) ||
          keys[accounts[0]] !== EVENT_AUTHORITY) continue;
      const bytes = decodeBase58(instruction.data, MAX_CPI_BASE58_LENGTH);
      if (!bytes?.subarray(0, ANCHOR_CPI_TAG.length).equals(ANCHOR_CPI_TAG)) continue;
      const event = decodeEvent(bytes.subarray(ANCHOR_CPI_TAG.length));
      if (event) events.push({
        signature, slot, ...event,
        log_index: null, instruction_index, inner_instruction_index,
        event_source: "ANCHOR_SELF_CPI",
      });
    }
  }
  return events;
}
