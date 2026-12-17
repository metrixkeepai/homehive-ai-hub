# Technical review of run 49954539095

This independent AI-assisted review proposes decisions for the two historical OCI manifests named in proposal-49954539095.json. The ZIP contains identity records and scans. It lacks deployable image layers. These decisions require security and owner review, confer no publication authority and expire on any byte change. Do not feed proposals to scanners as suppression files.

## Auth • CVE-2026-32286 • fixed locally

The [Go advisory](https://pkg.go.dev/vuln/GO-2026-4518) concerns negative column lengths. The module and decoder remain linked and receive database input. The only change to the source accepts the NULL sentinel separately and rejects every other negative value before slicing, consistent with the check in [pgx](https://github.com/jackc/pgx/blob/master/pgproto3/data_row.go). The positive length check remains. In decoder.asm the signed test and branch at 0xbba960 and 0xbba963 lead to the error allocation at 0xbba9ef. The source comparison, control assembly, invalid-length and truncation tests, valid round trip, independent binary hashes and extraction from the candidate support a fixed disposition for this Linux AMD64 build. This addresses the stated panic. The upstream v2 line has no known fixed release. Keep the patch, regression and binary comparison until migration to a maintained release.

## REST • HSEC-2026-0006 • absent at runtime, build corrected

The [Cabal advisory](https://osv.dev/vulnerability/HSEC-2026-0006) applies during configuration. A top-level depends query misses nested setup edges. Recursing through library dependencies from exe:postgrest yields 231 units without Cabal. Adding setup yields 234, including the local Cabal 3.14.2.0 used by swagger2 setup. The plan also identifies cabal-lib 3.18.2.0. [Reconstruction](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49954477701) matches the pinned Configure.hs hash with the destructive removeFile call replaced by a warning. The shipped scratch server has no corresponding configure symbols. Keep the source hash check in every build or upgrade the custom setup to a compatible fixed release.

## REST • HSEC-2023-0007 • inaccessible in reviewed paths

The [advisory](https://osv.dev/vulnerability/HSEC-2023-0007) distinguishes Numeric.readFloat from bounded Read instances. Both GHC base 4.18.3.0 and the underlying rational converter exist. The [GHC source](https://github.com/ghc/ghc/blob/ghc-9.6.7-release/libraries/base/Numeric.hs) shows the unbounded implementation calls numberToRational. The linked Float and Double instances instead transfer to numberToRangedRational. An independent disassembly of the archived executable found four incoming branches to 0x3063178, all in numberToRangedRational3. The sole absolute entry pointer before symbol metadata belongs to its own closure. No absolute pointers to that closure or its seven tagged forms were found there. No Numeric.readFloat symbol surfaced. The isolated decimal RPC cases verified ordinary numbers, invalid inputs, rejection of extreme exponents and subsequent liveness. These are complementary checks. They cannot formally exclude every compiler transformation, indirect call or untested API route. Re-open on new parser paths, builds or contradictory evidence. If reviewers require exhaustive proof, retain the block pending a patched toolchain.

## Reproduction

Use Python 3 and GNU binutils on Linux. Supply the original GitHub ZIPs for artifacts 17070799985, 17069163059 and 17069938743 respectively. The verifier reads the binary without executing it.

```sh
python3 -B verify_49954539095.py candidate.zip graph.zip binary.zip
```

A passing check verifies the specified evidence only. Before publication verify retained OCI layers, re-extract both binaries, repeat review against the actual manifests, preserve the raw scan findings and obtain an explicit decision.
