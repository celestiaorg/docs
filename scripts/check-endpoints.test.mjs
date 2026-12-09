import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import * as endpointChecker from "./check-endpoints.mjs";

const { checkEndpoint, resolveCheck } = endpointChecker;

test("bare RPC hosts fall back from the default TCP port to HTTPS", () => {
  assert.deepEqual(resolveCheck("rpc.example.com", "rpc"), {
    type: "tcp-http",
    host: "rpc.example.com",
    port: 26657,
    url: "https://rpc.example.com",
    label: "rpc.example.com",
  });
});

test("RPC paths use the hostname for TCP and preserve the path for HTTPS", () => {
  assert.deepEqual(resolveCheck("rpc.example.com/v1/project", "rpc"), {
    type: "tcp-http",
    host: "rpc.example.com",
    port: 26657,
    url: "https://rpc.example.com/v1/project",
    label: "rpc.example.com/v1/project",
  });
});

test("RPC fallback tries HTTPS when the default TCP port is closed", async () => {
  const attempts = [];
  const ok = await checkEndpoint(
    {
      type: "tcp-http",
      host: "rpc.example.com",
      port: 26657,
      url: "https://rpc.example.com",
    },
    {
      checkTcpFn: async () => {
        attempts.push("tcp");
        return false;
      },
      checkHttpFn: async () => {
        attempts.push("http");
        return true;
      },
    },
  );

  assert.equal(ok, true);
  assert.deepEqual(attempts, ["tcp", "http"]);
});

test("explicit RPC ports and bare gRPC hosts keep TCP-only checks", () => {
  assert.deepEqual(resolveCheck("rpc.example.com:26657", "rpc"), {
    type: "tcp",
    host: "rpc.example.com",
    port: 26657,
    label: "rpc.example.com:26657",
  });
  assert.deepEqual(resolveCheck("grpc.example.com", "grpc"), {
    type: "tcp",
    host: "grpc.example.com",
    port: 9090,
    label: "grpc.example.com",
  });
});

test("endpoint removal preserves markdown table width", () => {
  const row = "| Provider | `rpc.example.com` | `api.example.com` |";
  const updated = endpointChecker.replaceEndpointWithPlaceholder(row, "rpc.example.com");

  assert.equal(updated.length, row.length);
  assert.equal(updated, "| Provider | -                 | `api.example.com` |");
});

test("Mocha tables probe advertised ports and retain a provider's reachable services", async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), "check-mocha-endpoints-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, "app/operate/networks/mocha-testnet");
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, "page.mdx");
  const rows = [
    "### Community consensus endpoints",
    "| Provider | Endpoint for `--core.ip` | RPC port | gRPC port |",
    "| --- | --- | --- | --- |",
    "| Both | `rpc.example.com` | 443 | 9090 |",
    "| gRPC only | `consensus.example.net` | - | 9090 |",
    "| Unknown | `unknown.example.com` | custom | 9090 |",
    "",
    "## Community gRPC endpoints",
    "- `grpc.example.com`",
    "",
    "| Provider | RPC | gRPC |",
    "| --- | --- | --- |",
    "| Column style | `rpc.column.example.com` | `grpc.column.example.com` |",
    "",
    "## Community bridge node endpoints",
    "| Provider | Endpoint | RPC Port | Gateway Port |",
    "| --- | --- | --- | --- |",
    "| Bridge | `da.example.com` | 26658 | - |",
    "| Offline | `down.example.com` | 26658 | - |",
  ];
  await writeFile(file, rows.join("\n"));

  const attempts = [];
  await endpointChecker.checkNetworkFiles(root, {
    checkTcpFn: async (host, port) => {
      attempts.push(`${host}:${port}`);
      return port !== 443 && host !== "down.example.com";
    },
    checkHttpFn: () => assert.fail("Unexpected HTTP fallback"),
  });

  assert.deepEqual(attempts.sort(), [
    "consensus.example.net:9090", "da.example.com:26658", "down.example.com:26658",
    "grpc.example.com:9090", "rpc.example.com:443", "rpc.example.com:9090",
  ]);
  assert.equal(await readFile(file, "utf8"), rows.slice(0, -1).join("\n")
    .replace("| 443 |", "| -   |"));
  const summary = await readFile(path.join(root, "endpoint-check-summary.txt"), "utf8");
  assert.deepEqual(summary.split("\n"), [
    "- [mocha-testnet] rpc.example.com:443",
    "- [mocha-testnet] down.example.com:26658",
  ]);
});
