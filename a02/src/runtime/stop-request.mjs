import {open, unlink} from "node:fs/promises";
import path from "node:path";

const instancePattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;

function requestPath(dataDir, instanceId) {
  if (typeof instanceId !== "string" || !instancePattern.test(instanceId)) throw new Error("INVALID_SUPERVISOR_INSTANCE");
  return path.join(dataDir, "status", "stop-" + instanceId);
}

export async function requestSupervisorStop(dataDir, status, now = Date.now()) {
  const age = now - Date.parse(status?.generated_at);
  if (status?.schema_version !== "a02.supervisor.v1" || status.mode !== "PAPER_ONLY" ||
      !["RUNNING", "DEGRADED", "STOPPING"].includes(status.status) ||
      !Number.isFinite(age) || age < 0 || age > 30_000) {
    throw new Error("NO_CURRENT_SUPERVISOR");
  }
  const file = requestPath(dataDir, status.instance_id);
  if (status.status === "STOPPING") return;
  try {
    const handle = await open(file, "wx");
    await handle.close();
  } catch (error) {
    if (error.code !== "EEXIST") throw error;
  }
}

export async function takeSupervisorStop(dataDir, instanceId) {
  try {
    await unlink(requestPath(dataDir, instanceId));
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}
