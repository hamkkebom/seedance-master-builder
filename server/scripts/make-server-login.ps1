# 시던스 메이커 - 서버용 로그인 만들기 (Windows)
# 같은 폴더의 make-server-login.cmd 를 더블클릭하면 이 스크립트가 실행된다.
# 이 파일은 UTF-8(BOM)으로 저장한다 — Windows PowerShell 5.1이 한글을 바르게 읽도록.
#
# 언제 쓰나
#   영상 서버(Railway)를 처음 켤 때, 그리고 서버의 Higgsfield 로그인이 풀렸을 때 (server/README.md 의 S-4).
#   서버에 Higgsfield 계정이 여럿이면 계정마다 번호가 있다 (1번 = 처음부터 쓰던 계정, 2~4번 = 더한 계정).
#   시작할 때 번호를 묻는다. make-server-login.cmd 2 처럼 번호를 붙여 실행하면 묻지 않는다.
#   번호에 따라 붙여 넣을 서버 변수가 다르다: 1번 HIGGSFIELD_CREDENTIALS_JSON, 2번 HIGGSFIELD_CREDENTIALS_JSON_2 …
#
# 하는 일
#   1. 이 PC의 Higgsfield 프로그램을 찾고, 정말 Higgsfield 프로그램인지(--version 에 「higgsfield 」로 시작하는 줄),
#      버전이 서버와 같은지 본다 (버전이 다르면 로그인 파일 모양이 다를 수 있다)
#   2. 임시 폴더를 새로 만들고, 이 창 안에서만 로그인 파일 자리를 그 폴더로 돌린다
#      → 이 PC가 평소 쓰는 로그인은 읽지도 바꾸지도 않는다. 서버는 서버만의 로그인을 갖는다
#        (한 로그인을 두 곳에서 쓰면 한쪽이 갱신할 때 다른 쪽이 풀린다)
#   3. 브라우저로 로그인한다 (사람이 직접 한다. 이 스크립트는 아무것도 입력하지 않는다)
#   4. 생긴 로그인 파일이 서버가 받는 모양인지 보고, 클립보드에만 담는다
#   5. Railway 변수에 붙여 넣기를 기다렸다가 클립보드를 비우고 임시 폴더를 지운다
#
# 고칠 때 지킬 것
#   · 로그인 값은 클립보드 말고 어디에도 내보내지 않는다 (화면 · 파일 · 로그 · 오류 글 · 다른 프로그램의 인자)
#   · 로그인 값을 cmdlet(Set-Clipboard · ConvertFrom-Json 같은 것)의 인자나 파이프로 넘기지 않고 .NET 을 직접 부른다.
#     PowerShell 기록 정책(모듈 로깅)이 켜진 PC에서는 cmdlet 이 받은 값이 윈도우 이벤트 로그에 남고,
#     Set-Clipboard 는 -Verbose · -WhatIf 일 때 담는 글을 화면에 그대로 보여 준다
#   · Higgsfield 프로그램은 「버전 확인」과 「로그인」 두 가지로만 부른다. 로그아웃은 어디서도 부르지 않는다
#   · 환경 변수는 $env: 로만 바꾼다 (이 프로세스에만 적용된다). 사용자 · 시스템 환경 변수는 건드리지 않는다
#   · Windows PowerShell 5.1 문법만 쓴다 (삼항 연산자, 널 병합 연산자, 명령 잇기 연산자 없음)

$ErrorActionPreference = 'Stop'
$CliVersion = '1.1.20'   # server/Dockerfile 의 HF_CLI_VERSION 과 같아야 한다 (server-check.yml 이 두 값이 같은지 본다)
# 붙여 넣을 서버 변수와 그 계정의 이메일 변수. 2~4번 계정이면 아래에서 끝에 _2 · _3 · _4 를 붙인다
$VariableName = 'HIGGSFIELD_CREDENTIALS_JSON'
$AccountVariable = 'SEEDANCE_HF_ACCOUNT'
$Slot = 1
# 임시 폴더 이름의 앞부분. 서버가 사진을 잠깐 두는 폴더(seedance-server-…)와 겹치지 않게 한다
$FolderPrefix = 'seedance-hf-seed-'
$script:StopReason = $null
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }
try { $Host.UI.RawUI.WindowTitle = '시던스 메이커 - 서버용 로그인 만들기' } catch { }

function Step($n, $text) { Write-Host ''; Write-Host "  [$n/5] $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "        ✔ $text" -ForegroundColor Green }
function Info($text) { Write-Host "        $text" -ForegroundColor Gray }
function Warn($text) { Write-Host "        ! $text" -ForegroundColor Yellow }
# 이유를 말하고 멈춘다. 문장은 이 파일에 적힌 것만 쓴다 (다른 데서 온 글을 붙이지 않는다)
function Quit($text) { $script:StopReason = $text; throw 'stop' }

# npm으로 깐 자리 → PATH 순서로 찾는다. 찾기만 하고 실행하지 않는다
function Find-Cli {
  $candidates = @()
  if (Get-Command npm -ErrorAction SilentlyContinue) {
    $lines = @()
    $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    try { $lines = @(& npm root -g 2>$null) } catch { } finally { $ErrorActionPreference = $old }
    if ($lines.Count -gt 0) {
      $npmRoot = "$($lines[0])".Trim()
      if ($npmRoot) { $candidates += (Join-Path $npmRoot '@higgsfield\cli\vendor\hf.exe') }
    }
  }
  if ($env:APPDATA) { $candidates += (Join-Path $env:APPDATA 'npm\node_modules\@higgsfield\cli\vendor\hf.exe') }
  # PATH 에서는 higgsfield.exe 라는 이름만 찾는다. 「hf」는 다른 프로그램도 쓰는 이름이다
  # (예: Hugging Face 프로그램도 hf.exe 다 — 그것으로 로그인하면 엉뚱한 곳에 로그인한다)
  $found = @(Get-Command 'higgsfield.exe' -CommandType Application -ErrorAction SilentlyContinue)
  if ($found.Count -gt 0) { $candidates += $found[0].Source }
  foreach ($exe in $candidates) {
    if ($exe -and (Test-Path -LiteralPath $exe -PathType Leaf)) { return $exe }
  }
  return $null
}

# 판 번호를 물을 때 켜 두는 변수 — 업데이트 확인과 사용 통계 보내기를 끈다 (서버 · 이미지 빌드와 같은 세 가지)
$QuietCliVariables = 'HIGGSFIELD_NO_UPDATE_CHECK', 'HIGGSFIELD_DISABLE_TELEMETRY', 'DO_NOT_TRACK'

# 프로그램이 말하는 버전 글을 받는다 (오류 글이 나와도 멈추지 않고 글로만 받는다).
# 위의 세 변수는 이 창 안에서 부르는 동안만 1 로 두고, 끝나면 원래 값(없었으면 없음)으로 되돌린다
function Get-CliVersionText([string]$cli) {
  $saved = @{}
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try {
    foreach ($name in $QuietCliVariables) {
      $path = "Env:\$name"
      if (Test-Path -LiteralPath $path) { $saved[$name] = (Get-Item -LiteralPath $path).Value }
      Set-Item -LiteralPath $path -Value '1'
    }
    return ((& $cli --version 2>&1 | ForEach-Object { "$_" }) -join "`n")
  } catch { return '' }
  finally {
    $ErrorActionPreference = $old
    foreach ($name in $QuietCliVariables) {
      $path = "Env:\$name"
      if ($saved.ContainsKey($name)) { Set-Item -LiteralPath $path -Value $saved[$name] }
      else { Remove-Item -LiteralPath $path -ErrorAction SilentlyContinue }
    }
  }
}

# Higgsfield 프로그램인지: 어느 줄이든 「higgsfield 」로 시작하면 그렇다고 본다 (앞에 업데이트 안내 같은 줄이 올 수 있다).
# 이름만 같은 다른 프로그램(Hugging Face 의 hf 는 판 번호 숫자만 찍는다)을 판이 다른 Higgsfield 로 잘못 알리지 않으려고 따로 본다
function Test-CliIdentity([string]$text) {
  if (-not $text) { return $false }
  return [regex]::IsMatch($text, '(?m)^higgsfield ')
}

# 판 번호: 「higgsfield 1.1.20」 바로 다음이 빈칸이거나 줄 끝인 줄이 있을 때만 같다고 본다 (1.1.200 · 1.1.20-rc 는 다른 판)
function Test-CliVersion([string]$text, [string]$want) {
  if (-not $text -or -not $want) { return $false }
  return [regex]::IsMatch($text, '(?m)^higgsfield ' + [regex]::Escape($want) + '(?: |\r?$)')
}

# 로그인 파일을 읽어 서버가 받는 모양인지 본다 (서버와 같은 기준: refresh_token · access_token 글자, expires_at · auth_version 숫자).
# 돌려주는 것: ok 와, 맞으면 payload(파일 내용을 base64 한 줄로 바꾼 것), 아니면 why(정해진 낱말).
# 파일 내용은 payload 안에만 있다 — why 에도, 오류 글에도 넣지 않는다 (JSON 오류 글에는 내용 조각이 섞일 수 있어 버린다)
function Read-LoginFile([string]$path) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return @{ ok = $false; why = 'missing' } }
  $bytes = $null
  try { $bytes = [IO.File]::ReadAllBytes($path) } catch { return @{ ok = $false; why = 'unreadable' } }
  if (-not $bytes -or $bytes.Length -lt 2) { return @{ ok = $false; why = 'empty' } }
  # 맨 앞 BOM 은 뗀다 (서버가 JSON 으로 읽을 때 걸린다)
  if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
    $body = New-Object byte[] ($bytes.Length - 3)
    [Array]::Copy($bytes, 3, $body, 0, $body.Length)
    $bytes = $body
  }
  $json = $null
  $text = $null
  try {
    $text = (New-Object Text.UTF8Encoding $false, $true).GetString($bytes)
    $json = (New-Object System.Web.Script.Serialization.JavaScriptSerializer).DeserializeObject($text)
  } catch { return @{ ok = $false; why = 'not_json' } }
  finally { $text = $null }
  if (-not ($json -is [System.Collections.IDictionary])) { return @{ ok = $false; why = 'shape' } }
  $field = @{}
  foreach ($name in 'refresh_token', 'access_token', 'expires_at', 'auth_version') {
    if ($json.ContainsKey($name)) { $field[$name] = $json[$name] } else { $field[$name] = $null }
  }
  $json = $null
  $isNumber = { param($v) ($v -is [int]) -or ($v -is [long]) -or ($v -is [double]) -or ($v -is [decimal]) }
  $why = ''
  if (-not ($field['refresh_token'] -is [string]) -or $field['refresh_token'].Length -eq 0) { $why = 'no_refresh_token' }
  elseif (-not ($field['access_token'] -is [string])) { $why = 'shape' }
  elseif (-not (& $isNumber $field['expires_at']) -or -not (& $isNumber $field['auth_version'])) { $why = 'shape' }
  $field = $null
  if ($why) { return @{ ok = $false; why = $why } }
  # 한 줄짜리 base64 로 담는다: 줄바꿈 · 따옴표가 없어 Railway 값 칸에 붙여도 깨지지 않는다 (서버는 JSON 과 base64 둘 다 받는다)
  return @{ ok = $true; payload = [Convert]::ToBase64String($bytes) }
}

# 클립보드에 넣을 묶음을 만든다. 글자와 함께 「기록 · 동기화에 남기지 말라」는 표시 세 개를 단다
# (윈도우의 클립보드 기록(윈도우 키 + V)과 다른 기기로 보내는 동기화가 이 표시를 본다)
function New-SecretClipboardData([string]$text) {
  $data = New-Object System.Windows.Forms.DataObject
  $data.SetData([System.Windows.Forms.DataFormats]::UnicodeText, $true, $text)
  foreach ($name in 'ExcludeClipboardContentFromMonitorProcessing', 'CanIncludeInClipboardHistory', 'CanUploadToCloudClipboard') {
    $zero = New-Object byte[] 4
    $data.SetData($name, $false, (New-Object System.IO.MemoryStream (, $zero)))
  }
  return $data
}

# 클립보드에 넣고, 정말 그 글자가 들어갔는지까지 본다. 'guarded'(표시를 달아 넣음) 또는 'plain'(보통 방식)을 돌려준다
function Set-SecretClipboard([string]$text) {
  $guarded = $false
  try {
    [System.Windows.Forms.Clipboard]::SetDataObject((New-SecretClipboardData $text), $true, 10, 100)
    $guarded = ([System.Windows.Forms.Clipboard]::GetText() -ceq $text)
  } catch { $guarded = $false }
  if ($guarded) { return 'guarded' }
  # 표시를 단 방식이 안 되면 보통 방식으로 넣는다 (클립보드 기록에 남을 수 있어 끝에서 따로 알린다)
  $plain = $false
  try {
    [System.Windows.Forms.Clipboard]::SetText($text)
    $plain = ([System.Windows.Forms.Clipboard]::GetText() -ceq $text)
  } catch { $plain = $false }
  if ($plain) { return 'plain' }
  Quit '로그인 값을 클립보드에 담지 못했어요. 다른 프로그램이 클립보드를 붙잡고 있을 수 있어요. 잠시 뒤 다시 실행해 주세요.'
}

# 클립보드를 비운다 (두 가지 방법을 다 해 본다). 우리 값이 더는 남아 있지 않으면 $true, 확인하지 못하면 $false
function Clear-SecretClipboard([string]$text) {
  try { [System.Windows.Forms.Clipboard]::Clear() } catch { }
  try { Set-Clipboard -Value $null -Confirm:$false -WhatIf:$false } catch { }
  try {
    $now = [System.Windows.Forms.Clipboard]::GetText()
    if (-not $text) { return (-not $now) }
    return (-not ($now -ceq $text))
  } catch { return $false }
}

# 임시 폴더를 지운다: 안의 파일을 0으로 덮어쓴 뒤 폴더째 지운다. 다 지워졌으면 $true
function Remove-LoginFolder([string]$dir) {
  if (-not $dir -or -not (Test-Path -LiteralPath $dir)) { return $true }
  # 이 스크립트가 만든 폴더가 아니면 손대지 않는다
  if (-not ([IO.Path]::GetFileName($dir)).StartsWith($FolderPrefix)) { return $false }
  Get-ChildItem -LiteralPath $dir -File -Recurse -Force -ErrorAction SilentlyContinue | ForEach-Object {
    try { if ($_.Length -le 1MB) { [IO.File]::WriteAllBytes($_.FullName, (New-Object byte[] ([int]$_.Length))) } } catch { }
  }
  try { Remove-Item -LiteralPath $dir -Recurse -Force -ErrorAction Stop } catch { }
  return (-not (Test-Path -LiteralPath $dir))
}

# 예전 실행이 창을 닫아 중간에 끝났으면 임시 폴더가 남아 있을 수 있다 (안에 로그인 파일이 있다) → 시작할 때 치운다
function Remove-Leftovers {
  if (-not $env:TEMP -or -not (Test-Path -LiteralPath $env:TEMP -PathType Container)) { return }
  Get-ChildItem -LiteralPath $env:TEMP -Directory -Filter ($FolderPrefix + '*') -ErrorAction SilentlyContinue |
    ForEach-Object { [void](Remove-LoginFolder $_.FullName) }
}

Write-Host ''
Write-Host '  시던스 메이커 - 서버용 로그인 만들기' -ForegroundColor White
Write-Host '  영상 서버가 쓸 Higgsfield 로그인을 새로 만들어 클립보드에 담아요.' -ForegroundColor White
Write-Host '  끝날 때까지 이 창을 닫지 마세요. 중간에 닫으면 로그인 값이 클립보드와 임시 폴더에 남아요.' -ForegroundColor White

$exitCode = 2
$dir = $null
$secret = $null
$touchedClipboard = $false
$clipboardMode = ''
# 로그인 파일을 읽기 시작하면 켠다 — 그 뒤로는 예상하지 못한 오류의 글을 화면에 내지 않는다 (종류 이름만)
$quiet = $false
$hadCred = Test-Path Env:\HIGGSFIELD_CREDENTIALS_PATH
$oldCred = $env:HIGGSFIELD_CREDENTIALS_PATH
$hadConf = Test-Path Env:\HIGGSFIELD_CONFIG_PATH
$oldConf = $env:HIGGSFIELD_CONFIG_PATH

try {
  # PowerShell 7 에는 아래에서 쓰는 .NET 조각(클립보드 · JSON 읽기)이 없다 → 5.1 로 띄워 주는 cmd 로 안내한다
  if ($PSVersionTable.PSEdition -eq 'Core') { Quit '같은 폴더의 make-server-login.cmd 를 더블클릭해서 실행해 주세요. (Windows PowerShell 5.1 에서 돌아요)' }
  Add-Type -AssemblyName System.Windows.Forms
  Add-Type -AssemblyName System.Web.Extensions
  Remove-Leftovers

  # 0. 몇 번 계정의 로그인인지 — 번호를 붙여 실행했으면 그 번호, 아니면 묻는다. 번호는 비밀이 아니다
  $slotText = ''
  if ($args.Count -gt 0) { $slotText = "$($args[0])".Trim() }
  else {
    Write-Host ''
    Write-Host '  서버에 Higgsfield 계정이 여럿이면 계정마다 번호가 있어요 (1번 = 처음부터 쓰던 계정).' -ForegroundColor White
    $slotText = "$(Read-Host '  몇 번 계정의 로그인을 만들까요? 1~4 를 누르고 Enter (그냥 Enter 는 1번)')".Trim()
  }
  if (-not $slotText) { $slotText = '1' }
  if ($slotText -notmatch '^[1-4]$') { Quit '계정 번호는 1, 2, 3, 4 중 하나예요. 다시 실행해서 번호를 골라 주세요.' }
  $Slot = [int]$slotText
  if ($Slot -gt 1) {
    $VariableName = $VariableName + '_' + $Slot
    $AccountVariable = $AccountVariable + '_' + $Slot
  }
  Write-Host "  → $($Slot)번 계정의 로그인을 만들어요. 붙여 넣을 서버 변수: $VariableName" -ForegroundColor White

  # 1. 프로그램과 버전
  Step 1 'Higgsfield 프로그램 확인'
  $cli = Find-Cli
  if (-not $cli) { Quit '이 PC에서 Higgsfield 프로그램을 찾지 못했어요. 메이커의 도우미를 설치한 PC에서 실행해 주세요.' }
  $versionText = Get-CliVersionText $cli
  if (-not (Test-CliIdentity $versionText)) { Quit '이 PC에서 찾은 프로그램은 Higgsfield 프로그램이 아니에요. 메이커의 도우미를 설치한 PC에서 실행해 주세요.' }
  if (-not (Test-CliVersion $versionText $CliVersion)) {
    $seen = @("$versionText" -split "`n" | Where-Object { $_ -cmatch '^higgsfield ' })
    if ($seen.Count -gt 0) {
      $line = $seen[0].Trim()
      if ($line.Length -gt 80) { $line = $line.Substring(0, 80) }
      Info "지금 판: $line"
    }
    Info "맞추는 법은 server/README.md 의 「서버용 로그인 만들기」에 있어요."
    Quit "이 PC의 Higgsfield 프로그램이 $CliVersion 판이 아니에요. 서버와 같은 판으로 로그인해야 서버가 그 로그인을 읽을 수 있어요."
  }
  Ok "Higgsfield 프로그램 $CliVersion"

  # 2. 임시 폴더 + 이 창 안에서만 로그인 파일 자리 돌리기
  Step 2 '임시 폴더 준비'
  if (-not $env:TEMP -or -not (Test-Path -LiteralPath $env:TEMP -PathType Container)) { Quit '임시 폴더(TEMP)를 찾지 못했어요.' }
  $dir = Join-Path $env:TEMP ($FolderPrefix + [Guid]::NewGuid().ToString('N'))
  [void][IO.Directory]::CreateDirectory($dir)
  $credFile = Join-Path $dir 'credentials.json'
  $confFile = Join-Path $dir 'config.json'
  $env:HIGGSFIELD_CREDENTIALS_PATH = $credFile
  $env:HIGGSFIELD_CONFIG_PATH = $confFile
  # 자리가 정말 바뀌었는지 본다 — 안 바뀐 채 로그인하면 이 PC가 평소 쓰는 로그인이 새것으로 바뀐다
  if ($env:HIGGSFIELD_CREDENTIALS_PATH -cne $credFile -or $env:HIGGSFIELD_CONFIG_PATH -cne $confFile) { Quit '로그인 파일 자리를 임시 폴더로 돌리지 못했어요.' }
  Ok '이 PC가 평소 쓰는 로그인은 그대로 둬요'

  # 3. 브라우저 로그인 (프로그램이 하는 말은 그대로 보여 준다 — 로그인 값은 여기에 나오지 않는다)
  Step 3 '브라우저로 로그인'
  Info '브라우저에 Higgsfield 로그인 화면이 열려요.'
  Info "꼭 $($Slot)번 계정(서버 변수 $AccountVariable 에 적은 계정)으로 로그인한 뒤 이 창으로 돌아와 주세요."
  Info '브라우저가 이미 다른 Higgsfield 계정으로 로그인돼 있으면 그 계정으로 넘어갈 수 있어요. 승인하기 전에 화면의 계정을 꼭 봐 주세요.'
  $old = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
  try { & $cli auth login 2>&1 | ForEach-Object { "$_" } | Out-Host } catch { } finally { $ErrorActionPreference = $old }

  # 4. 로그인 파일 확인 → 클립보드
  Step 4 '로그인 파일 확인'
  $quiet = $true
  $login = Read-LoginFile $credFile
  if (-not $login.ok) {
    if ($login.why -eq 'missing') { Quit '로그인이 끝나지 않았어요 (로그인 파일이 생기지 않았어요). 브라우저에서 로그인을 끝까지 한 뒤 다시 실행해 주세요.' }
    Quit "로그인 파일이 서버가 읽을 수 있는 모양이 아니에요 ($($login.why)). 담당자에게 알려 주세요."
  }
  $secret = $login.payload
  $login = $null
  Ok '로그인 파일을 확인했어요 (내용은 화면에 보여 주지 않아요)'
  # 넣다가 실패해도 일부가 들어갔을 수 있다 → 먼저 표시해 두고, 끝에서 꼭 비운다
  $touchedClipboard = $true
  $clipboardMode = Set-SecretClipboard $secret
  Ok '클립보드에 담았어요'

  # 5. 붙여 넣기를 기다린다
  Step 5 'Railway 에 붙여 넣기'
  Info '지금 바로 붙여 넣어 주세요. 붙여 넣을 곳은 Railway 한 곳뿐이에요.'
  Info '  1) Railway → 영상 서버 서비스 → Variables'
  Info "  2) $VariableName 의 값 칸에 Ctrl+V  (없으면 New Variable 로 만들기. Raw Editor 는 쓰지 않기)"
  if ($Slot -gt 1) { Info "     $AccountVariable 에 이 계정의 이메일이 들어 있어야 해요 (없으면 함께 만들기)" }
  Info '  3) 저장 → 그 변수의 메뉴(⋮)에서 Seal → 화면 위쪽의 Deploy'
  Info '     Deploy 를 누르면 서버가 1~2분 쉬어요. 아무도 영상을 만들고 있지 않을 때 눌러 주세요.'
  Warn '채팅 · 메모장 · 메일에는 붙여 넣지 마세요. 이 값이 있으면 누구나 팀 Higgsfield 계정을 쓸 수 있어요.'
  Write-Host ''
  # 가려서 받는다 — 이 창에 잘못 붙여 넣어도 글자가 보이지 않게
  [void](Read-Host -AsSecureString '  Railway 에 붙여 넣은 다음에 Enter 키를 눌러 주세요 (클립보드를 비우고 임시 파일을 지워요)')
  $exitCode = 0
} catch {
  Write-Host ''
  if ($script:StopReason) { Write-Host "  ✖ $($script:StopReason)" -ForegroundColor Yellow }
  elseif ($quiet) { Write-Host "  ✖ 예상하지 못한 오류로 멈췄어요. ($($_.Exception.GetType().Name))" -ForegroundColor Yellow }
  else { Write-Host "  ✖ 예상하지 못한 오류로 멈췄어요. ($($_.Exception.Message))" -ForegroundColor Yellow }
} finally {
  # 무슨 일이 있어도: 클립보드 비우기 → 임시 폴더 지우기 → 환경 변수 되돌리기
  Write-Host ''
  if ($touchedClipboard) {
    if (Clear-SecretClipboard $secret) { Ok '클립보드를 비웠어요' }
    else { $exitCode = 2; Warn '클립보드를 비우지 못했어요. 아무 글자나 복사(Ctrl+C)해서 덮어써 주세요.' }
  }
  $secret = $null
  if ($dir) {
    if (Remove-LoginFolder $dir) { Ok '임시 폴더를 지웠어요' }
    else { $exitCode = 2; Warn "임시 폴더를 지우지 못했어요. 이 폴더를 직접 지워 주세요: $dir" }
  }
  if ($hadCred) { $env:HIGGSFIELD_CREDENTIALS_PATH = $oldCred } else { Remove-Item Env:\HIGGSFIELD_CREDENTIALS_PATH -ErrorAction SilentlyContinue }
  if ($hadConf) { $env:HIGGSFIELD_CONFIG_PATH = $oldConf } else { Remove-Item Env:\HIGGSFIELD_CONFIG_PATH -ErrorAction SilentlyContinue }
}

Write-Host ''
if ($exitCode -eq 0) {
  Write-Host '  끝났어요. 꼭 기억해 주세요.' -ForegroundColor Green
  Info '· Railway 에서 Deploy 를 눌러야 서버가 새 로그인을 써요. 1~2분 뒤 메이커에서 영상이 만들어지는지 봐 주세요.'
  Info '· Higgsfield 프로그램에서 로그아웃(auth logout)은 하지 마세요. 서버나 이 PC의 로그인이 풀릴 수 있어요.'
  Info '· 이 PC의 메이커가 전처럼 되는지 한 번 확인해 주세요. 안 되면 담당자에게 알려 주세요.'
  # 표시를 달아 넣었으면 기록에 남지 않는 것이 보통이지만, 직접 한 번 보게 한다
  if ($clipboardMode -eq 'guarded') { Info '· 클립보드 기록(윈도우 키 + V)을 쓰고 있다면 긴 영문 값이 남아 있지 않은지 한 번 봐 주세요.' }
  else { Warn '클립보드 기록(윈도우 키 + V)을 쓰고 있다면 거기에 남은 긴 영문 값을 꼭 지워 주세요.' }
} else {
  Write-Host '  끝내지 못했어요. 이 창을 캡처해서 담당자에게 보내 주세요. (로그인 값은 이 창에 나오지 않아요)' -ForegroundColor Yellow
}
Write-Host ''
[void](Read-Host -AsSecureString '  Enter 키를 누르면 창이 닫힙니다')
exit $exitCode
