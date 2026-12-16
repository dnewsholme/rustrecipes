#!/usr/bin/env bash
set -euo pipefail

KEYSTORE_PASS="${KEYSTORE_PASS:-rustrecipes-twa-keystore}"

if [ ! -f /work/android.keystore ]; then
  echo "Generating signing keystore..."
  keytool -genkeypair -v \
    -keystore /work/android.keystore \
    -alias android \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -storepass "${KEYSTORE_PASS}" \
    -keypass "${KEYSTORE_PASS}" \
    -dname "${KEYSTORE_DNAME:-CN=RustRecipes, OU=Homelab, O=RustRecipes, L=London, ST=London, C=GB}"
fi

echo "Generating Android project from twa-manifest.json..."
yes "" | bubblewrap update --manifest=/work/twa-manifest.json --appVersionName="1.0.0" || true

echo "Building release APK with Gradle..."
chmod +x /work/gradlew
/work/gradlew --no-daemon assembleRelease

UNSIGNED_APK="/work/app/build/outputs/apk/release/app-release-unsigned.apk"
ALIGNED_APK="/work/app-release-aligned.apk"
SIGNED_APK="/work/app-release-signed.apk"

BUILD_TOOLS_DIR=$(ls -d /opt/android-sdk/build-tools/* | sort -V | tail -n 1)
"${BUILD_TOOLS_DIR}/zipalign" -f -p 4 "${UNSIGNED_APK}" "${ALIGNED_APK}"
"${BUILD_TOOLS_DIR}/apksigner" sign \
  --ks /work/android.keystore \
  --ks-key-alias android \
  --ks-pass "pass:${KEYSTORE_PASS}" \
  --key-pass "pass:${KEYSTORE_PASS}" \
  --out "${SIGNED_APK}" \
  "${ALIGNED_APK}"
rm -f "${ALIGNED_APK}"

echo "Built signed APK: ${SIGNED_APK}"
ls -lh "${SIGNED_APK}"

echo "=== Signing Certificate SHA-256 Fingerprint ==="
keytool -list -v -keystore /work/android.keystore -alias android -storepass "${KEYSTORE_PASS}" | grep -E "SHA256:"
