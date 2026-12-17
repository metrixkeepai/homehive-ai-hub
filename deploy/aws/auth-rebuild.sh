#!/usr/bin/env bash
set -euo pipefail
[[ ${RUNNER_ENVIRONMENT:-} == github-hosted && ${GITHUB_REPOSITORY:-} == metrixkeepai/homehive-ai-hub && ${GITHUB_REF:-} == refs/heads/feature/aws-staging-native ]]
out=$1
work=$(mktemp -d "$RUNNER_TEMP/mk-auth.XXXXXXXX")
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
go test -mod=vendor ./mkrowcheck
go build -trimpath -mod=vendor -buildvcs=false -ldflags '-X github.com/supabase/auth/internal/utilities.Version=v2.199.0-mk.1' -o "$work/auth" .
go version -m "$work/auth" > "$out/auth-modules.txt"
cd "$work"
mkdir image
mv auth image/
printf 'FROM mk-local/auth:check\nCOPY --chmod=0755 auth /usr/local/bin/auth\n' | docker build --network=none -t mk-local/auth:rebuilt -f - image
docker tag mk-local/auth:rebuilt mk-local/auth:check
