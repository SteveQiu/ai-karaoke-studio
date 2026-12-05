param(
  [string]$CandidatePath,
  [string]$RuntimeRoot,
  [string]$ExeProfile,
  [switch]$CleanupOnly
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:ImageOS -cne 'win22' -or !$env:ImageVersion) {
  throw 'MSIX runtime/signing cleanup requires the authorized disposable GitHub-hosted Windows image.'
}
function Assert-QaPath([string]$Path) {
  $relative = [IO.Path]::GetRelativePath($pwd.Path, [IO.Path]::GetFullPath($Path))
  if (!$relative.StartsWith('qa\', [StringComparison]::Ordinal)) { throw "Outside root qa: $relative" }
  $current = [IO.Path]::GetFullPath($Path)
  while ($current -and $current -cne $pwd.Path) {
    if (Test-Path -LiteralPath $current) {
      $item = Get-Item -LiteralPath $current -Force
      if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) { throw 'QA path contains a link/reparse point.' }
    }
    $current = [IO.Path]::GetDirectoryName($current)
  }
  $ignore = @(git check-ignore -v -- $relative)
  if ($LASTEXITCODE -ne 0 -or $ignore.Count -ne 1 -or ($ignore[0] -split "`t", 2)[0] -match ':!') { throw "Not ignored: $relative" }
  $tracked = @(git ls-files -- $relative)
  if ($LASTEXITCODE -ne 0 -or $tracked.Count) { throw "Tracked QA path: $relative" }
}
function Invoke-NativeAppx {
  param(
    [ValidateSet('Query', 'Install', 'Remove')][string]$Operation,
    [string]$Value,
    [switch]$AllUsers
  )
  if (![Environment]::Is64BitProcess) { throw 'The Appx bridge requires the native x64 runtime host.' }
  $nativeHome = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0'
  $nativeHost = Join-Path $nativeHome 'powershell.exe'
  $hostItem = Get-Item -LiteralPath $nativeHost -Force
  if (!$hostItem.PSIsContainer -and !($hostItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    $request = @{ operation = $Operation; value = $Value; allUsers = [bool]$AllUsers } | ConvertTo-Json -Compress
  } else { throw 'Unsafe native Windows PowerShell host.' }
  if ($Operation -ceq 'Install') { Assert-QaPath $Value }
  $encodedRequest = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($request))
  # Appx is a Desktop/.NET Framework module. Keep the .NET Core runtime/ownership checks in the parent.
  $bridge = @'
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$request=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('__REQUEST__')) | ConvertFrom-Json
$result=[ordered]@{schemaVersion=1;operation=$request.operation;value=$request.value;allUsers=$request.allUsers;success=$false;rows=@()}
try {
  if($PSVersionTable.PSEdition -cne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or
     $PSVersionTable.PSVersion.Minor -ne 1 -or ![Environment]::Is64BitProcess) {throw 'Expected native x64 Windows PowerShell 5.1'}
  Import-Module (Join-Path $PSHOME 'Modules\Appx\Appx.psd1') -ErrorAction Stop -WarningAction Stop
  switch -CaseSensitive ($request.operation) {
    'Query' {
      if($request.value -cnotmatch '\A[A-Za-z0-9.-]{3,50}\z'){throw 'Invalid exact package identity query'}
      $packages=@(Appx\Get-AppxPackage -Name $request.value -AllUsers:([bool]$request.allUsers) -ErrorAction Stop)
      $result.rows=@($packages | ForEach-Object {
        [ordered]@{Name=[string]$_.Name;Publisher=[string]$_.Publisher;Version=$_.Version.ToString()
          Architecture=$_.Architecture.ToString();PackageFamilyName=[string]$_.PackageFamilyName
          PackageFullName=[string]$_.PackageFullName;InstallLocation=[string]$_.InstallLocation}
      })
    }
    'Install' {
      if($request.allUsers -or ![IO.Path]::IsPathRooted($request.value) -or [IO.Path]::GetExtension($request.value) -cne '.msix') {
        throw 'Only the exact signed MSIX path can be installed'
      }
      Appx\Add-AppxPackage -Path $request.value -ErrorAction Stop | Out-Null
    }
    'Remove' {
      if($request.allUsers -or $request.value -cnotmatch '\A[A-Za-z0-9._~-]+\z'){throw 'Invalid owned package full name'}
      Appx\Remove-AppxPackage -Package $request.value -ErrorAction Stop | Out-Null
    }
    default {throw 'Unsupported Appx bridge operation'}
  }
  $result.success=$true
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Depth 5 -Compress))
} catch {
  $result.error=$_.Exception.Message;$result.hresult=$_.Exception.HResult
  [Console]::Out.WriteLine(($result | ConvertTo-Json -Depth 5 -Compress))
  exit 1
}
'@
  $bridge = $bridge.Replace('__REQUEST__', $encodedRequest)
  $process = [Diagnostics.Process]::new()
  $process.StartInfo.FileName = $nativeHost
  $process.StartInfo.UseShellExecute = $false
  $process.StartInfo.CreateNoWindow = $true
  $process.StartInfo.RedirectStandardOutput = $true
  $process.StartInfo.RedirectStandardError = $true
  $process.StartInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
  $process.StartInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
  $process.StartInfo.Environment['PSModulePath'] = Join-Path $nativeHome 'Modules'
  $process.StartInfo.Arguments = '-NoLogo -NoProfile -NonInteractive -EncodedCommand ' +
    [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($bridge))
  try {
    if (!$process.Start()) { throw 'Native Appx bridge did not start.' }
    $start = $process.StartTime.ToUniversalTime().Ticks
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (!$process.WaitForExit(600000)) {
      if (!$process.HasExited -and $process.StartTime.ToUniversalTime().Ticks -eq $start) {
        $process.Kill(); $null = $process.WaitForExit(10000)
      }
      throw 'Native Appx operation timed out; runtime observation is incomplete.'
    }
    $answer = $stdout.GetAwaiter().GetResult() | ConvertFrom-Json
    if ($answer.schemaVersion -ne 1 -or $answer.operation -cne $Operation -or $answer.value -cne $Value -or
        $answer.allUsers -isnot [bool] -or $answer.allUsers -cne [bool]$AllUsers -or
        $answer.success -isnot [bool] -or $answer.rows -isnot [array] -or
        ($Operation -cne 'Query' -and $answer.rows.Count)) { throw 'Invalid Appx bridge response binding.' }
    if ($process.ExitCode -ne 0 -or !$answer.success -or $stderr.GetAwaiter().GetResult()) {
      throw "Native Appx $Operation failed: $($answer.error) (HRESULT $($answer.hresult))."
    }
    foreach ($row in $answer.rows) { $row }
  } finally { $process.Dispose() }
}
function Clear-DevelopmentCertificate([switch]$RequireReceipt) {
  $receipt = Join-Path $pwd 'qa\msix-development-certificate.json'
  Assert-QaPath $receipt
  if (!(Test-Path -LiteralPath $receipt)) {
    if ($RequireReceipt) { throw 'Development certificate ownership receipt is missing; cleanup is not verified.' }
    return
  }
  $record = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-Json
  $pkg = Get-Content package.json -Raw | ConvertFrom-Json
  if ($record.kind -cne 'karaoke-disposable-msix-certificate' -or
      $record.thumbprint -cnotmatch '\A[0-9A-Fa-f]{40}\z' -or
      $record.subject -cne $pkg.build.appx.publisher -or $record.runId -cne $env:GITHUB_RUN_ID -or
      $record.runAttempt -cne $env:GITHUB_RUN_ATTEMPT) { throw 'Unsafe development certificate ownership receipt.' }
  foreach ($location in 'Cert:\LocalMachine\TrustedPeople', 'Cert:\CurrentUser\My') {
    $path = "$location\$($record.thumbprint)"
    if (Test-Path -LiteralPath $path) {
      $certificate = Get-Item -LiteralPath $path
      if ($certificate.Subject -cne $record.subject) { throw 'Certificate subject ownership changed.' }
      if ($location -ceq 'Cert:\CurrentUser\My') { Remove-Item -LiteralPath $path -DeleteKey }
      else { Remove-Item -LiteralPath $path }
    }
    elseif ($RequireReceipt) { throw 'Expected owned development certificate is missing before cleanup.' }
    if (Test-Path -LiteralPath $path) { throw 'Development certificate cleanup failed.' }
  }
  Remove-Item -LiteralPath $receipt
}
if ($CleanupOnly) { Clear-DevelopmentCertificate; return }
if (!$CandidatePath -or !$RuntimeRoot -or !$ExeProfile) { throw 'Explicit candidate/runtime/EXE profile paths are required.' }
$CandidatePath = [IO.Path]::GetFullPath($CandidatePath)
$RuntimeRoot = [IO.Path]::GetFullPath($RuntimeRoot)
$ExeProfile = [IO.Path]::GetFullPath($ExeProfile)
$profile = Join-Path $RuntimeRoot 'profile'
$reportPath = Join-Path $RuntimeRoot 'observations.json'
$sentinel = Join-Path $profile 'msix-retention-sentinel.txt'
$capture = Join-Path $RuntimeRoot 'rendered.png'
$restartCapture = Join-Path $RuntimeRoot 'restart-rendered.png'
$paths = @($CandidatePath, $RuntimeRoot, $ExeProfile, $profile, $reportPath, $sentinel, $capture, $restartCapture,
  "$profile\DevToolsActivePort", "$profile\settings.json", "$profile\logs", "$profile\logs\karaoke-studio.log",
  "$RuntimeRoot\stdout.log", "$RuntimeRoot\stderr.log", "$RuntimeRoot\restart-stdout.log", "$RuntimeRoot\restart-stderr.log")
foreach ($path in $paths) { Assert-QaPath $path }
if (Test-Path -LiteralPath $RuntimeRoot) { throw 'MSIX observation directory already exists.' }
New-Item -ItemType Directory -Path $RuntimeRoot, $profile | Out-Null
$pkg = Get-Content package.json -Raw | ConvertFrom-Json
$provenance = Get-Content (Join-Path $CandidatePath 'provenance.json') -Raw | ConvertFrom-Json
$msix = Join-Path $CandidatePath "Karaoke Studio-Setup-$($pkg.version).msix"
Assert-QaPath $msix
$exePipe = $env:KARAOKE_AUTOMATION_PIPE
$msixPipe = '\\.\pipe\karaoke-studio-control'
$token = [Guid]::NewGuid().ToString()
$evidence = [ordered]@{
  kind = 'karaoke-msix-runtime-observations'; schemaVersion = 1; status = 'incomplete'
  independentApproval = $false; createdAt = [DateTime]::UtcNow.ToString('o')
  msixSigningMode = $provenance.verification.msixSigning.mode
  environment = @{ kind = 'disposable-windows'; isolatedFromLiveAccount = $true
    image = $env:ImageVersion; runId = $env:GITHUB_RUN_ID; runAttempt = $env:GITHUB_RUN_ATTEMPT }
  binding = @{ msixSha256 = (Get-FileHash $msix).Hash.ToLowerInvariant(); msixBytes = (Get-Item $msix).Length
    packageVersion = $pkg.version; sourceCommit = $provenance.source.head
    sourceApprovalSha256 = $provenance.approval.sha256; provenanceSha256 = (Get-FileHash (Join-Path $CandidatePath 'provenance.json')).Hash.ToLowerInvariant() }
  checks = [ordered]@{}; observations = [ordered]@{}; errors = @()
  limitations = @('Isolated explicit QA profiles prove separation/retention, not default-profile migration.',
    'Screenshots and DOM are measured; independent Tank review remains required.',
    'Development certificate is trusted only on this disposable VM; no public trusted-signature or Store-certification claim.')
}
function Measure-Case($Name, [scriptblock]$Body) {
  $evidence.checks[$Name] = 'failed'; & $Body; $evidence.checks[$Name] = 'measured'
}
function Automation([string]$PipeName, [string]$Action) {
  $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', ($PipeName -split '\\')[-1], [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
  try {
    $pipe.Connect(3000)
    $writer = [IO.StreamWriter]::new($pipe); $writer.AutoFlush = $true
    $writer.WriteLine((@{ action = $Action } | ConvertTo-Json -Compress))
    $task = [IO.StreamReader]::new($pipe).ReadToEndAsync()
    if (!$task.Wait(10000)) { throw 'Private automation observation timed out.' }
    $answer = $task.Result | ConvertFrom-Json
    if (!$answer.ok) { throw $answer.error }
    return $answer.result
  } finally { $pipe.Dispose() }
}
function Stop-App {
  if ($script:app) {
    if (!$script:app.HasExited) {
      if ($script:app.StartTime.ToUniversalTime().Ticks -ne $script:appStart) { throw 'Owned process identity changed.' }
      $script:app.Kill($true)
      if (!$script:app.WaitForExit(10000)) { throw 'Owned packaged app did not stop.' }
    }
    $script:app.Dispose(); $script:app = $null
  }
}
function Start-App([switch]$Restart) {
  $env:KARAOKE_AUTOMATION_PIPE = $msixPipe
  $arguments = "--user-data-dir=`"$profile`" --enable-private-automation --remote-debugging-address=127.0.0.1 --remote-debugging-port=0"
  $activation = "$($script:installed.PackageFamilyName)!$($pkg.build.appx.applicationId)"
  $script:app = [PackageIdentity]::Activate($activation, $arguments)
  $null = $script:app.Handle
  $script:appStart = $script:app.StartTime.ToUniversalTime().Ticks
  $deadline = [DateTime]::UtcNow.AddSeconds(60)
  do {
    Start-Sleep -Milliseconds 500
    try { $state = Automation $msixPipe 'status' } catch { $state = $null }
  } until ($state -or [DateTime]::UtcNow -gt $deadline)
  if (!$state -or $state.version -cne $pkg.version -or !$state.window.visible -or $state.window.url -cne 'karaoke://app/index.html') { throw 'Installed MSIX rendered window did not become ready.' }
  $length = [uint32]0
  $code = [PackageIdentity]::GetPackageFullName($script:app.Handle, [ref]$length, $null)
  if ($code -ne 122 -or !$length) { throw 'Launched app does not have Windows package identity.' }
  $name = [Text.StringBuilder]::new([int]$length)
  if ([PackageIdentity]::GetPackageFullName($script:app.Handle, [ref]$length, $name) -ne 0 -or $name.ToString() -cne $script:installed.PackageFullName) { throw 'Launched process package identity differs from installed MSIX.' }
  $evidence.observations.packageFullName = $name.ToString()
  return $state
}
function Capture-Ui([string]$Output) {
  $dom = node scripts\capture-release-ui.mjs $profile $Output
  if ($LASTEXITCODE -ne 0) { throw 'Installed MSIX screenshot/DOM capture failed.' }
  $bitmap = [Drawing.Bitmap]::new($Output)
  try {
    $colors = [Collections.Generic.HashSet[int]]::new()
    for ($y = 0; $y -lt $bitmap.Height; $y += 8) { for ($x = 0; $x -lt $bitmap.Width; $x += 8) { $null = $colors.Add($bitmap.GetPixel($x, $y).ToArgb()) } }
    if ($colors.Count -lt 32) { throw 'Blank/insufficient installed MSIX screenshot.' }
    return @{ dom = ($dom | ConvertFrom-Json); sha256 = (Get-FileHash $Output).Hash.ToLowerInvariant()
      bytes = (Get-Item $Output).Length; width = $bitmap.Width; height = $bitmap.Height; sampledColors = $colors.Count }
  } finally { $bitmap.Dispose() }
}
$rule = "karaoke-msix-offline-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
$firewallBefore = $null; $ruleCreated = $false; $installed = $null; $app = $null
try {
  Add-Type -AssemblyName System.Drawing
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices; using System.Diagnostics;
[ComImport, Guid("2e941141-7f97-4756-ba1d-9decde894a3d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IActivation {
  [PreserveSig] int ActivateApplication([MarshalAs(UnmanagedType.LPWStr)] string id, [MarshalAs(UnmanagedType.LPWStr)] string args, uint options, out uint pid);
}
public static class PackageIdentity {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] public static extern int GetPackageFullName(IntPtr process, ref uint length, StringBuilder name);
  public static Process Activate(string id, string args) {
    object manager = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c")));
    try { uint pid; int hr = ((IActivation)manager).ActivateApplication(id, args, 0, out pid);
      Marshal.ThrowExceptionForHR(hr); return Process.GetProcessById((int)pid);
    } finally { Marshal.ReleaseComObject(manager); }
  }
}
'@
  Measure-Case 'binding' {
    $recorded = @($provenance.artifacts | Where-Object { [IO.Path]::GetFileName($_.path) -ceq [IO.Path]::GetFileName($msix) })
    if ($provenance.target -cne 'full' -or $provenance.storePackageFormat -cne 'msix' -or
        $provenance.verdict -cne 'CANDIDATE' -or $provenance.publishable -cne $false -or
        $recorded.Count -ne 1 -or $recorded[0].sha256 -cne $evidence.binding.msixSha256 -or
        $recorded[0].bytes -ne $evidence.binding.msixBytes -or
        $provenance.verification.msixSigning.signedSha256 -cne $evidence.binding.msixSha256 -or
        $provenance.verification.msixSigning.certificateSubject -cne $pkg.build.appx.publisher) { throw 'Exact signed candidate binding failed.' }
    $thumbprint = $provenance.verification.msixSigning.certificateThumbprint
    if ($thumbprint -cnotmatch '\A[0-9a-f]{40}\z') { throw 'Invalid signing certificate binding.' }
    $public = Get-Item -LiteralPath "Cert:\LocalMachine\TrustedPeople\$thumbprint"
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $publicHash = ([BitConverter]::ToString($sha.ComputeHash($public.RawData))).Replace('-', '').ToLowerInvariant() } finally { $sha.Dispose() }
    if ($publicHash -cne $provenance.verification.msixSigning.certificateSha256 -or $public.Subject -cne $pkg.build.appx.publisher) { throw 'Installed development trust differs from signing provenance.' }
  }
  if (@(Invoke-NativeAppx -Operation Query -Value $pkg.build.appx.identityName -AllUsers).Count) { throw 'Pre-existing reserved MSIX registration; ownership is ambiguous.' }
  $exeState = Automation $exePipe 'status'
  $exeDiagnostics = Automation $exePipe 'diagnostics'
  if ($exeState.version -cne $pkg.version -or !$exeState.window.visible -or $exeDiagnostics.path -ine "$ExeProfile\logs") { throw 'EXE counterpart is not running in its isolated profile.' }
  $evidence.observations.exeStatusBefore = $exeState
  $probe = [IO.Pipes.NamedPipeClientStream]::new('.', 'karaoke-studio-control', [IO.Pipes.PipeDirection]::InOut)
  try {
    try { $probe.Connect(100) } catch [TimeoutException] { }
    if ($probe.IsConnected) { throw 'Pre-existing default MSIX automation pipe; ownership is ambiguous.' }
  } finally { $probe.Dispose() }
  Measure-Case 'msixOffline' {
    $baseline = Invoke-WebRequest -Uri 'https://www.microsoft.com/' -TimeoutSec 15
    if ($baseline.StatusCode -ne 200) { throw 'Offline positive-control baseline failed.' }
    if (Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue) { throw 'Offline firewall ownership collision.' }
    $firewallBefore = @(Get-NetFirewallProfile | Select-Object Name, Enabled)
    Set-NetFirewallProfile -Profile Domain, Private, Public -Enabled True
    New-NetFirewallRule -Name $rule -DisplayName $rule -Direction Outbound -Action Block -Profile Any -Protocol Any -RemoteAddress Any | Out-Null
    $ruleCreated = $true
    $blocked = $false
    try { $null = Invoke-WebRequest -Uri 'https://www.microsoft.com/' -TimeoutSec 8 } catch { $blocked = $true }
    if (!$blocked -or (Get-NetFirewallRule -Name $rule).Enabled.ToString() -cne 'True') { throw 'Outbound network block not measured.' }
    $evidence.observations.offline = @{ positiveControlStatus = 200; blockedProbe = $true; rule = $rule; startedAt = [DateTime]::UtcNow.ToString('o') }
  }
  Measure-Case 'msixInstall' {
    Invoke-NativeAppx -Operation Install -Value $msix
    $rows = @(Invoke-NativeAppx -Operation Query -Value $pkg.build.appx.identityName)
    if ($rows.Count -ne 1) { throw 'Expected exactly one installed MSIX.' }
    $script:installed = $rows[0]
    if ($installed.Publisher -cne $pkg.build.appx.publisher -or $installed.Version.ToString() -cne "$($pkg.version).0" -or
        $installed.Architecture.ToString() -cne 'X64') { throw 'Installed identity/version/publisher/architecture differs.' }
    $script:installedExecutable = Join-Path $installed.InstallLocation "app\$($pkg.build.productName).exe"
    $evidence.observations.installed = @{ name = $installed.Name; publisher = $installed.Publisher
      version = $installed.Version.ToString(); packageFullName = $installed.PackageFullName; architecture = $installed.Architecture.ToString() }
    $zip = [IO.Compression.ZipFile]::OpenRead($msix)
    $payloadCount = 0
    try {
      foreach ($entry in $zip.Entries) {
        $relative = [Uri]::UnescapeDataString($entry.FullName).Replace('/', '\')
        if (!$relative.StartsWith('app\', [StringComparison]::Ordinal) -or !$entry.Name) { continue }
        $stream = $entry.Open(); $sha = [Security.Cryptography.SHA256]::Create()
        try { $expected = ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-', '') } finally { $stream.Dispose(); $sha.Dispose() }
        $actual = Get-FileHash (Join-Path $installed.InstallLocation $relative)
        if ($actual.Hash -cne $expected) { throw "Installed MSIX payload mismatch: $relative" }
        $payloadCount++
      }
    } finally { $zip.Dispose() }
    if (!$payloadCount) { throw 'Installed MSIX payload inventory is empty.' }
    $evidence.observations.payloadFilesMatched = $payloadCount
  }
  Measure-Case 'msixRenderedUi' {
    $evidence.observations.appStatus = Start-App
    $evidence.observations.rendered = Capture-Ui $capture
    $diagnostics = Automation $msixPipe 'diagnostics'
    if ($diagnostics.rendererErrorCount -ne 0 -or $diagnostics.path -ine "$profile\logs" -or
        !(Test-Path "$profile\settings.json") -or (Select-String "$profile\logs\karaoke-studio.log" -Pattern ' ERROR ' -Quiet)) { throw 'MSIX startup errors or unexpected userData location.' }
  }
  Measure-Case 'exeMsixCoexistence' {
    $exeState = Automation $exePipe 'status'; $msixState = Automation $msixPipe 'status'
    if (!$exeState.window.visible -or !$msixState.window.visible -or $exeState.version -cne $pkg.version -or $msixState.version -cne $pkg.version) { throw 'Both installed apps are not simultaneously running/rendered.' }
    $evidence.observations.coexistence = @{ exe = $exeState; msix = $msixState }
  }
  Measure-Case 'separateDataLocations' {
    $exeLocation = (Automation $exePipe 'diagnostics').path
    $msixLocation = (Automation $msixPipe 'diagnostics').path
    if ($exeLocation -ine "$ExeProfile\logs" -or $msixLocation -ine "$profile\logs" -or $exeLocation -ieq $msixLocation) { throw 'Actual isolated app data locations are not distinct.' }
    Set-Content -LiteralPath $sentinel -Value $token -NoNewline
    if (Test-Path (Join-Path $ExeProfile 'msix-retention-sentinel.txt')) { throw 'MSIX state leaked into EXE profile.' }
    if (!(Test-Path "$ExeProfile\retention-sentinel.txt") -or (Test-Path "$profile\retention-sentinel.txt")) { throw 'EXE retention sentinel missing or leaked into MSIX.' }
    $evidence.observations.dataLocations = @{ exe = [IO.Path]::GetRelativePath($pwd.Path, $ExeProfile); msix = [IO.Path]::GetRelativePath($pwd.Path, $profile) }
  }
  Measure-Case 'msixRestartPersistence' {
    Stop-App
    $settingsHash = (Get-FileHash "$profile\settings.json").Hash
    Remove-Item -LiteralPath "$profile\DevToolsActivePort" -ErrorAction SilentlyContinue
    $evidence.observations.restartStatus = Start-App -Restart
    $evidence.observations.restartRendered = Capture-Ui $restartCapture
    if ((Get-FileHash "$profile\settings.json").Hash -cne $settingsHash -or
        (Get-Content -LiteralPath $sentinel -Raw) -cne $token) { throw 'MSIX persisted state did not survive restart.' }
    if ((Automation $msixPipe 'diagnostics').rendererErrorCount -ne 0) { throw 'MSIX restart renderer error.' }
  }
} catch { $evidence.errors += $_.ToString() }
finally {
  try { Stop-App } catch { $evidence.errors += $_.ToString() }
  try {
    if ($installed) {
      Measure-Case 'msixUninstall' {
        Invoke-NativeAppx -Operation Remove -Value $installed.PackageFullName
        if (@(Invoke-NativeAppx -Operation Query -Value $pkg.build.appx.identityName).Count) { throw 'MSIX registration remains after uninstall.' }
        if (!(Automation $exePipe 'status').window.visible) { throw 'MSIX uninstall disturbed EXE counterpart.' }
        if ((Get-Content -LiteralPath $sentinel -Raw) -cne $token) { throw 'Isolated MSIX user data was not retained.' }
      }
    }
  } catch { $evidence.errors += $_.ToString() }
  try {
    if ($ruleCreated) { Remove-NetFirewallRule -Name $rule }
    if ($firewallBefore) { foreach ($item in $firewallBefore) { Set-NetFirewallProfile -Profile $item.Name -Enabled $item.Enabled } }
    if ($ruleCreated -and (Get-NetFirewallRule -Name $rule -ErrorAction SilentlyContinue)) { throw 'Offline rule cleanup failed.' }
    if ($evidence.observations.offline) { $evidence.observations.offline.endedAt = [DateTime]::UtcNow.ToString('o') }
    if ((Get-FileHash $msix).Hash.ToLowerInvariant() -cne $evidence.binding.msixSha256 -or (Get-Item $msix).Length -ne $evidence.binding.msixBytes) { throw 'Candidate MSIX mutated during runtime acceptance.' }
    Measure-Case 'developmentCertificateCleanup' { Clear-DevelopmentCertificate -RequireReceipt }
  } catch { $evidence.errors += $_.ToString() }
  $env:KARAOKE_AUTOMATION_PIPE = $exePipe
  foreach ($path in $paths + @(Get-ChildItem $RuntimeRoot -Recurse -Force | ForEach-Object FullName)) {
    try { Assert-QaPath $path } catch { $evidence.errors += $_.ToString() }
  }
  $required = @('binding', 'msixInstall', 'msixRenderedUi', 'msixOffline', 'msixRestartPersistence',
    'msixUninstall', 'exeMsixCoexistence', 'separateDataLocations', 'developmentCertificateCleanup')
  if (!$evidence.errors.Count -and !@($required | Where-Object { $evidence.checks[$_] -cne 'measured' }).Count) { $evidence.status = 'observations-complete' }
  $evidence.completedAt = [DateTime]::UtcNow.ToString('o')
  $evidence | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $reportPath
}
if ($evidence.status -cne 'observations-complete') { throw 'Full MSIX runtime observations failed/incomplete; no paired acceptance.' }
