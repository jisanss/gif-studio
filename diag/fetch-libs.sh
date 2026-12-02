#!/bin/bash
# extract needed debian packages into /workspace/.browser-libs without root
cd /workspace/work/gif-studio/diag/debtmp || exit 1
LIBROOT=/workspace/.browser-libs
mkdir -p "$LIBROOT"
if [ ! -f Packages.txt ]; then
  curl -s --max-time 180 -o Packages.gz https://deb.debian.org/debian/dists/trixie/main/binary-amd64/Packages.gz || exit 1
  gzip -dc Packages.gz > Packages.txt || exit 1
fi

getfile() {
  grep -A 40 "^Package: $1\$" Packages.txt | grep -m1 "^Filename: " | sed 's/^Filename: //'
}

for pkg in "$@"; do
  f=$(getfile "$pkg")
  if [ -z "$f" ]; then echo "MISSING pkg $pkg"; continue; fi
  base=$(basename "$f")
  if [ ! -f "$base" ]; then
    curl -s --max-time 120 -o "$base" "https://deb.debian.org/debian/$f" || { echo "FAIL $base"; continue; }
  fi
  dpkg-deb -x "$base" "$LIBROOT" 2>/dev/null && echo "ok $pkg" || echo "extract fail $base"
done
