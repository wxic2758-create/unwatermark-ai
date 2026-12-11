# Static assets across deployments

Clarity replays historical DOM state using the resource URLs recorded in each
session. A release replacing `/_next/static/chunks/*.css` must not remove the
original URL while those recordings (or older open pages) can still need it.
In December 2026 the old CSS was demonstrably 404 while the current CSS was 200.

## Build and publish

Use the existing `npm run build` (including its `postbuild` lifecycle) to create
the complete `dist/` before promoting it to Cloudflare Workers. ShipSite's
validated static artifact must include the generated asset history index and
the retained static files. Do not deploy a bare `next build` or re-upload only
the files from the newest Next build. Run `npm run test:asset-history` for the
retention tests.

1. Scan the newly emitted Next chunk/media and build-ID assets and content-hashed
   ShipSite CSS/JS.
2. Read the previous deployed index from the canonical **production** origin
   `https://dewatermarknow.com/__shipsite/asset-history.json`. Preview builds
   can read production's public assets, but only a production deployment can
   advance the production index.
3. Merge prior still-live and recently superseded assets with the verified seed
   archive in `retained-assets/`. Preserve their exact public URL path and bytes;
   preserve an asset for 45 days after its last live use. Prune expired output,
   never replace newly built files, and fail on an immutable path collision,
   unavailable required asset or incorrect hash. The first rollout (index 404)
   verifies the old production HTML references against the known seed/current
   files instead of accepting unknown assets.
4. Write the union index with separate current-path and retained entries to
   `dist/__shipsite/asset-history.json`. The Worker serves it with
   `Cache-Control: no-store, max-age=0`. Immutable assets retain their
   existing one-year cache header and correct original MIME type.
5. After publishing, verify the index is public and the following historical
   URLs return HTTP 200 and `text/css` (not an HTML fallback):
   - `/_next/static/chunks/1qvwhph-q6mol.css`
   - `/_next/static/chunks/26we4i-8sgehb.css`
   - `/_next/static/chunks/0oqmytq2s13-p.css`

The script deliberately fails on archive retrieval / integrity errors rather
than let a deployment silently discard still-needed assets. The test command
uses isolated offline and simulated production fixtures; the normal deployment
build always checks live production. The rolling index is part of the normal
build output; do not commit generated dist. If a build fails during retention,
retry a fresh `npm run build` rather than promoting its incomplete output.

## Release ordering and rollback

Build/promote production releases serially, against the current deployed
manifest. If production changes between build and promotion, rebuild/recheck
the artifact against the latest live archive first. This avoids two released
artifacts derived from the same old snapshot dropping each other's assets.
For rollback, rebuild the old source **with the retention script and current
production history** before promotion; a raw Cloudflare rollback to an old
Worker version can replace the entire asset manifest and undo retention.

This zero-new-infrastructure solution uses the published production artifact
as the durable rolling history across new checkout/runner builds. If
independent concurrent deployments or raw platform rollbacks must also
preserve every asset, use a separate version-independent immutable archive
(such as R2) and have releases read from it; a direct rollback cannot add
newer files to old Worker manifests. The seed covers the known missing
December histories even if the prior index does not yet exist.

External Google Fonts are still public external assets, not copied into the
site's archive. No old HTML, RSC payloads, API/user data, or privacy settings
are retained or changed. Some already-cached Clarity playbacks may not refresh
their CSS immediately. Confirm with a fresh recording after production rollout.

References: [Microsoft Clarity recording troubleshooting](https://learn.microsoft.com/en-us/clarity/session-recordings/troubleshooting-recordings),
[Cloudflare version skew and static assets](https://developers.cloudflare.com/workers/versions-and-deployments/version-skew/).
