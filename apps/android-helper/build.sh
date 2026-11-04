#!/usr/bin/env bash
# Builds the TVBox helper APK with the plain Android build tools (no Gradle): it is one Java file.
#   ANDROID_BT=<build-tools 34 dir> ANDROID_JAR=<platforms/android-34/android.jar> ./build.sh
# The result goes to apps/tv-client/resources/tvbox-helper.apk (shipped inside the TV installer).
# Signed with helper.keystore: it is only ever installed into TVBox's own emulator.
set -euo pipefail
cd "$(dirname "$0")"
BT="${ANDROID_BT:?build-tools dir}"
JAR="${ANDROID_JAR:?android.jar}"
OUT=build
rm -rf "$OUT" && mkdir -p "$OUT/classes" "$OUT/dex"
"$BT/aapt2" link -o "$OUT/base.apk" -I "$JAR" --manifest AndroidManifest.xml --min-sdk-version 26 --target-sdk-version 34
javac --release 11 -nowarn -cp "$JAR" -d "$OUT/classes" $(find src -name '*.java')
"$BT/d8" --release --min-api 26 --lib "$JAR" --output "$OUT/dex" $(find "$OUT/classes" -name '*.class')
cp "$OUT/base.apk" "$OUT/unsigned.apk"
(cd "$OUT/dex" && zip -q -j ../unsigned.apk classes.dex)
"$BT/zipalign" -f -p 4 "$OUT/unsigned.apk" "$OUT/aligned.apk"
mkdir -p ../tv-client/resources
"$BT/apksigner" sign --v4-signing-enabled false --ks helper.keystore --ks-pass pass:tvbox-helper --key-pass pass:tvbox-helper --out ../tv-client/resources/tvbox-helper.apk "$OUT/aligned.apk"
"$BT/apksigner" verify ../tv-client/resources/tvbox-helper.apk
rm -rf "$OUT"
echo "built ../tv-client/resources/tvbox-helper.apk"
