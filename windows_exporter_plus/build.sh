#!/bin/sh
# Build and package one standalone Windows x64 program per toolchain.
set -eu
cd "$(dirname "$0")"
mkdir -p dist
stage=$(mktemp -d "$PWD/dist/package.XXXXXX")
trap 'rm -rf "$stage"' EXIT
export GOOS=windows GOARCH=amd64 GOAMD64=v1 CGO_ENABLED=0
export GOTOOLCHAIN=go1.27.5
go mod download
go mod verify
cp config.example.json ../LICENSE ../docs/windows_exporter_plus/deployment.md "$stage/"
mkdir "$stage/licenses"
version=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' ../package.json | head -n 1)
[ -n "$version" ] || version="1.14.1-plus"
go list -deps -f '{{with .Module}}{{if not .Main}}{{.Path}} {{.Version}}{{end}}{{end}}' ./cmd/windows_exporter_plus | sort -u > "$stage/modules.txt"
for module in github.com/eclipse/paho.mqtt.golang github.com/gorilla/websocket golang.org/x/crypto golang.org/x/net golang.org/x/sync golang.org/x/sys; do
  dir=$(go list -m -f '{{.Dir}}' "$module")
  cp "$dir/LICENSE" "$stage/licenses/$(basename "$module").txt"
done
paho=$(go list -m -f '{{.Dir}}' github.com/eclipse/paho.mqtt.golang)
cp "$paho/NOTICE.md" "$paho/edl-v10" "$paho/epl-v20" "$stage/licenses/"
for variant in standard legacy; do
  case "$variant" in
    standard) export GOTOOLCHAIN=go1.27.5; suffix='' ;;
    legacy) export GOTOOLCHAIN=go1.20.14; suffix='-legacy' ;;
  esac
  go version | grep -F " $GOTOOLCHAIN " > "$stage/toolchain.txt"
  cat "$(go env GOROOT)/LICENSE" > "$stage/licenses/go.txt"
  go vet ./...
  go build -trimpath -buildvcs=false -ldflags="-s -w -X main.version=$version" -o "dist/windows_exporter_plus$suffix.exe" ./cmd/windows_exporter_plus
  cp "dist/windows_exporter_plus$suffix.exe" "$stage/windows_exporter_plus.exe"
  archive="windows_exporter_plus-$variant-x64.zip"
  (cd "$stage" && zip -qr "../$archive.tmp.zip" .)
  mv "dist/$archive.tmp.zip" "dist/$archive"
done
(cd dist && shasum -a 256 windows_exporter_plus*.exe windows_exporter_plus-*-x64.zip > SHA256SUMS)
