#!/usr/bin/env bash
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${GITHUB_REPOSITORY:-} == metrixkeepai/homehive-ai-hub && ${GITHUB_REF:-} == refs/heads/feature/aws-staging-native ]]
out=$(cd "$1" && pwd)
work="$RUNNER_TEMP/mk-auth-0725a1d90cd9"
mkdir -m700 "$work"
trap 'rm -rf "$work"' EXIT
cd "$work"
sha=0725a1d90cd9fbbb2a26f3baf18afd400a436f66
curl -fsSL "https://codeload.github.com/supabase/auth/tar.gz/$sha" > src.tar.gz
echo '6a43d6ab4a5b2ee42f27aa0c86f23719b0f4c2d1a0a9e95327eb8dc0d617b442  src.tar.gz' | sha256sum -c -
tar xf src.tar.gz
cd "auth-$sha"
export GOTOOLCHAIN=go1.27.5 CGO_ENABLED=0 GOOS=linux GOARCH=amd64
go version
go get github.com/go-jose/go-jose/v4@v4.1.6 golang.org/x/net@v0.64.0
go mod verify
sha256sum -c <<'LOCK'
7b54b9200e3ca5e869b79ebeb4dbaa129f9fd6a1be90f28226fea35c8a70c6ce  go.mod
0acf71cab5e9da80a91b03f4fe4311c675e4c623233ad625f91748fbc7fb7488  go.sum
LOCK
# Apply a local bounds check without changing the scanner-visible module identity.
go mod vendor
export PGROW="$PWD/vendor/github.com/jackc/pgproto3/v2/data_row.go"
python3 - <<'PY'
import json,os,pathlib
p=pathlib.Path(os.environ['PGROW'])
s=p.read_text()
old='if len(src[rp:]) < msgSize {'
if s.count(old)!=1: raise ValueError('Unexpected dependency source')
dest=p
pathlib.Path('original-row.src').write_text(s)
dest.write_text(s.replace(old,'if msgSize < 0 || len(src[rp:]) < msgSize {'))

PY
echo "6cf3e036a8ac399d981060253720d5fbb0cd026d1fb1808540cd6dfc9771aa4c  original-row.src" | sha256sum -c -
echo "c9deb828e74f5bc7396df0861ee493026aa994dbc58796fd927342ffa6b4a853  $PGROW" | sha256sum -c -
sha256sum original-row.src "$PGROW" > "$out/auth-source-hashes.txt"
mkdir mkrowcheck
cat >mkrowcheck/row_test.go <<'TEST'
package mkrowcheck
import ("testing"; pg "github.com/jackc/pgproto3/v2")
func TestRoundTrip(t *testing.T){
    src:=pg.DataRow{Values:[][]byte{nil,{},[]byte("staging")}}
    var dst pg.DataRow
    buf,e:=src.Encode(nil); if e!=nil {t.Fatal(e)}
    if err:=dst.Decode(buf[5:]);err!=nil || len(dst.Values)!=3 || dst.Values[0]!=nil || string(dst.Values[2])!="staging" {t.Fatal("row decode")}
}
TEST
export GOCACHE="$work/first-cache"
export GOAMD64=v1 GOEXPERIMENT='' GOFLAGS='' GOMAXPROCS=2 SOURCE_DATE_EPOCH=1704067200
go env GOARCH GOAMD64 GOTOOLCHAIN GOEXPERIMENT
cp "$PGROW" "$out/backport.go"
cp original-row.src "$out/original.go"
cat > mkrowcheck/validation_test.go <<'GO'
package mkrowcheck
import ("testing"; "encoding/binary"; pg "github.com/jackc/pgproto3/v2")
func TestRejectInvalidLengths(t *testing.T) {
  var row pg.DataRow
  for _,n:= range []int32{-2147483648,-1024,-2,1,2147483647} {
    data:=make([]byte,6)
    binary.BigEndian.PutUint16(data,1)
    binary.BigEndian.PutUint32(data[2:],uint32(n))
    if row.Decode(data)==nil {t.Fatal("invalid length accepted")}
  }
  for i:=0;i<6;i++ {if row.Decode([]byte{0,1,0,0,0,0}[:i])==nil {t.Fatal("truncated row accepted")}}
}
GO
go test -v -mod=vendor ./mkrowcheck | tee "$out/tests.txt"
go build -gcflags=all=-c=1 -trimpath -mod=vendor -buildvcs=false -ldflags '-buildid= -w -X github.com/supabase/auth/internal/utilities.Version=v2.199.0-mk.1' -o "$work/auth" .
sha256sum "$work/auth" | cut -d' ' -f1 > "$out/expected"
go tool nm "$work/auth" | grep -F 'pgproto3/v2.(*DataRow).Decode' | tee "$out/symbol.txt"
go tool objdump -s 'pgproto3/v2.*DataRow.*Decode$' "$work/auth" > "$out/decoder.asm"
test -s "$out/decoder.asm"
cp original-row.src "$PGROW"
go build -gcflags=all=-c=1 -trimpath -mod=vendor -buildvcs=false -ldflags '-buildid= -w -X github.com/supabase/auth/internal/utilities.Version=v2.199.0-mk.1' -o "$work/control" .
go tool objdump -s 'pgproto3/v2.*DataRow.*Decode$' "$work/control" > "$out/control.asm"
test -s "$out/control.asm"
if cmp -s "$out/decoder.asm" "$out/control.asm"; then exit 1; fi
cp "$out/backport.go" "$PGROW"
cmp "$PGROW" "$out/backport.go"
mkdir "$work/independent"
mv "$work/auth" "$work/independent/auth"
export GOCACHE="$work/clean-cache"
go build -gcflags=all=-c=1 -trimpath -mod=vendor -buildvcs=false -ldflags '-buildid= -w -X github.com/supabase/auth/internal/utilities.Version=v2.199.0-mk.1' -o "$work/auth" .
sha256sum "$work/auth" "$work/independent/auth"
cmp "$work/auth" "$work/independent/auth"
# Identify remaining host-specific content without disclosing strings.
python3 - "$work/auth" "$work" <<'PY'
import pathlib,sys,hashlib
data=pathlib.Path(sys.argv[1]).read_bytes()
print("Build path occurrences",data.count(sys.argv[2].encode()))
PY
for section in .text .rodata .gopclntab .data .go.buildinfo .noptrdata; do
  objcopy --dump-section "$section=$work/section" "$work/auth" "$work/unused"
  printf '%s ' "$section"
  sha256sum "$work/section" | cut -d' ' -f1
  rm "$work/section"
done
# Confirm both the patched code and the unpatched control against the two-host review.
echo "4f084f8b7f1d7975c38da13dc37895c1de08f114e8745664c8dd5f8ae8e88b4e  $out/decoder.asm" | sha256sum -c -
echo "02dad745ff24060a1a49605b3fc375d5227765fcd0742c01a16d9e9388420fdb  $out/control.asm" | sha256sum -c -
touch "$out/reproduced"

go version -m "$work/auth" > "$out/auth-modules.txt"
cd "$work"
mkdir image
mv auth image/
printf 'FROM mk-local/auth:check\nCOPY --chmod=0755 auth /usr/local/bin/auth\n' | docker build --network=none -t mk-local/auth:rebuilt -f - image
docker tag mk-local/auth:rebuilt mk-local/auth:check
