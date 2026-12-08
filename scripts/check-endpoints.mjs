#!/usr/bin/env node

/**
 * Community endpoint health checker.
 *
 * Parses the Mainnet Beta and Mocha network MDX pages, extracts community
 * endpoints, checks reachability,
 * and removes unreachable endpoints from the files.
 *
 * Exit codes:
 *   0 — all endpoints reachable (or removals written successfully)
 *   1 — fatal error
 */

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const __dirname = path.dirname(SCRIPT_PATH);
const ROOT = path.resolve(__dirname, "..");

const NETWORK_FILES = [
  "app/operate/networks/mainnet-beta/page.mdx",
  "app/operate/networks/mocha-testnet/page.mdx",
];

const TCP_TIMEOUT_MS = 10_000;
const HTTP_TIMEOUT_MS = 15_000;
const CONCURRENCY = 6;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** True if the endpoint string contains MDX template variables. */
function hasTemplateVar(s) {
  return /\{\{|{constants/.test(s);
}

function getEndpointHost(raw) {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value) || /^wss?:\/\//i.test(value)) {
    try {
      return new URL(value).hostname.toLowerCase();
    } catch {
      return "";
    }
  }

  const withoutPath = value.split("/")[0];
  if (withoutPath.startsWith("[")) {
    const ipv6Match = withoutPath.match(/^\[([^\]]+)\](?::\d+)?$/);
    return ipv6Match ? ipv6Match[1].toLowerCase() : "";
  }

  const [host] = withoutPath.split(":");
  return host.toLowerCase();
}

function matchesHostname(hostname, suffix) {
  return hostname === suffix || hostname.endsWith(`.${suffix}`);
}

function inferEndpointKind(value, fallback = "rpc") {
  const lower = value.toLowerCase();
  if (/websocket|wss?:/.test(lower)) return "websocket";
  if (/\bgrpc\b/.test(lower)) return "grpc";
  if (/\bapi\b|\blcd\b|\brest\b/.test(lower)) return "api";
  if (/\brpc\b|\bconsensus\b/.test(lower)) return "rpc";
  return fallback;
}

/** True for Celestia-operated (non-community) hostnames. */
function isOfficialEndpoint(s) {
  const hostname = getEndpointHost(s);
  return [
    "celestia-mocha.com",
    "celestia.com",
    "quicknode.com",
  ].some((suffix) => matchesHostname(hostname, suffix));
}

/** TCP connect check. Resolves true (ok) or false (failed). */
function checkTcp(host, port) {
  return new Promise((resolve) => {
    const sock = new net.Socket();
    sock.setTimeout(TCP_TIMEOUT_MS);
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("timeout", () => {
      sock.destroy();
      resolve(false);
    });
    sock.once("error", () => {
      sock.destroy();
      resolve(false);
    });
    sock.connect(port, host);
  });
}

/** HTTP(S) reachability check. Resolves true when the server returns any HTTP response. */
async function checkHttp(url) {
  for (const method of ["HEAD", "GET"]) {
    let timer;
    try {
      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
      await fetch(url, {
        method,
        signal: controller.signal,
        redirect: "follow",
      });
      return true;
    } catch {
      // try next method
    } finally {
      clearTimeout(timer);
    }
  }
  return false;
}

/** Run an array of async fns with bounded concurrency. */
async function pMap(items, fn, concurrency) {
  const results = [];
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      results[idx] = await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

// ---------------------------------------------------------------------------
// Endpoint extraction
// ---------------------------------------------------------------------------

/**
 * Extract community endpoints from a Mocha network MDX file.
 *
 * Looks for sections like:
 *   ## Community RPC endpoints
 *   ## Community API endpoints
 *   ## Community gRPC endpoints
 * and backtick endpoints in bullet items (`- \`<endpoint>\``) or table cells.
 */
function extractMochaEndpoints(content) {
  const endpoints = [];
  const lines = content.split("\n");
  let inCommunitySection = false;
  let endpointKind = "rpc";
  let tableHeaders = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Detect community section headers
    if (/^#{2,3}\s+Community\b/i.test(line)) {
      inCommunitySection = true;
      endpointKind = inferEndpointKind(line);
      tableHeaders = [];
      continue;
    }
    // A new heading of equal or higher level ends the section
    if (inCommunitySection && /^#{1,3}\s+/.test(line) && !/^#{2,3}\s+Community\b/i.test(line)) {
      inCommunitySection = false;
      tableHeaders = [];
      continue;
    }
    if (!inCommunitySection) continue;

    // Match bullet list endpoints:  - `endpoint` or - `endpoint`
    const bullet = line.match(/^-\s+`([^`]+)`/);
    if (bullet) {
      const raw = bullet[1];
      if (hasTemplateVar(raw) || isOfficialEndpoint(raw)) continue;
      endpoints.push({
        raw,
        lineIndex: i,
        line,
        endpointKind: inferEndpointKind(raw, endpointKind),
      });
      continue;
    }

    // Markdown table rows under the same community headings.
    if (!line.startsWith("|")) {
      tableHeaders = [];
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((cell) => cell.trim());
    if (tableHeaders.length === 0) {
      if (/^provider$/i.test(cells[0])) tableHeaders = cells;
      continue;
    }
    if (/^\|\s*[-:]+/.test(line)) continue;

    // The consensus and bridge tables share one host across separate port columns.
    const hostColumn = tableHeaders.findIndex((header) => /^endpoint\b/i.test(header));
    const portColumns = tableHeaders.flatMap((header, column) =>
      /^(?:rpc|grpc|gateway) port$/i.test(header) ? [column] : [],
    );
    if (hostColumn >= 0 && portColumns.length > 0) {
      const host = cells[hostColumn]?.match(/^`([^`]+)`$/)?.[1];
      if (!host || hasTemplateVar(host) || isOfficialEndpoint(host)) continue;
      // Leave unfamiliar port formats untouched: the row might still advertise a service.
      const unrecognisedPort = portColumns.some((column) => {
        const value = cells[column];
        return value !== "-" && (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535);
      });
      if (unrecognisedPort) continue;

      const hostname = getEndpointHost(host);
      if (!hostname) continue;
      for (const column of portColumns) {
        if (cells[column] === "-") continue;
        const port = Number(cells[column]);
        const raw = `${hostname}:${port}`;
        endpoints.push({
          raw,
          lineIndex: i,
          line,
          portColumn: column,
          check: { type: "tcp", host: hostname, port, label: raw },
        });
      }
      continue;
    }

    for (const cell of cells) {
      const m = cell.match(/`([^`]+)`/);
      if (!m) continue;
      const raw = m[1];
      if (hasTemplateVar(raw) || isOfficialEndpoint(raw) || raw === "-") continue;
      endpoints.push({
        raw,
        lineIndex: i,
        line,
        endpointKind: inferEndpointKind(raw, endpointKind),
      });
    }
  }
  return endpoints;
}

/**
 * Extract community endpoints from a Mainnet-style table MDX file.
 *
 * Looks for the "### Community consensus endpoints" section and parses
 * the markdown table rows. Each row has:
 *   | Provider | RPC | API | gRPC | WebSocket |
 */
function extractMainnetTableEndpoints(content) {
  const endpoints = [];
  const lines = content.split("\n");
  let inSection = false;
  let headerParsed = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (/^#{2,3}\s+Community consensus endpoints/i.test(line)) {
      inSection = true;
      headerParsed = false;
      continue;
    }
    if (inSection && /^#{1,3}\s+/.test(line) && !/^#{4,}\s+/.test(line)) {
      inSection = false;
      continue;
    }
    if (!inSection) continue;

    // Skip non-table lines, header row, and separator row
    if (!line.startsWith("|")) continue;
    if (!headerParsed) {
      // First table row is the header
      if (/Provider/i.test(line)) {
        headerParsed = true; // next pipe-row is separator, then data
      }
      continue;
    }
    // Skip separator row
    if (/^\|\s*[-:]+/.test(line)) continue;

    // Parse table cells
    const cells = line
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    if (cells.length < 4) continue;

    // cells: [provider, rpc, api, grpc, ws?]
    const endpointKinds = ["rpc", "api", "grpc", "websocket"];
    const endpointEntries = [];
    for (let ci = 1; ci < cells.length; ci++) {
      const m = cells[ci].match(/`([^`]+)`/);
      if (!m) continue;
      const raw = m[1];
      if (hasTemplateVar(raw) || isOfficialEndpoint(raw) || raw === "-") continue;
      endpointEntries.push({ raw, endpointKind: endpointKinds[ci - 1] ?? "rpc" });
    }
    if (endpointEntries.length > 0) {
      endpoints.push({ lineIndex: i, line, endpointEntries, provider: cells[0] });
    }
  }
  return endpoints;
}

// ---------------------------------------------------------------------------
// Endpoint → check descriptor
// ---------------------------------------------------------------------------

/**
 * Given a raw endpoint string and endpoint kind, return a descriptor for checking.
 *   - HTTP(S)/API endpoints  →  HTTP reachability probe
 *   - WebSocket endpoints    →  HTTP reachability probe against the upgrade URL
 *   - `host:port`            →  TCP probe, except scheme-less API endpoints
 *   - bare RPC host          →  TCP probe on port 26657, then HTTPS fallback
 *   - bare gRPC host         →  TCP probe on port 9090
 */
function getExplicitPort(raw) {
  const value = raw.trim();
  if (/^https?:\/\//i.test(value) || /^wss?:\/\//i.test(value)) {
    try {
      const port = new URL(value).port;
      return port ? Number(port) : null;
    } catch {
      return null;
    }
  }

  const withoutPath = value.split("/")[0];
  const ipv6Match = withoutPath.match(/^\[[^\]]+\]:(\d+)$/);
  if (ipv6Match) return Number(ipv6Match[1]);

  const portMatch = withoutPath.match(/^[^:]+:(\d+)$/);
  return portMatch ? Number(portMatch[1]) : null;
}

function toHttpUrl(raw) {
  const value = raw.trim().replace(/\/+$/, "");
  if (/^https?:\/\//i.test(raw)) {
    return value;
  }

  const port = getExplicitPort(value);
  const scheme = port && port !== 443 ? "http" : "https";
  return `${scheme}://${value}`;
}

export function resolveCheck(raw, endpointKind = "rpc") {
  if (/^wss?:\/\//i.test(raw)) {
    // WebSocket endpoints: check via HTTP since they need an HTTP upgrade handshake.
    const httpUrl = raw.replace(/^wss:/i, "https:").replace(/^ws:/i, "http:");
    return { type: "http", url: httpUrl, label: raw };
  }

  if (/^https?:\/\//i.test(raw) || endpointKind === "api") {
    return { type: "http", url: toHttpUrl(raw), label: raw };
  }

  // host:port
  const colonMatch = raw.match(/^([^:]+):(\d+)(.*)$/);
  if (colonMatch) {
    return { type: "tcp", host: colonMatch[1], port: Number(colonMatch[2]), label: raw };
  }

  if (endpointKind === "rpc") {
    return {
      type: "tcp-http",
      host: getEndpointHost(raw),
      port: 26657,
      url: toHttpUrl(raw),
      label: raw,
    };
  }

  const defaultPort = endpointKind === "grpc" ? 9090 : 26657;
  return { type: "tcp", host: raw, port: defaultPort, label: raw };
}

export async function checkEndpoint(
  check,
  { checkHttpFn = checkHttp, checkTcpFn = checkTcp } = {},
) {
  if (check.type === "http") {
    return checkHttpFn(check.url);
  }
  if (check.type === "tcp-http") {
    const tcpOk = await checkTcpFn(check.host, check.port);
    return tcpOk || checkHttpFn(check.url);
  }
  return checkTcpFn(check.host, check.port);
}

export function replaceEndpointWithPlaceholder(line, raw) {
  const endpoint = "`" + raw + "`";
  return line.replace(endpoint, "-".padEnd(endpoint.length));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

export async function checkNetworkFiles(root = ROOT, probes) {
  const removals = []; // { network, endpoint, file }

  for (const relPath of NETWORK_FILES) {
    const absPath = path.join(root, relPath);
    let fileHandle;
    try {
      fileHandle = await fs.promises.open(absPath, "r+");
    } catch (error) {
      if (error?.code === "ENOENT") {
        console.log(`Skipping ${relPath} (file not found)`);
        continue;
      }
      throw error;
    }

    try {
      const content = await fileHandle.readFile({ encoding: "utf-8" });
      const networkName = relPath.includes("mainnet")
        ? "mainnet-beta"
        : "mocha-testnet";

      console.log(`\n=== ${networkName} ===`);

      // --- Determine parser based on network ---
      let checkItems; // { raw, lineIndex, line, check }[]

      if (networkName === "mocha-testnet") {
        const eps = extractMochaEndpoints(content);
        checkItems = eps.map((ep) => ({
          ...ep,
          check: ep.check ?? resolveCheck(ep.raw, ep.endpointKind),
          rowEndpoints: [ep.raw],
        }));
      } else if (networkName === "mainnet-beta") {
        const rows = extractMainnetTableEndpoints(content);
        checkItems = [];
        for (const row of rows) {
          for (const entry of row.endpointEntries) {
            checkItems.push({
              raw: entry.raw,
              endpointKind: entry.endpointKind,
              lineIndex: row.lineIndex,
              line: row.line,
              provider: row.provider,
              check: resolveCheck(entry.raw, entry.endpointKind),
              rowEndpoints: row.endpointEntries.map((ep) => ep.raw),
            });
          }
        }
      }

      if (checkItems.length === 0) {
        console.log("  No community endpoints found to check.");
        continue;
      }

      console.log(`  Found ${checkItems.length} community endpoint(s) to check.`);

      // --- Check endpoints ---
      const results = await pMap(
        checkItems,
        async (item) => {
          const { check } = item;
          const ok = await checkEndpoint(check, probes);
          const status = ok ? "OK" : "FAILED";
          console.log(`  ${status}: ${check.label}`);
          return { ...item, ok };
        },
        CONCURRENCY,
      );

      // --- Collect failed endpoints ---
      const failed = results.filter((r) => !r.ok);
      if (failed.length === 0) {
        console.log("  All endpoints reachable.");
        continue;
      }

      // Group by lineIndex
      const failedByLine = new Map();
      const allByLine = new Map();
      for (const r of results) {
        if (!allByLine.has(r.lineIndex)) allByLine.set(r.lineIndex, []);
        allByLine.get(r.lineIndex).push(r);
      }
      for (const r of failed) {
        if (!failedByLine.has(r.lineIndex)) failedByLine.set(r.lineIndex, []);
        failedByLine.get(r.lineIndex).push(r);
      }

      // --- Apply fixes per line ---
      const lines = content.split("\n");
      const linesToRemove = new Set();
      let removedRows = 0;
      let editedRows = 0;

      for (const [lineIndex, lineFailures] of failedByLine) {
        const lineAll = allByLine.get(lineIndex);
        const allFailed = lineAll.every((r) => !r.ok);

        if (allFailed) {
          // Every endpoint in this line/row is down — remove the whole line
          linesToRemove.add(lineIndex);
          if (networkName === "mocha-testnet" && lines[lineIndex].startsWith("-")) {
            let next = lineIndex + 1;
            while (next < lines.length && /^\s+-/.test(lines[next])) {
              linesToRemove.add(next);
              next++;
            }
          }
          removedRows++;
        } else {
          // Partial failure in a table row — replace broken cells with `-`
          let edited = lines[lineIndex];
          for (const r of lineFailures) {
            if (r.portColumn === undefined) {
              edited = replaceEndpointWithPlaceholder(edited, r.raw);
            } else {
              const cells = edited.split("|");
              const index = r.portColumn + 1; // First cell follows the opening pipe.
              cells[index] = cells[index].replace(/\d+/, (port) => "-".padEnd(port.length));
              edited = cells.join("|");
            }
          }
          lines[lineIndex] = edited;
          editedRows++;
        }

        for (const r of lineFailures) {
          removals.push({ network: networkName, endpoint: r.raw, file: relPath });
        }
      }

      const newLines = lines.filter((_, idx) => !linesToRemove.has(idx));
      await fileHandle.truncate(0);
      await fileHandle.write(newLines.join("\n"), 0, "utf-8");
      console.log(
        `  Fixed ${removedRows + editedRows} row(s) in ${relPath} (${linesToRemove.size} line(s) removed, ${editedRows} row(s) edited)`,
      );
    } finally {
      await fileHandle.close();
    }
  }

  // --- Summary ---
  if (removals.length === 0) {
    console.log("\nAll community endpoints are reachable. No changes made.");
  } else {
    console.log(`\n=== Summary: ${removals.length} endpoint(s) removed ===`);
    const summary = removals.map((r) => `- [${r.network}] ${r.endpoint}`).join("\n");
    console.log(summary);

    // Write summary to a file for the workflow to read
    const summaryPath = path.join(root, "endpoint-check-summary.txt");
    fs.writeFileSync(summaryPath, summary);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === SCRIPT_PATH) {
  checkNetworkFiles().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
