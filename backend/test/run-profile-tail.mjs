import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";

const scratch = await mkdtemp(join(tmpdir(), "crm-tail-test-"));
const data = join(scratch, "pg"), pwfile = join(scratch, "test-password");
const password = randomBytes(32).toString("hex");
await writeFile(pwfile, password, { mode: 0o600 });
const listener = createServer();
await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
const port = String(listener.address().port);
await new Promise(resolve => listener.close(resolve));
const args = ["-h", "127.0.0.1", "-p", port, "-U", "testroot"];
function run(bin, argv) {
  const result = spawnSync(bin, argv, { stdio: "inherit", windowsHide: true,
    env: { ...process.env, PGPASSWORD: password, PGCLIENTENCODING: "UTF8" } });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(bin + " exited with " + result.status);
}
let running = false;
try {
  run("initdb", ["-D", data, "-U", "testroot", "-A", "scram-sha-256", "-E", "UTF8", "--no-locale", "--no-sync", "--pwfile=" + pwfile]);
  run("pg_ctl", ["-D", data, "-l", join(scratch, "pg.log"), "-o", "-h 127.0.0.1 -p " + port, "-w", "start"]);
  running = true;
  run("createdb", [...args, "crm_test_tail"]);
  run("psql", [...args, "-X", "-d", "crm_test_tail", "-f", fileURLToPath(new URL("./profile-tail-payments.sql", import.meta.url))]);
} finally {
  if (running) run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
  await rm(scratch, { recursive: true, force: true });
}
