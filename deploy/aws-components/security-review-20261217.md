# AWS staging security review • 17 December 2026

Publication remains blocked. No VEX decision, IAM activation, deployment or expenditure change is authorised by this record. The candidate identities in the checkpoint refer only to local OCI exports. Verify any preserved copy by digest before use. A fresh image identity needs fresh evidence.

## Authentication

[GO-2026-4518](https://pkg.go.dev/vuln/GO-2026-4518) affects the v2.3.3 protocol module. The upstream version string remains in the build. See the [draft](../auth/under-investigation.vex.json) for source hashes and the [two-host comparison](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49950632021). The replacement rejects invalid lengths before slicing. Independent binary reproduction and comparison with the unpatched control distinguish a compiled check from a patch present only in the source tree. The valid, truncated and invalid length cases exercise the decoder. The service tests verify authentication separately. No claim is made that production database traffic exercised a malformed row.

## PostgREST 14.18

[Build identity and graph](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49949976353) and [compiled evidence review](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49954477701) cover executable SHA-256 48ad171a84e1b63cd5e85534128e5bd26604be355808ff932f4d106c8f01fcf4.

- [HSEC-2026-0006](https://osv.dev/vulnerability/HSEC-2026-0006) concerns Cabal 3.14.2.0 at build time. The independently reconstructed Configure.hs hash is fba07a89a797f89bf09ad533fa5824a0acef1f5d25b3b765e8ed2959c3481490. Compare the [upstream correction](https://github.com/haskell/cabal/blob/Cabal-v3.18.1.0/Cabal/src/Distribution/Simple/Configure.hs). The build dependency is present in the graph. No matching configure or duplicate header check symbols surfaced in the server executable. Review the build inputs and correction as well as runtime reachability. Retain the graph finding.
- [HSEC-2023-0007](https://osv.dev/vulnerability/HSEC-2023-0007) concerns numerical parsing in base 4.18.3.0. The reviewed [GHC reader](https://github.com/ghc/ghc/blob/ghc-9.6.7-release/libraries/base/GHC/Read.hs) and disassembly show range checks for Float and Double. All four observed direct external jumps to numberToRational come from numberToRangedRational3. This is evidence for those calls only. Symbol searches cannot rule out every inlined call. Keep the finding open for review of alternate input paths or a compatible toolchain upgrade.
- The [PostgreSQL 19 security table](https://www.postgresql.org/support/security/19/) showed no listed advisory rows during review. Reconcile the PGDG libpq5 package with the final linked library inventory separately from the Ubuntu scanner. The database test target remains PostgreSQL 17.

## Release controls

Retain the full scan results, package inventories, graph responses, negative tests and binary evidence. A completed read-only evidence workflow cannot green-light a failed security job. Require an independent security decision tied to exact digests and a separate owner release approval. Recheck on any dependency, platform, binary or image change. Do not upload private layers to a public location or use these local IDs as ECR receipts.
