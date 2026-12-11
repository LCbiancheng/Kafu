#!/bin/bash
# 安全安装：先校验大小与 md5，通过才替换。用法: install_file.sh <target> <expected_md5|-> [min_size]
T="$1"; WANT="$2"; MIN="${3:-1000}"; NEW="$T.new"
[ -f "$NEW" ] || { echo "REFUSED missing $NEW"; exit 1; }
SZ=$(wc -c < "$NEW"); GOT=$(md5sum "$NEW" | cut -d" " -f1)
if [ "$SZ" -lt "$MIN" ]; then echo "REFUSED short size=$SZ"; exit 1; fi
if [ "$WANT" != "-" ] && [ "$GOT" != "$WANT" ]; then echo "REFUSED md5=$GOT want=$WANT"; exit 1; fi
mv -f "$NEW" "$T" && echo "installed $(basename $T) size=$SZ md5=$GOT"
