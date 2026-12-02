# 시던스 메이커 - Higgsfield 도우미 설치 (Windows)
# 보통은 메이커에서 받은 「시던스-도우미-설치.cmd」를 더블클릭하면 이 스크립트가 실행된다.
# 이 파일은 UTF-8(BOM)으로 저장한다 — Windows PowerShell 5.1이 한글을 바르게 읽도록.
#
# 하는 일 (지금 사용자에게만 설치, Node.js 설치 때만 관리자 허용 창이 뜰 수 있음)
#   1. Node.js        없으면 winget으로 설치
#   2. Higgsfield CLI 없으면 npm으로 설치
#   3. 도우미         %LOCALAPPDATA%\SeedanceHelper 에 hf-helper.mjs 받기
#   4. 로그인         안 돼 있으면 브라우저로 Higgsfield 로그인
#   5. 계정 고정      처음 로그인한 계정을 고정 계정으로 저장 (hf-helper.config.json)
#   6. 자동 실행      지금 숨겨서 켜고, 윈도우를 켤 때마다 자동으로 켬 + seedance-helper:// 로 메이커에서 켜기
#   7. 짝맞춤         짝맞춤 코드를 담아 메이커를 열어 자동으로 연결

$ErrorActionPreference = 'Stop'
$Base = if ($env:SEEDANCE_BASE) { $env:SEEDANCE_BASE.TrimEnd('/') } else { 'https://hamkkebom.github.io/seedance-master-builder' }
# 받은 도우미가 우리가 올린 그대로인지 확인하는 지문 (tools/stamp-helper.mjs 가 채운다)
$HelperSha = '86DADBA5346DE244795883F80253E4B3D401F6A00E2E94E9BF5D025C33BFAD3F'
$CliVersion = '1.1.20'   # 확인한 Higgsfield CLI 버전으로 고정
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch { }
$Dir = Join-Path $env:LOCALAPPDATA 'SeedanceHelper'
$Port = 8766
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
$Host.UI.RawUI.WindowTitle = '시던스 메이커 - Higgsfield 도우미 설치'

function Step($n, $text) { Write-Host ''; Write-Host "  [$n/8] $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "        ✔ $text" -ForegroundColor Green }
function Info($text) { Write-Host "        $text" -ForegroundColor Gray }
function Fail($text) {
  Write-Host ''
  Write-Host "  ✖ $text" -ForegroundColor Yellow
  Write-Host '    이 창을 캡처해서 담당자에게 보내 주세요.' -ForegroundColor Yellow
  Write-Host ''
  Read-Host '  Enter 키를 누르면 창이 닫힙니다'
  exit 1
}
# 이 폴더의 도우미로 켜진 node만 끈다 (다른 node 프로그램은 건드리지 않는다)
function Stop-Helper {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction SilentlyContinue |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($Dir) -and $_.CommandLine -match 'hf-helper[^\/]*\.mjs' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
function Refresh-Path {
  $env:Path = [Environment]::GetEnvironmentVariable('Path', 'Machine') + ';' + [Environment]::GetEnvironmentVariable('Path', 'User')
}

Write-Host ''
Write-Host '  시던스 메이커 - Higgsfield 도우미 설치' -ForegroundColor White
Write-Host '  몇 분 걸려요. 이 창을 닫지 말고 기다려 주세요.' -ForegroundColor White

try {
  if ($Base -notmatch '^https://|^http://(localhost|127\.0\.0\.1)(:\d+)?$') { Fail '설치 주소가 올바르지 않아요.' }
  # 1. Node.js
  Step 1 'Node.js 확인'
  $node = Get-Command node -ErrorAction SilentlyContinue
  if (-not $node) {
    Info 'Node.js를 설치합니다. 「이 앱이 디바이스를 변경하도록 허용하시겠어요?」 창이 뜨면 [예]를 눌러 주세요.'
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) { Fail 'Node.js를 자동으로 설치할 수 없어요. https://nodejs.org 에서 설치한 뒤 설치 파일을 다시 실행해 주세요.' }
    winget install --id OpenJS.NodeJS.LTS -e --silent --accept-package-agreements --accept-source-agreements | Out-Host
    Refresh-Path
    $node = Get-Command node -ErrorAction SilentlyContinue
    if (-not $node) { Fail 'Node.js 설치가 끝나지 않았어요. 컴퓨터를 다시 켠 뒤 설치 파일을 다시 실행해 주세요.' }
  }
  $nodeExe = $node.Source
  Ok "Node.js $(& $nodeExe --version)"

  # 2. Higgsfield CLI
  Step 2 'Higgsfield 프로그램 확인'
  function Find-Cli {
    $npmRoot = $null
    $oldEap = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $npmRoot = (& npm root -g 2>$null) } catch { } finally { $ErrorActionPreference = $oldEap }
    if ($npmRoot) { $exe = Join-Path $npmRoot '@higgsfield\cli\vendor\hf.exe'; if (Test-Path $exe) { return $exe } }
    $exe = Join-Path $env:APPDATA 'npm\node_modules\@higgsfield\cli\vendor\hf.exe'
    if (Test-Path $exe) { return $exe }
    return $null
  }
  $cli = Find-Cli
  if (-not $cli) {
    Info 'Higgsfield 프로그램을 설치합니다...'
    # npm이 경고 글(stderr)을 내면 이 스크립트가 그 자리에서 멈췄다 — 새 npm의
    # 「install scripts not yet covered by allowScripts」 경고에서 설치가 끊김 (2026-12-03 사용자 제보).
    # 경고는 흘려보내고 결과(프로그램이 생겼는지)로만 판단한다.
    # 새 npm은 패키지의 설치 스크립트를 기본으로 막으므로 이 패키지 하나만 허용한다 (그 스크립트가 hf.exe를 받는다).
    function Invoke-Npm([string[]]$NpmArgs) {
      $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      try { return ((& npm @NpmArgs 2>&1 | ForEach-Object { "$_" }) -join "`n") } catch { return "$_" }
      finally { $ErrorActionPreference = $old }
    }
    $npmOut = Invoke-Npm @('install', '-g', "@higgsfield/cli@$CliVersion", '--no-fund', '--no-audit', '--allow-scripts=@higgsfield/cli')
    Refresh-Path
    $cli = Find-Cli
    if (-not $cli) {
      # 설치 스크립트가 막혀 프로그램 본체(hf.exe)를 못 받았으면 그 스크립트를 직접 돌린다
      $pkg = $null
      $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
      try { $root = (& npm root -g 2>$null); if ($root) { $pkg = Join-Path $root '@higgsfield\cli' } } catch { } finally { $ErrorActionPreference = $old }
      if (-not $pkg -or -not (Test-Path $pkg)) { $pkg = Join-Path $env:APPDATA 'npm\node_modules\@higgsfield\cli' }
      if (Test-Path (Join-Path $pkg 'install.js')) {
        $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        try { Push-Location $pkg; $npmOut += "`n" + ((& node install.js 2>&1 | ForEach-Object { "$_" }) -join "`n") } catch { $npmOut += "`n$_" }
        finally { Pop-Location; $ErrorActionPreference = $old }
        $cli = Find-Cli
      }
    }
    if (-not $cli) {
      $why = ("$npmOut" -split "`n" | Where-Object { $_.Trim() -and $_ -notmatch '^npm warn' } | Select-Object -Last 1)
      Fail "Higgsfield 프로그램 설치에 실패했어요.$(if ($why) { " ($why)" })"
    }
  }
  Ok '준비됨'

  # 3. 도우미
  Step 3 '도우미 받기'
  New-Item -ItemType Directory -Force -Path $Dir | Out-Null
  $helper = Join-Path $Dir 'hf-helper.mjs'
  Invoke-WebRequest -UseBasicParsing -Uri "$Base/tools/hf-helper.mjs" -OutFile "$helper.new"
  if ((Get-FileHash "$helper.new" -Algorithm SHA256).Hash -ne $HelperSha) { Remove-Item "$helper.new" -Force; Fail '받은 도우미 파일이 올바르지 않아요 (지문 불일치). 잠시 뒤 다시 실행해 주세요.' }
  # 예전 도우미가 켜져 있으면 먼저 끈다 (새 파일로 바꾸는 동안 붙잡고 있지 않게)
  Stop-Helper
  # 다른 프로그램(백신 검사·켜져 있던 도우미 등)이 예전 파일을 붙잡고 있으면 바꾸기가
  # 「Cannot create a file when that file already exists」로 실패했다 (2026-12-03 사용자 제보).
  # 잠깐씩 다시 해 보고, 그래도 안 되면 새 이름으로 두고 그 파일로 켠다.
  $new = "$helper.new"
  $replaced = $false
  for ($i = 0; $i -lt 8 -and -not $replaced; $i++) {
    try { Move-Item -Force $new $helper -ErrorAction Stop; $replaced = $true }
    catch { Start-Sleep -Milliseconds 700 }
  }
  if (-not $replaced) {
    $helper = Join-Path $Dir ("hf-helper-" + $HelperSha.Substring(0, 8).ToLower() + ".mjs")
    try { Move-Item -Force $new $helper -ErrorAction Stop }
    catch { Fail "도우미 파일을 저장하지 못했어요. 컴퓨터를 다시 켠 뒤 설치 파일을 한 번 더 실행해 주세요. ($($_.Exception.Message))" }
    Info '예전 도우미 파일을 다른 프로그램이 쓰고 있어, 새 파일을 따로 두었어요.'
  }
  # 예전에 따로 두었던 파일은 치운다 (지금 쓰는 것만 남김, 못 지우면 그냥 둔다)
  Get-ChildItem -Path $Dir -Filter 'hf-helper*.mjs*' -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -ne $helper } | ForEach-Object { try { Remove-Item $_.FullName -Force -ErrorAction Stop } catch { } }
  Ok '받음'

  # 4. 로그인
  Step 4 'Higgsfield 로그인'
  # CLI가 오류 글(stderr)을 내면 이 스크립트가 그 자리에서 멈추던 문제(「No workspace selected」) → 멈추지 않고 결과만 받는다
  function Invoke-Cli([string[]]$CliArgs) {
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try {
      $text = (& $cli @CliArgs 2>&1 | ForEach-Object { "$_" }) -join "`n"
      return @{ code = $LASTEXITCODE; out = $text }
    } catch { return @{ code = 1; out = "$_" } }
    finally { $ErrorActionPreference = $old }
  }
  function Get-Account {
    $r = Invoke-Cli @('account', 'status', '--json')
    $script:lastCliError = $r.out
    if ($r.code -ne 0) { return $null }
    try { return ($r.out | ConvertFrom-Json) } catch { return $null }
  }
  # 로그인은 됐는데 작업공간을 고르지 않은 계정은 아무것도 못 한다 → 골라 준다 (하나면 그것, 여럿이면 크레딧이 가장 많은 것)
  $script:workspaceId = ''
  function Select-Workspace {
    $r = Invoke-Cli @('workspace', 'list', '--json')
    if ($r.code -ne 0) { return $false }
    try { $j = $r.out | ConvertFrom-Json } catch { return $false }
    $rows = @(if ($j -is [array]) { $j } elseif ($j.items) { $j.items } else { $j })
    $rows = @($rows | Where-Object { $_ -and $_.id })
    if (-not $rows.Count) { return $false }
    $picked = @($rows | Where-Object { $_.is_selected })[0]
    if (-not $picked) {
      $picked = @($rows | Sort-Object { [double]$_.credits } -Descending)[0]
      $set = Invoke-Cli @('workspace', 'set', [string]$picked.id)
      if ($set.code -ne 0) { return $false }
      Info '작업공간을 골랐어요.'
    }
    $script:workspaceId = [string]$picked.id
    return $true
  }
  $acct = Get-Account
  if (-not $acct -or -not $acct.email) { if (Select-Workspace) { $acct = Get-Account } }
  if (-not $acct -or -not $acct.email) {
    Info '브라우저에 Higgsfield 로그인 화면이 열려요. 안내받은 Higgsfield 계정으로 로그인한 뒤 이 창으로 돌아와 주세요.'
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { & $cli auth login 2>&1 | ForEach-Object { "$_" } | Out-Host } catch { } finally { $ErrorActionPreference = $old }
    $acct = Get-Account
    if (-not $acct -or -not $acct.email) { if (Select-Workspace) { $acct = Get-Account } }
    if (-not $acct -or -not $acct.email) {
      $why = ("$script:lastCliError" -split "`n" | Where-Object { $_.Trim() } | Select-Object -Last 1)
      Fail "Higgsfield 로그인이 끝나지 않았어요. 설치 파일을 다시 실행해 주세요.$(if ($why) { " ($why)" })"
    }
  }
  if (-not $script:workspaceId) { [void](Select-Workspace) }
  Ok '로그인됨'

  # 5. 계정 고정 (처음 로그인한 계정 — 바꾸려면 hf-helper.config.json 을 지우고 다시 설치)
  Step 5 '계정 고정'
  $config = Join-Path $Dir 'hf-helper.config.json'
  $cfg = @{}
  if (Test-Path $config) { try { (Get-Content $config -Raw -Encoding UTF8 | ConvertFrom-Json).psobject.Properties | ForEach-Object { $cfg[$_.Name] = $_.Value } } catch { } }
  if (-not $cfg.account) { $cfg.account = [string]$acct.email }
  $cfg.cli = $cli
  if (-not $cfg.workspace -and $script:workspaceId) { $cfg.workspace = $script:workspaceId }
  [IO.File]::WriteAllText($config, ($cfg | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
  Ok '저장됨'

  # 6. 숨겨서 켜기 · 윈도우 켤 때 자동 실행 · 메이커의 「도우미 켜기」 연결
  Step 6 '자동 실행 설정'
  $vbs = Join-Path $Dir 'start-helper.vbs'
  $vbsText = "Set sh = CreateObject(""WScript.Shell"")`r`nsh.CurrentDirectory = ""$Dir""`r`nsh.Run """"""$nodeExe"""" """"$helper"""""", 0, False`r`n"
  [IO.File]::WriteAllText($vbs, $vbsText, [Text.Encoding]::Unicode)
  $startup = [Environment]::GetFolderPath('Startup')
  $lnk = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $startup 'Seedance Helper.lnk'))
  $lnk.TargetPath = "$env:WINDIR\System32\wscript.exe"
  $lnk.Arguments = "`"$vbs`""
  $lnk.WorkingDirectory = $Dir
  $lnk.Save()
  # 시작 폴더만으로는 컴퓨터를 다시 켠 뒤 안 뜬 적이 있어 두 겹을 더 둔다 (이미 켜져 있으면 새로 뜬 쪽이 바로 꺼진다)
  #  · 로그인할 때 실행(Run 키)  · 10분마다 살아 있는지 확인해 꺼져 있으면 다시 켜는 예약 작업
  $runCmd = "`"$env:WINDIR\System32\wscript.exe`" `"$vbs`""
  try { Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'SeedanceHelper' -Value $runCmd } catch { }
  try { & "$env:WINDIR\System32\schtasks.exe" /Create /F /SC MINUTE /MO 10 /TN 'Seedance Helper' /TR $runCmd 2>$null | Out-Null } catch { }
  $key = 'HKCU:\Software\Classes\seedance-helper'
  New-Item -Force -Path "$key\shell\open\command" | Out-Null
  Set-ItemProperty -Path $key -Name '(default)' -Value 'URL:Seedance Helper'
  Set-ItemProperty -Path $key -Name 'URL Protocol' -Value ''
  Set-ItemProperty -Path "$key\shell\open\command" -Name '(default)' -Value "`"$env:WINDIR\System32\wscript.exe`" `"$vbs`""
  # 새 파일로 다시 켠다
  Stop-Helper
  Start-Process "$env:WINDIR\System32\wscript.exe" -ArgumentList "`"$vbs`""
  $up = $false
  for ($i = 0; $i -lt 20 -and -not $up; $i++) {
    Start-Sleep -Milliseconds 500
    try { $h = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/health" -Headers @{ Origin = ([Uri]$Base).GetLeftPart([UriPartial]::Authority) } -TimeoutSec 2; $up = $h.ok } catch { }
  }
  if (-not $up) { Fail "도우미가 켜지지 않았어요 (포트 $Port)." }
  Ok '윈도우를 켤 때마다 자동으로 켜져요'

  # 7. 브라우저가 메이커 → 이 컴퓨터의 도우미(127.0.0.1) 접속을 묻지 않고 허용하게 한다.
  #    요즘 Chrome·Edge는 웹 페이지가 내 컴퓨터 안의 프로그램에 접속할 때 「로컬 네트워크 접근」 허용을 묻는다.
  #    브라우저 정책에 메이커 주소 하나만 적어 두면 그 창이 뜨지 않는다 (다른 사이트에는 영향 없음).
  #    「이 컴퓨터 안(루프백)」만 여는 정책 하나만 쓴다. 예전 판이 넣던 「내부망 전체」를 여는 두 정책
  #    (LocalNetworkAccessAllowedForUrls · LocalNetworkAllowedForUrls)에서는 메이커 주소를 지운다 (2026-12-02 보안 점검).
  #    관리자 권한이 필요해 「예/아니요」 창이 한 번 뜬다. [아니요]를 눌러도 설치는 계속되고, 메이커에서 「허용」을 한 번 누르면 된다.
  Step 7 '브라우저 허용'
  $site = ([Uri]$Base).GetLeftPart([UriPartial]::Authority)
  $browsers = 'Google\Chrome', 'Microsoft\Edge'
  $allowKeys = foreach ($b in $browsers) { "SOFTWARE\Policies\$b\LoopbackNetworkAllowedForUrls" }
  $wideKeys = foreach ($b in $browsers) { foreach ($policy in 'LocalNetworkAccessAllowedForUrls', 'LocalNetworkAllowedForUrls') { "SOFTWARE\Policies\$b\$policy" } }
  # 예전 판 설치 파일이 넣던 메이커 주소들도 내부망 정책에서 지운다
  $oldSites = @($site, 'https://hamkkebom.github.io') | Select-Object -Unique
  function Test-SiteAllowed {
    foreach ($sub in $allowKeys) {
      $key = Get-Item -Path "HKLM:\$sub" -ErrorAction SilentlyContinue
      if (-not $key -or -not ($key.Property | Where-Object { $key.GetValue($_) -eq $site })) { return $false }
    }
    foreach ($sub in $wideKeys) {
      $key = Get-Item -Path "HKLM:\$sub" -ErrorAction SilentlyContinue
      if ($key -and ($key.Property | Where-Object { $oldSites -contains $key.GetValue($_) })) { return $false }
    }
    return $true
  }
  if (Test-SiteAllowed) { Ok '이미 허용돼 있어요' }
  else {
    Info '「이 앱이 디바이스를 변경하도록 허용하시겠어요?」 창이 뜨면 [예]를 눌러 주세요. (브라우저가 메이커와 도우미의 연결을 묻지 않게 해 둡니다)'
    # 관리자 권한으로 돌릴 내용을 파일로 두지 않고 명령에 바로 담는다 (창이 떠 있는 동안 파일이 바뀌어 다른 내용이 관리자 권한으로 도는 일이 없게).
    # 다른 프로그램이 넣은 목록은 건드리지 않고, 메이커 주소 줄만 더하거나 지운다
    $q = { param($v) "'" + ($v -replace "'", "''") + "'" }
    $script = @"
`$site = $(& $q $site)
`$old = @($((($oldSites | ForEach-Object { & $q $_ }) -join ', ')))
foreach (`$sub in @($((($allowKeys | ForEach-Object { & $q $_ }) -join ', ')))) {
  `$path = "HKLM:\`$sub"
  if (-not (Test-Path `$path)) { New-Item -Path `$path -Force | Out-Null }
  `$key = Get-Item `$path
  if (`$key.Property | Where-Object { `$key.GetValue(`$_) -eq `$site }) { continue }
  `$i = 1; while (`$key.Property -contains "`$i") { `$i++ }
  New-ItemProperty -Path `$path -Name "`$i" -Value `$site -PropertyType String | Out-Null
}
foreach (`$sub in @($((($wideKeys | ForEach-Object { & $q $_ }) -join ', ')))) {
  `$path = "HKLM:\`$sub"
  `$key = Get-Item -Path `$path -ErrorAction SilentlyContinue
  if (-not `$key) { continue }
  foreach (`$name in @(`$key.Property)) { if (`$old -contains `$key.GetValue(`$name)) { Remove-ItemProperty -Path `$path -Name `$name } }
  if (-not (Get-Item `$path).Property) { Remove-Item -Path `$path -Force }
}
"@
    $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
    try {
      Start-Process -FilePath 'powershell.exe' -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList @('-NoProfile', '-EncodedCommand', $encoded)
    } catch { }
    if (Test-SiteAllowed) { Ok '허용해 뒀어요. 브라우저를 한 번 껐다 켜면 그 뒤로는 묻지 않아요' }
    else { Info '허용을 미리 해 두지 못했어요. 메이커에서 「도우미 연결 허용하기」를 한 번 누르면 됩니다.' }
  }

  # 8. 짝맞춤 코드를 담아 메이커 열기 (코드는 주소의 # 뒤에만 — 서버로 가지 않음)
  Step 8 '메이커와 연결'
  $state = Get-Content (Join-Path $env:USERPROFILE '.seedance-hf-helper.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  Start-Process "$Base/seedance-master-builder.html#hfpair=$($state.token)"
  Ok '메이커를 열었어요'
} catch {
  Fail "설치 중 오류: $($_.Exception.Message)"
}

Write-Host ''
Write-Host '  🎉 설치 끝! 이제 메이커 주소만 열면 바로 영상을 만들 수 있어요.' -ForegroundColor Green
Write-Host ''
Start-Sleep -Seconds 4
