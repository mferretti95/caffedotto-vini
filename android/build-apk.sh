#!/usr/bin/env bash
# Costruisce l'APK Android sul PC con gli strumenti dell'Android SDK (senza Gradle).
# Uso: bash android/build-apk.sh <versionCode> <versionName>
# La chiave di firma NON è nel repository: va tenuta in ~/Downloads/caffedotto-vini-firma-android/
set -e
VC=${1:-1}; VN=${2:-1.0}
R="$(cd "$(dirname "$0")" && pwd)/app/src/main"
B="${TMPDIR:-/tmp}/vini-apk"; D="$HOME/Downloads/caffedotto-vini-firma-android"
BT="$LOCALAPPDATA/Android/Sdk/build-tools/30.0.3"; JAR="$LOCALAPPDATA/Android/Sdk/platforms/android-33/android.jar"
rm -rf "$B"; mkdir -p "$B/flat" "$B/gen" "$B/classes" "$B/dex"
sed 's#<manifest xmlns:android="http://schemas.android.com/apk/res/android">#<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="it.caffedotto.vini">#' "$R/AndroidManifest.xml" > "$B/AndroidManifest.xml"
"$BT/aapt2.exe" compile --dir "$R/res" -o "$B/flat"
"$BT/aapt2.exe" link -I "$JAR" --manifest "$B/AndroidManifest.xml" --java "$B/gen" -o "$B/base.apk" --min-sdk-version 24 --target-sdk-version 33 --version-code "$VC" --version-name "$VN" "$B"/flat/*.flat
javac -nowarn -source 1.8 -target 1.8 -bootclasspath "$JAR" -d "$B/classes" "$R"/java/it/caffedotto/vini/*.java $(find "$B/gen" -name '*.java')
java -cp "$BT/lib/d8.jar" com.android.tools.r8.D8 --release --min-api 24 --lib "$JAR" --output "$B/dex" $(find "$B/classes" -name '*.class')
python - "$B" <<'PY'
import sys, zipfile, shutil
b=sys.argv[1]; shutil.copy(b+'/base.apk', b+'/unaligned.apk')
with zipfile.ZipFile(b+'/unaligned.apk','a') as z: z.write(b+'/dex/classes.dex','classes.dex')
PY
"$BT/zipalign.exe" -p -f 4 "$B/unaligned.apk" "$B/aligned.apk"
PW=$(python -c "import re,sys;print(re.search(r'Password \(archivio e chiave\): (\S+)', open(sys.argv[1]).read()).group(1))" "$D/LEGGIMI-password.txt")
java -jar "$BT/lib/apksigner.jar" sign --ks "$D/firma.jks" --ks-key-alias vini --ks-pass "pass:$PW" --key-pass "pass:$PW" --out "$B/caffedotto-vini.apk" "$B/aligned.apk"
echo "APK pronto: $B/caffedotto-vini.apk"
