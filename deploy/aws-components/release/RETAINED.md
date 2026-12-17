# Retained image review

Use an isolated offline review machine with encrypted scratch storage, sufficient disk space and a trusted checkout of the reviewed verifier. Keep the plaintext archive, key material, manifests, layers and private evidence off public CI artifacts, logs and repositories. Never execute an extracted program. No signing key, AWS profile, Docker daemon or registry login is needed here.

## Inputs

1. Have the independent reviewer check the immutable GitHub repository identity 1414320559, exact commit and workflow source, branch feature/aws-staging-native, runner class, run ID and attempt, upstream evidence and logs, all gate outcomes and recorded SHA-256 of the plaintext tar. A failed run is evidence for investigation only. A digest copied from the untrusted archive itself cannot authenticate it.
2. Obtain the matching encrypted artifact by immutable artifact ID from the verified run. Check its delivery hash independently. Decrypt privately with the intended recipient outside CI. Keep only the protected tar with roots mk-evidence, mk-evidence-oci and mk-private-review. Set ARCHIVE to its absolute path, SOURCE_SHA to the lowercase 40-character commit, RUN_ID to the numeric Actions ID and ARCHIVE_HASH to sha256 followed by a colon and the independently verified lowercase plaintext digest.
3. Do not infer build provenance from a reviewer signature. The generated statements are unsigned. Review the actual trusted build and its external provenance before any publication decision. The archive hash pins the evidence and all binaries together.

## Offline checks

Run from the trusted repository root. The first command performs integrity verification and outputs metadata only. It cannot be combined with signature verification. An incomplete or unsafe archive fails closed.

```sh
umask 077
VERIFY=deploy/aws-components/release/retained.py
python3 -B "$VERIFY" "$ARCHIVE" "$SOURCE_SHA" "$RUN_ID" "$ARCHIVE_HASH" --inventory-only
```

For a strict review, rerun without --inventory-only. A nonzero exit blocks the process. Treat stdout only from a successful invocation as the canonical review document, including its final newline. The strict path also checks the original and current OSV snapshots and the release_manifest candidate contract. No VEX exception is applied.

```sh
python3 -B "$VERIFY" "$ARCHIVE" "$SOURCE_SHA" "$RUN_ID" "$ARCHIVE_HASH"
```

A reviewer may separately use an existing trusted Ed25519 signing process to attest the exact canonical review bytes after independent verification. No signing, key generation, automatic disposition or approval occurs here. If no independent key and pin already exist, the evidence remains unsigned. For the following verification only, use the organisation's vetted Python cryptography installation. PUBLIC_KEY is the existing raw 32-byte public key path. PUBLIC_KEY_HASH is its sha256-prefixed digest from an independent protected trust store. SIGNATURE is the raw detached 64-byte Ed25519 signature path. Never take a key pin from the archive. Check reviewer identity, revocation and authorisation freshness separately.

```sh
python3 -B "$VERIFY" "$ARCHIVE" "$SOURCE_SHA" "$RUN_ID" "$ARCHIVE_HASH" \
  --verify "$PUBLIC_KEY" "$PUBLIC_KEY_HASH" "$SIGNATURE"
```

Even a successful verification leaves publicationAllowed false. The destinations list is a review proposal, never an execution script.

## Transfer controls for separate approval

Require verified signed builder provenance, fresh security clearance, review of the exact ten digests, explicit owner Approval A and the original restricted publishing controls. Keep IAM closed until all prerequisites are complete. In an authorised execution environment independently reverify the bytes, trust and run. Never upload the whole evidence tree. Preserve each single-image manifest verbatim including its config and layer digests. Do not rebuild, convert formats, re-compress or wrap in an image index. Transfer only referenced OCI blobs. The immutable tag must be the exact reviewed source SHA in the named staging repository. Stop on a digest mismatch, existing conflicting tag, expired authority, unsupported operation or uncertain response. Reconcile ECR before any retry. Verify actual ECR scan completion, tag configuration and digest using the signed evidence and publish_scans checks. Restore temporary authority immediately, including on failure. No infrastructure action is authorised here.

## Local recovery of the protected tar

Use an isolated Python environment with cryptography installed. Check the encrypted file hash against the authenticated build log before decrypting. SEALED_SHA is the 64-character ciphertext SHA-256. Never send the private RSA key or the decrypted archive to GitHub or chat.

```sh
python3 -B deploy/aws-components/release/seal.py unseal "$SEALED" "$ARCHIVE" "$HOME/.matrixkeep-release-20261217/unwrap.pem" "$SEALED_SHA"
```

The authenticated envelope uses RSA-3072 OAEP SHA-256 and a fresh AES-256-GCM data key. Only an authenticated plaintext is linked to the destination. Encryption alone does not authenticate the builder.
