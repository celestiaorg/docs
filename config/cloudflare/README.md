# Agent readiness at the edge

Cloudflare Pages runs `worker/index.js` alongside the static documentation.
The Worker serves each generated `.md` file at its normal page URL when the
client prefers `Accept: text/markdown`. Browsers receive HTML. It also supplies
HTTP discovery `Link` headers and the RFC 9727 API catalog media type.
No paid Markdown converter or separate configuration rule is needed.

Follow the [cutover runbook](../../.github/CLOUDFLARE-CUTOVER.md) to move
`docs.celestia.org` from GitHub Pages. Merging code does not switch that domain.

## Verify the deployment

```bash
node scripts/check-cloudflare-deployment.mjs https://docs.celestia.org
```

The smoke test checks real pages, assets, MCP tools, the API catalog, and
HTML → Markdown → HTML requests to the homepage and a nested Go guide.
Negotiated Markdown must match the static `.md` file, with `Content-Type:
text/markdown` and `Vary: Accept`. Successful HTML responses use `Cache-Control:
private, no-cache`: browsers may store HTML and revalidate it with the asset ETag
before reuse. Negotiated Markdown and HTML errors keep `private, no-store`.
Shared caches must not store either representation at negotiated URLs;
`Vary: Accept` alone does not isolate the Cloudflare cache. Pages source assets
retain their normal caching. Explicit `.md` URLs remain available.

Run a fresh [Content Site scan](https://isitagentready.com/docs.celestia.org?profile=content)
and [Is Agentic scan](https://is-agentic.com/scan/docs.celestia.org) after cutover.
Record timestamps and failed requests alongside scores. These scanners measure
different capabilities; local tests do not establish production scores.

## Reduce Worker usage

`public/_routes.json` is copied into the build output and excludes bundled assets,
images, fonts, favicons, and audit PDFs from the Pages Worker. These requests are
served directly by Pages and do not consume the Workers request allowance.
The `/assets/` exclusions match file types because Vocs also puts Markdown there.
HTML, Markdown, discovery files, and MCP endpoints continue through the Worker.
Excluded assets no longer receive its discovery headers or custom error responses.

Production also excludes `/RSC/*`. The Waku router fetches one of these files for
every in-site page change, so a single visit can cost several Worker requests.
On `docs.celestia.org` the fetch is same-origin and needs no CORS preflight.

Preview builds keep `/RSC/*` on the Worker. Their HTML sets `<base href>` to the
PR alias, so browsing an immutable deployment URL fetches navigation data
cross-origin, and the custom `X-Waku-Router-Skip` header triggers a preflight.
Static Pages answers `OPTIONS` with HTTP 405, which fails the preflight; the
Worker answers it. `scripts/prepare-cloudflare.mjs` removes the exclusion when
`DOCS_PREVIEW=1`.

Production immutable URLs and `celestia-docs.pages.dev` set `<base href>` to
`docs.celestia.org`, so in-site navigation from them is cross-origin and fails
after this change. Load pages there directly, or use `docs.celestia.org`.

The artifact check verifies the exclusions against the actual build output. The
deployment smoke test checks that assets lack the Worker's discovery header while
navigation, content negotiation, discovery, and MCP still work.

Asset exclusions reduce usage but do not remove the shared daily quota. The
account owner can separately select **Workers & Pages → celestia-docs → Settings
→ Runtime → Fail open / closed → Fail open** to serve static files when the free
allowance is exhausted. Test static navigation before relying on this fallback:
MCP, same-URL Markdown negotiation, and Worker-added headers are unavailable while
the Worker is bypassed. This repository does not change the account setting.

## Existing GitHub Pages rules

The two JSON files are rollback inputs for the old GitHub Pages origin:

- [discovery-headers.json](discovery-headers.json) adds discovery `Link` headers.
- [api-catalog-content-type.json](api-catalog-content-type.json) sets the RFC 9727
  media type on successful `/.well-known/api-catalog` responses.

Once the Pages Worker serves the custom domain, disable only these two redundant
hostname-scoped rules using the IDs recorded during their deployment. Verify the
smoke test again. Keep their IDs and payloads so a rollback to GitHub Pages can
restore the headers. Do not replace a zone ruleset or change unrelated rules.

## Crawler challenges and optional capabilities

If a scanner reports a challenge or HTTP 403, Cris should inspect Cloudflare
Security Events for its timestamp, hostname, path and Ray ID. Identify the rule
responsible and make a targeted correction, then rescan. A `robots.txt` allow
entry does not bypass a challenge, and waiting for DNS cannot fix a WAF rule.

This public documentation site has no sign-in, protected API, registration or
checkout. OAuth metadata, Auth.md and payment protocols do not apply. The Node
API uses OpenRPC; do not publish fictional REST operations for scanner points.
The Pages deployment has real read-only MCP tools at `/mcp` and `/api/mcp`.
Its server card is at `/mcp/server-card`, linked from `/.well-known/ai-catalog.json`.
Browsers that implement WebMCP expose documentation search and current-page
retrieval using the same public files. DNS publication remains an owner task;
see the [DNS-AID handoff](DNS-AID.md) for the proposed record and DNSSEC checks.
