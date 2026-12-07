import path from "node:path";
import {fileURLToPath} from "node:url";
import {setTimeout as delay} from "node:timers/promises";
import {readJson} from "../src/storage/index.mjs";
import {requestSupervisorStop} from "../src/runtime/stop-request.mjs";

const dataDir = fileURLToPath(new URL("../.a02-data", import.meta.url));
const statusPath = path.join(dataDir, "status", "supervisor.json");

try {
  const status = await readJson(statusPath, null);
  await requestSupervisorStop(dataDir, status);
  console.log("A02 stoppt. Laufende Arbeit wird kontrolliert beendet.");
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const current = await readJson(statusPath, null);
    if (current?.instance_id !== status.instance_id) throw new Error("SUPERVISOR_INSTANCE_CHANGED");
    if (current.status === "STOPPED") break;
    await delay(500);
  }
  const finalStatus = await readJson(statusPath, null);
  if (finalStatus?.instance_id !== status.instance_id || finalStatus.status !== "STOPPED") {
    throw new Error("STOP_NOT_CONFIRMED");
  }
  console.log("A02 wurde beendet.");
} catch (error) {
  const reason = error.message === "NO_CURRENT_SUPERVISOR" ? "Kein laufender A02-Bot gefunden." : "Stopp konnte nicht bestaetigt werden.";
  console.error(reason);
  process.exitCode = 1;
}
