# Verified release asset seed

This is the **bootstrap** archive for the historical assets lost in the
December 10, 2026 deployments. It is deliberately outside `public/` and
contains only previously published browser assets. Do not edit their bytes,
rename their immutable paths, or add HTML, API data, or server files.

- Dec 10 edition `d4422f9`: reproducible static export including
  `1qvwhph-q6mol.css`, `26we4i-8sgehb.css`, and `31gxtdcaga4a0.js`.
- Dec 10 edition `ad06f3d`: reproducible export including
  `0oqmytq2s13-p.css` and `2w74jul6gsklt.js`.
- Dec 11 live edition: all 10 hashed chunk/media files of a clean local build
  were compared against the live origin and their SHA-256 values matched.
- Two earlier releases (Dec 8): exact public files fetched from their Cloudflare
  version URLs (Worker versions `3e0b9168-cc95-4bd7-969f-2250e765b06c`
  and `a3b3a5f5-6c01-4f9b-96b9-09c6f953a55a`).

The index records the exact byte count, SHA-256, original dist-relative path,
and last known release date. Shared files are deduplicated; random *local*
build-ID manifests are excluded. The full version set was 21 unique files at
bootstrap. Retained output is pruned by the rolling retention window; the
tracked seed is simply a recovery source.

See [deployment workflow and limitations](../docs/static-asset-history.md).
