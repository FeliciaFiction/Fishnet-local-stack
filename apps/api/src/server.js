import http from "node:http";
import { spawn } from "node:child_process";
import { createApp } from "./app.js";

const app = createApp();
const port = Number(process.env.PORT || 9665);

const server = http.createServer(app.handler);
server.listen(port, () => {
  console.log(`fishnet-private-stack API listening on :${port}`);
  maybeStartFishnet(port);
});

let fishnetProc = null;

function maybeStartFishnet(port) {
  const enabled = String(process.env.FISHNET_AUTOSTART || "").toLowerCase();
  if (!(enabled === "1" || enabled === "true" || enabled === "yes")) return;

  const bin = process.env.FISHNET_BIN || "fishnet";
  const endpoint = process.env.FISHNET_ENDPOINT || `http://127.0.0.1:${port}/fishnet`;
  const argsRaw = process.env.FISHNET_ARGS || "--no-conf run";
  const args = argsRaw.split(" ").filter(Boolean);
  const finalArgs = ["--endpoint", endpoint, ...args];

  console.log(`starting fishnet: ${bin} ${finalArgs.join(" ")}`);
  fishnetProc = spawn(bin, finalArgs, { stdio: "inherit", shell: false });
  fishnetProc.on("exit", (code, signal) => {
    console.log(`fishnet exited (code=${code ?? "null"}, signal=${signal ?? "null"})`);
    fishnetProc = null;
  });
  fishnetProc.on("error", (err) => {
    console.error(`failed to start fishnet: ${err.message}`);
    fishnetProc = null;
  });
}

function shutdown() {
  if (fishnetProc && !fishnetProc.killed) {
    fishnetProc.kill("SIGTERM");
  }
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
