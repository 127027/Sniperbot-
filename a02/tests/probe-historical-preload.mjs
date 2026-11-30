import {fixtureFetch} from "../src/adapters/probe-fixtures.mjs";
// The old script has no offline switch: intercept every fetch for the
// historical regression. The fixed script injects its own offline transport.
globalThis.fetch=fixtureFetch;
