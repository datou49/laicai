# Build the "Laicai" Android WebView shell APK without Gradle / Android Studio.
# Requires: JDK 17+ (javac) and Android SDK (cmdline-tools + platforms;android-34 + build-tools;34.0.0).
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File scripts/build_android.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$androidDir = Join-Path $root 'android'
$sdk = if ($env:ANDROID_HOME) { $env:ANDROID_HOME } else { Join-Path $env:LOCALAPPDATA 'Android\sdk' }
$bt = Join-Path $sdk 'build-tools\34.0.0'
$platformJar = Join-Path $sdk 'platforms\android-34\android.jar'
$build = Join-Path $androidDir 'build'
$dist = Join-Path $androidDir 'dist'

foreach ($p in @($bt, $platformJar)) {
  if (-not (Test-Path $p)) { throw "Missing Android SDK component: $p" }
}

# Locate JDK 17+
$jdk = $null
$candidates = @('D:\Program Files\Java\jdk-17', $env:JAVA_HOME)
foreach ($c in $candidates) {
  if ($c -and (Test-Path (Join-Path $c 'bin\javac.exe'))) {
    $ver = & (Join-Path $c 'bin\javac.exe') -version 2>&1
    if ("$ver" -match '17|21') { $jdk = $c; break }
  }
}
if (-not $jdk) { throw 'JDK 17+ (javac) not found' }
$env:JAVA_HOME = $jdk

if (Test-Path $build) { Remove-Item $build -Recurse -Force }
New-Item -ItemType Directory -Force $build, $dist | Out-Null

# Launcher icon: reuse PWA icon
$mip = Join-Path $androidDir 'res\mipmap-xxxhdpi'
New-Item -ItemType Directory -Force $mip | Out-Null
Copy-Item (Join-Path $root 'icons\icon-192.png') (Join-Path $mip 'ic_launcher.png') -Force

Push-Location $androidDir
try {
  Write-Host '[1/7] aapt2 compile'
  & "$bt\aapt2.exe" compile --dir res -o "$build\res.zip"
  if ($LASTEXITCODE -ne 0) { throw 'aapt2 compile failed' }

  Write-Host '[2/7] aapt2 link'
  & "$bt\aapt2.exe" link -o "$build\base.apk" -I $platformJar --manifest AndroidManifest.xml -R "$build\res.zip" --java "$build\gen" --auto-add-overlay --min-sdk-version 24 --target-sdk-version 33
  if ($LASTEXITCODE -ne 0) { throw 'aapt2 link failed' }

  Write-Host '[3/7] javac'
  $sources = @()
  $sources += (Get-ChildItem (Join-Path $androidDir 'java') -Recurse -Filter *.java | ForEach-Object { $_.FullName })
  $sources += (Get-ChildItem "$build\gen" -Recurse -Filter *.java | ForEach-Object { $_.FullName })
  New-Item -ItemType Directory -Force "$build\classes" | Out-Null
  & "$jdk\bin\javac.exe" -encoding UTF-8 --release 8 -classpath $platformJar -d "$build\classes" @sources
  if ($LASTEXITCODE -ne 0) { throw 'javac failed' }

  Write-Host '[4/7] d8'
  $classFiles = Get-ChildItem "$build\classes" -Recurse -Filter *.class | ForEach-Object { $_.FullName }
  New-Item -ItemType Directory -Force "$build\dex" | Out-Null
  & "$bt\d8.bat" --release --lib $platformJar --output "$build\dex" @classFiles
  if ($LASTEXITCODE -ne 0) { throw 'd8 failed' }

  Write-Host '[5/7] add classes.dex and zipalign'
  python (Join-Path $PSScriptRoot 'zip_add_dex.py') "$build\base.apk" "$build\dex\classes.dex" "$build\unaligned.apk"
  if ($LASTEXITCODE -ne 0) { throw 'add classes.dex failed' }
  & "$bt\zipalign.exe" -f 4 "$build\unaligned.apk" "$build\aligned.apk"
  if ($LASTEXITCODE -ne 0) { throw 'zipalign failed' }

  Write-Host '[6/7] apksigner sign'
  # 固定使用同一个签名证书，保证后续版本可以覆盖安装（adb install -r）
  $ks = Join-Path $androidDir 'laicai.keystore'
  if (-not (Test-Path $ks)) {
    & "$jdk\bin\keytool.exe" -genkeypair -keystore $ks -alias androiddebugkey -storepass android -keypass android -dname 'CN=Laicai, OU=Personal, O=Laicai, L=Beijing, S=Beijing, C=CN' -keyalg RSA -keysize 2048 -validity 10000
  }
  $outApk = Join-Path $dist 'laicai-1.0.0.apk'
  & "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:android --key-pass pass:android --ks-key-alias androiddebugkey --out $outApk "$build\aligned.apk"
  if ($LASTEXITCODE -ne 0) { throw 'apksigner failed' }

  Write-Host '[7/7] verify'
  & "$bt\apksigner.bat" verify --print-certs $outApk | Select-Object -First 3
  Get-Item $outApk | Select-Object FullName, Length
} finally {
  Pop-Location
}
