# Auth release review for CVE-2026-32286

**Disposition — under investigation.** No exception, waiver or publication is authorised by this record.

## Verified scope

The [Go vulnerability record](https://pkg.go.dev/vuln/GO-2026-4518) identifies DataRow.Decode in pgproto3/v2 and lists no fixed v2 release. The tagged [v2.3.3 decoder](https://github.com/jackc/pgproto3/blob/v2.3.3/data_row.go) checks for NULL but otherwise accepts a signed field length if the remaining buffer is large enough. Negative lengths other than the NULL sentinel therefore need rejection before slicing.

The [pgx v5.9.2 reference](https://github.com/jackc/pgx/blob/v5.9.2/pgproto3/data_row.go) and the local patch both handle -1 as NULL, reject every other negative length and reject lengths greater than the remaining buffer. They evaluate those two independent checks in opposite order. Neither check mutates the offset. The patched binary retains the original module identity.

| Evidence | SHA-256 |
|---|---|
| v2.3.3 data_row.go | 6cf3e036a8ac399d981060253720d5fbb0cd026d1fb1808540cd6dfc9771aa4c |
| Patched v2.3.3 data_row.go | c9deb828e74f5bc7396df0861ee493026aa994dbc58796fd927342ffa6b4a853 |
| v5.9.2 reference | bbf4ee642054ff2c6c60e0a48a4f2cddd9e461137468b410fa6e5dff262eb151 |
| Historical Linux AMD64 executable | ef1b0ec69cf297d28aa6123f082da18f17b4051e28c34381f3f0ac492bedd42a |
| Historical Docker local image ID | 6cf6d9da88e41acd97cd88fb166d074dc88983714ec060515935d70aead77c12 |
| Evidence ZIP as recorded by GitHub | 1a3d79437c06338696153dee6f4ee357cee27fb23ae327408fc463eea3e8c5a6 |

[Run 49946576206](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49946576206/job/153947714409) recorded matching cold-cache builds and extracted executable, the linked decoder symbol, the malformed and valid row checks, two-user JWT and profile isolation and SMTP recovery. The final scan reported one High and zero Critical. [Archived proof](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49946576206/artifacts/17068221398) contains the generated decoder and control disassembly. Different disassembly alone cannot establish that a guard is correct. The two builds shared a runner. The image ID above is not a registry manifest digest.

## Fixed-path rebuild, 17 December 2026

[Jobs 153961354612 and 153961353819](https://github.com/metrixkeepai/homehive-ai-hub/actions/runs/49950632021) both failed the historical executable pin. Both recorded a single embedded build path. With an exclusive fixed workspace under runner temp, both runners reproduced SHA-256 `097296f00038c5c48e3e8b38f59cec3680c28fdf5f6dab359d8d96992938791e` in two cold builds apiece and after extracting the upgraded image. All six reported ELF section hashes matched. The compiled decoder hash matched run 49950165624. At line 55, signed JL after TESTQ and signed JG after CMPQ branch to the same address before the line 59 slice. Tests cover malformed lengths, truncation, NULL and valid rows. Replica one also passed the two-user, password recovery, signed JWT and refresh tests.

The executable and disassembly pins now track this reviewed revision. Local Docker IDs may vary and cannot substitute for the release digest. Trivy still reports CVE-2026-32286 High. No VEX exception granted.

## Remaining review requirements

1. Verify final assembled release bytes, scan, SBOM and signed provenance against the new pins.
2. Record the exact final candidate immutable manifest digest and independently verify the effective executable after all OS upgrades. Do not transfer this assessment to a changed binary. Verify authenticated private PostgreSQL transport and security groups in staging, including rejection of an untrusted server certificate.
3. Submit only this CVE for an explicit, time-limited owner determination tied to the candidate digest and patch hash. If evidence is incomplete or no decision is recorded, keep publishing blocked. Replace the backport when upstream provides a supported compatible fix. A separate publishing approval remains required.
