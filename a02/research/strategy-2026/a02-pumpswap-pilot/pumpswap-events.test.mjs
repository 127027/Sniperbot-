import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  PUMPSWAP_PROGRAM_ID,
  decodePumpSwapLogs,
  decodePumpSwapTransaction,
  hasScopedPumpSwapInstruction,
} from "./pumpswap-events.mjs";

const POOL = "HDdRBMyVg8BXH8Zwz3EYLhsBfssS3RDncM16xa16bypB";
const BASE = "8qaUqpEvLPLL7Yy8Qrh9U3Bm2XfQgaHRRSc3iDe7pump";
const QUOTE = "So11111111111111111111111111111111111111112";
const poolKey = Buffer.from("f0f72320e0441355d4ac1d3eafc2472e3dd93513f596431a6c08579e2988d1f0", "hex");
const baseKey = Buffer.from("74738b164445e508442fece7af92c64b65002fdf034b502217e5bc5f47617ecf", "hex");
const quoteKey = Buffer.from("069b8857feab8184fb687f634618c035dac439dc1aeb3b5598a0f00000000001", "hex");
const otherKey = Buffer.from("ebd892d55d3c2d798b0d7385182b4ff0c718ae5b7ea62487042c2d92fb8d0f55", "hex");
const ROUTER = "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4";
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const AUTHORITY = "GS4CU59F31iL7aR2Q8zVS8DRrcRnXX1yjQ66TqNVQnaR";
const SIGNATURE = "4fqGV381e6h87Hn5vGm7W5MGivHFtTisS9G2UpbsuritcTmXPsPtU32BWF2Bw4yMxH1NAFgGtpWbuVfXbZt8xTBw";
const SLOT = 477601855;
const TIME = 1796430916;

const invoke = (program, depth) => `Program ${program} invoke [${depth}]`;
const success = program => `Program ${program} success`;
const eventLog = bytes => `Program data: ${bytes.toString("base64")}`;
const discriminator = name => createHash("sha256").update(`event:${name}`).digest().subarray(0, 8);

function u64(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(value));
  return bytes;
}

function i64(value) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigInt64LE(BigInt(value));
  return bytes;
}

function createPool({ timestamp = TIME, base = baseKey, quote = quoteKey, pool = poolKey } = {}) {
  return Buffer.concat([
    discriminator("CreatePoolEvent"), i64(timestamp), Buffer.from([1, 0]),
    otherKey, base, quote, Buffer.from([6, 9]),
    ...Array.from({ length: 7 }, (_, index) => u64(10 + index)),
    Buffer.from([254]), pool, otherKey, otherKey, otherKey, otherKey,
    Buffer.from([1]), u64(30), Buffer.from([0, 1]),
  ]);
}

function swap(name, instructionName = "buy_exact_quote_in") {
  const common = [
    discriminator(name), i64(TIME),
    ...Array.from({ length: 13 }, (_, index) => u64(100 + index)),
    poolKey, ...Array(6).fill(otherKey), u64(30), u64(1),
  ];
  const tail = [
    ...Array(4).fill(u64(1)),
    Buffer.alloc(16, 0xff), // signed virtual reserves may be negative
    Buffer.from([1]), ...Array(4).fill(u64(1)),
  ];
  if (name === "SellEvent") return Buffer.concat([...common, ...tail]);
  const encodedName = Buffer.from(instructionName);
  const nameLength = Buffer.alloc(4);
  nameLength.writeUInt32LE(encodedName.length);
  return Buffer.concat([
    ...common, Buffer.from([1]), u64(1), u64(2), u64(3), i64(-1), u64(5),
    nameLength, encodedName, ...tail,
  ]);
}

function notification(...logs) {
  return { signature: SIGNATURE, slot: SLOT, err: null, logs };
}

function ownedNotification(bytes) {
  return notification(invoke(PUMPSWAP_PROGRAM_ID, 1), eventLog(bytes), success(PUMPSWAP_PROGRAM_ID));
}

function encodeBase58(bytes) {
  const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const digits = [0];
  for (const byte of bytes) {
    let remainder = byte;
    for (let index = 0; index < digits.length; index += 1) {
      remainder += digits[index] * 256;
      digits[index] = remainder % 58;
      remainder = Math.floor(remainder / 58);
    }
    while (remainder > 0) {
      digits.push(remainder % 58);
      remainder = Math.floor(remainder / 58);
    }
  }
  return digits.reverse().map(digit => alphabet[digit]).join("");
}

function expectedEvent(fields = {}) {
  return {
    signature: SIGNATURE, slot: SLOT,
    event_type: "CreatePoolEvent",
    pool_address: POOL, base_mint: BASE, quote_mint: QUOTE,
    event_timestamp_seconds: TIME, log_index: 1, event_source: "PROGRAM_DATA_LOG",
    ...fields,
  };
}

function cpiEnvelope() {
  const anchorTag = createHash("sha256").update("anchor:event").digest().subarray(0, 8).reverse();
  const data = encodeBase58(Buffer.concat([anchorTag, createPool()]));
  return {
    signature: SIGNATURE, slot: SLOT,
    transaction: {
      slot: SLOT,
      transaction: {
        signatures: [SIGNATURE],
        message: { accountKeys: [ROUTER, PUMPSWAP_PROGRAM_ID], instructions: [{ programIdIndex: 0 }] },
      },
      meta: {
        err: null,
        loadedAddresses: { writable: [TOKEN], readonly: [AUTHORITY] },
        innerInstructions: [{
          index: 0,
          instructions: [
            { programIdIndex: 1, stackHeight: 2, accounts: [3], data: "" },
            { programIdIndex: 2, stackHeight: 3, accounts: [3], data: "" },
            { programIdIndex: 1, stackHeight: 3, accounts: [3], data },
          ],
        }],
      },
    },
  };
}

test("decodes a current CreatePool event and the earlier published layout", () => {
  const current = createPool();
  assert.equal(current.length, 344);
  for (const length of [334, 344]) {
    assert.deepEqual(decodePumpSwapLogs(ownedNotification(current.subarray(0, length))), [expectedEvent()]);
  }
  const extra = Buffer.concat([current, Buffer.from([1])]);
  assert.deepEqual(decodePumpSwapLogs(ownedNotification(extra)), []);
});

test("enforces emit owner at every CPI depth and never accepts a literal log message as a runtime frame", () => {
  const line = eventLog(createPool());
  const input = notification(
    invoke(ROUTER, 1), line, `Program log: ${invoke(PUMPSWAP_PROGRAM_ID, 2)}`, line,
    invoke(PUMPSWAP_PROGRAM_ID, 2), invoke(TOKEN, 3), line, success(TOKEN),
    line, success(PUMPSWAP_PROGRAM_ID), line, success(ROUTER),
  );
  assert.deepEqual(decodePumpSwapLogs(input), [expectedEvent({ log_index: 8 })]);
});

test("rejects failed, malformed, incomplete and truncated runtime envelopes", () => {
  const start = invoke(PUMPSWAP_PROGRAM_ID, 1);
  const line = eventLog(createPool());
  const end = success(PUMPSWAP_PROGRAM_ID);
  for (const input of [
    null,
    { ...notification(start, line, end), err: { InstructionError: [0, "InvalidArgument"] } },
    { ...notification(start, line, end), signature: "invalid" },
    { ...notification(start, line, end), slot: -1 },
    notification(start, line),
    notification(start, line, `Program ${PUMPSWAP_PROGRAM_ID} failed: custom program error: 0x1`),
    notification(start, line, "Log truncated"),
    notification(start, line, success(TOKEN)),
    notification(start, invoke(TOKEN, 3), line, success(TOKEN), end),
    notification(start, line, end, `Program ${TOKEN} invoke [0]`),
    notification(start, line, end, 3),
  ]) {
    assert.deepEqual(decodePumpSwapLogs(input), []);
  }
});

test("rejects invalid Anchor bytes, mint identity, Booleans and signed timestamps", () => {
  const badDiscriminator = createPool();
  badDiscriminator[0] = 0;
  const badBoolean = createPool();
  badBoolean[343] = 2;
  for (const body of [
    createPool({ timestamp: -1 }),
    createPool({ timestamp: 0 }),
    createPool({ timestamp: (2n ** 63n) - 1n }),
    createPool({ pool: Buffer.alloc(32) }),
    createPool({ base: quoteKey }),
    ...[333, 340, 342, 343].map(length => createPool().subarray(0, length)),
    badDiscriminator, badBoolean,
  ]) {
    assert.deepEqual(decodePumpSwapLogs(ownedNotification(body)), []);
  }

  const line = eventLog(createPool());
  assert.deepEqual(decodePumpSwapLogs(notification(
    invoke(PUMPSWAP_PROGRAM_ID, 1),
    line.slice(0, -1), `${line}=`, line.replace("Program data:", "Program log: Program data:"),
    success(PUMPSWAP_PROGRAM_ID),
  )), []);
});

test("decodes buy and sell event pool and time, and leaves absent mint fields empty", () => {
  for (const [eventType, body, tailStart] of [
    ["BuyEvent", swap("BuyEvent"), 423],
    ["BuyEvent", swap("BuyEvent", "buy"), 408],
    ["SellEvent", swap("SellEvent"), 360],
  ]) {
    for (const tail of [0, 16, 32, 57, 73, 81]) {
      assert.deepEqual(decodePumpSwapLogs(ownedNotification(body.subarray(0, tailStart + tail))), [
        expectedEvent({ event_type: eventType, base_mint: null, quote_mint: null }),
      ]);
    }
    assert.deepEqual(decodePumpSwapLogs(ownedNotification(body.subarray(0, tailStart + 48))), []);
  }
  assert.deepEqual(decodePumpSwapLogs(ownedNotification(swap("BuyEvent", "bad"))), []);
});

test("fallback hints distinguish scoped pool creations, scoped swaps and foreign log messages", () => {
  const start = invoke(PUMPSWAP_PROGRAM_ID, 1);
  const end = success(PUMPSWAP_PROGRAM_ID);
  const create = "Program log: Instruction: CreatePool";
  const buy = "Program log: Instruction: BuyExactQuoteIn";
  assert.equal(hasScopedPumpSwapInstruction([start, create, end]), true);
  assert.equal(hasScopedPumpSwapInstruction([start, buy, end]), false);
  assert.equal(hasScopedPumpSwapInstruction([start, buy, end], { includeSwaps: true }), true);
  assert.equal(hasScopedPumpSwapInstruction([start, invoke(TOKEN, 2), create, success(TOKEN), end]), false);
  assert.equal(hasScopedPumpSwapInstruction([start, create]), false);
});

test("decodes exact self-CPI creation with loaded accounts and nested CPI caller", () => {
  assert.deepEqual(decodePumpSwapTransaction(cpiEnvelope()), [
    expectedEvent({
      log_index: null, instruction_index: 0, inner_instruction_index: 2, event_source: "ANCHOR_SELF_CPI",
    }),
  ]);
});

test("rejects CPI data with mismatched receipt, error, parent, program, authority or tag", () => {
  const setEvent = (row, fields) => Object.assign(row.transaction.meta.innerInstructions[0].instructions[2], fields);
  for (const change of [
    row => { row.slot += 1; },
    row => { row.transaction.transaction.signatures[0] = "different"; },
    row => { row.transaction.meta.err = "error"; },
    row => { row.transaction.meta.innerInstructions[0].instructions[0].programIdIndex = 0; },
    row => setEvent(row, { programIdIndex: 2 }),
    row => setEvent(row, { accounts: [2] }),
    row => setEvent(row, { accounts: "3" }),
    row => setEvent(row, { stackHeight: null }),
    row => setEvent(row, { data: "1111111111111111111111111111111111111111111" }),
  ]) {
    const row = cpiEnvelope();
    change(row);
    assert.deepEqual(decodePumpSwapTransaction(row), []);
  }
  assert.deepEqual(decodePumpSwapTransaction(null), []);
});
