# Cloudflare Pages cutover

## Current status

The custom-domain cutover is complete. The production smoke test passed on
20 October 2026. GitHub Pages is disabled, and the legacy deployment and preview
workflows have been removed. GitHub Pages rollback is no longer required;
`gh-pages` can be deleted without archiving it. Cloudflare deployments do not
depend on that branch.

## Verify production

```bash
node scripts/check-cloudflare-deployment.mjs https://docs.celestia.org
```

## Troubleshooting

- **After a later bad Cloudflare release:** use a known-good production deployment
  in Pages for rollback; retain the failed deployment ID for diagnosis.
- **Wrong project/branch:** check `CLOUDFLARE_PAGES_PROJECT` and the project's
  production branch. The workflow refuses to deploy when it is not `main`.
- **No fork preview:** expected; fork PRs do not receive deployment secrets.
- **Local authentication expired:** run `bunx wrangler login` interactively or
  configure a scoped `CLOUDFLARE_API_TOKEN`. Do not print or commit credentials.
- **Crawler challenges:** inspect Cloudflare Security Events for the scanner
  timestamp and Ray ID. Adjust only the responsible rule and rescan; a successful
  Pages deployment does not resolve WAF challenges.
- **DNS or certificate failure:** check domain association, CNAME, CAA restrictions
  and any conflicting Cloudflare rules before retrying.
