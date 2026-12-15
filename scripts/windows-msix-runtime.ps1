param(
  [string]$CandidatePath,
  [string]$RuntimeRoot,
  [string]$ExeProfile,
  [ValidateSet('full', 'owned-temp-diagnostic')][string]$Mode = 'full',
  [switch]$CleanupOnly
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:ImageOS -cne 'win22' -or !$env:ImageVersion) {
  throw 'MSIX runtime/signing cleanup requires the authorized disposable GitHub-hosted Windows image.'
}
. (Join-Path $PSScriptRoot 'release-json.ps1')
. (Join-Path $PSScriptRoot 'store-lifecycle-validation.ps1')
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
# This native 5.1 DTO contains only constrained operation/path/identity strings and a boolean, never receipts.
$request=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('__REQUEST__')) | ConvertFrom-Json -ErrorAction Stop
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
    if ($evidence) {
      if (!$evidence.observations.nativeAppxProcesses) { $evidence.observations.nativeAppxProcesses = @() }
      $evidence.observations.nativeAppxProcesses += @{ operation = $Operation; pid = $process.Id
        startTicks = $start; program = $nativeHost; programSha256 = (Get-FileHash $nativeHost).Hash.ToLowerInvariant() }
    }
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (!$process.WaitForExit(600000)) {
      if (!$process.HasExited -and $process.StartTime.ToUniversalTime().Ticks -eq $start) {
        $process.Kill(); $null = $process.WaitForExit(10000)
      }
      throw 'Native Appx operation timed out; runtime observation is incomplete.'
    }
    $answer = $stdout.GetAwaiter().GetResult() | ConvertFrom-ReleaseJson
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
  $record = Get-Content -LiteralPath $receipt -Raw | ConvertFrom-ReleaseJson
  $pkg = Get-Content package.json -Raw | ConvertFrom-ReleaseJson
  $publicOnly = $record.kind -ceq 'karaoke-disposable-msix-public-certificate'
  if ((!$publicOnly -and $record.kind -cne 'karaoke-disposable-msix-certificate') -or
      $record.thumbprint -cnotmatch '\A[0-9A-Fa-f]{40}\z' -or
      $record.subject -cne $pkg.build.appx.publisher -or $record.runId -cne $env:GITHUB_RUN_ID -or
      $record.runAttempt -cne $env:GITHUB_RUN_ATTEMPT) { throw 'Unsafe development certificate ownership receipt.' }
  $locations = if ($publicOnly) { @('Cert:\LocalMachine\TrustedPeople') } else { @('Cert:\LocalMachine\TrustedPeople', 'Cert:\CurrentUser\My') }
  $removals = @()
  foreach ($location in $locations) {
    $path = "$location\$($record.thumbprint)"
    if (Test-Path -LiteralPath $path) {
      $certificate = Get-Item -LiteralPath $path
      if ($certificate.Subject -cne $record.subject) { throw 'Certificate subject ownership changed.' }
      if ($publicOnly -and ($certificate.HasPrivateKey -or
          [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($certificate.RawData)).ToLowerInvariant() -cne $record.certificateSha256)) {
        throw 'Public diagnostic certificate identity changed.'
      }
      if ($location -ceq 'Cert:\CurrentUser\My') { Remove-Item -LiteralPath $path -DeleteKey }
      else { Remove-Item -LiteralPath $path }
    }
    elseif ($RequireReceipt) { throw 'Expected owned development certificate is missing before cleanup.' }
    if (Test-Path -LiteralPath $path) { throw 'Development certificate cleanup failed.' }
    $removals += @{path=$path; absentAfter=$true; observedAt=[DateTime]::UtcNow.ToString('o')}
  }
  if ($publicOnly -and $evidence) {
    $evidence.observations.publicCertificateCleanup = @{thumbprint=$record.thumbprint
      certificateSha256=$record.certificateSha256; removals=$removals; privateKeyDeleted=$false}
  }
  Remove-Item -LiteralPath $receipt
}
if ($CleanupOnly) { Clear-DevelopmentCertificate; return }
$diagnosticOnly = $Mode -ceq 'owned-temp-diagnostic'
$diagnosticBinding = $null
if ($diagnosticOnly) {
  $authorization = node (Join-Path $PSScriptRoot 'windows-owned-temp-diagnostic.mjs') --authorize-runtime
  if ($LASTEXITCODE -ne 0) { throw 'Fresh diagnostic/original canonical source authorization failed; no installation allowed.' }
  $diagnosticBinding = $authorization | ConvertFrom-ReleaseJson
  if ($diagnosticBinding.kind -cne 'dual-source-owned-temp-diagnostic-only' -or
      $diagnosticBinding.independentApproval -isnot [bool] -or $diagnosticBinding.independentApproval -or
      [IO.Path]::GetFullPath($CandidatePath) -cne $diagnosticBinding.candidatePath -or
      [IO.Path]::GetFullPath($RuntimeRoot) -cne (Join-Path $pwd 'qa\owned-temp-diagnostic\runtime')) {
    throw 'Explicit diagnostic runtime paths differ from authorized dual-source receipt.'
  }
  $ExeProfile = Join-Path $pwd 'qa\owned-temp-diagnostic\unused-exe-profile'
}
if (!$CandidatePath -or !$RuntimeRoot -or !$ExeProfile) { throw 'Explicit candidate/runtime/EXE profile paths are required.' }
$CandidatePath = [IO.Path]::GetFullPath($CandidatePath)
$RuntimeRoot = [IO.Path]::GetFullPath($RuntimeRoot)
$ExeProfile = [IO.Path]::GetFullPath($ExeProfile)
$profile = Join-Path $RuntimeRoot 'profile'
$positiveProfile = Join-Path $RuntimeRoot 'network-positive-profile'
$reportPath = Join-Path $RuntimeRoot 'observations.json'
$sentinel = Join-Path $profile 'msix-retention-sentinel.txt'
$capture = Join-Path $RuntimeRoot 'rendered.png'
$restartCapture = Join-Path $RuntimeRoot 'restart-rendered.png'
$paths = @($CandidatePath, $RuntimeRoot, $ExeProfile, $profile, $reportPath, $sentinel, $capture, $restartCapture,
  $positiveProfile, "$positiveProfile\DevToolsActivePort", "$positiveProfile\settings.json",
  "$positiveProfile\logs", "$positiveProfile\logs\karaoke-studio.log",
  "$profile\DevToolsActivePort", "$profile\settings.json", "$profile\logs", "$profile\logs\karaoke-studio.log",
  "$RuntimeRoot\stdout.log", "$RuntimeRoot\stderr.log", "$RuntimeRoot\restart-stdout.log", "$RuntimeRoot\restart-stderr.log")
foreach ($path in $paths) { Assert-QaPath $path }
foreach ($ownedProfile in @($profile, $positiveProfile)) {
  foreach ($suffix in @('owned-network-output', 'owned-network-output\temp', 'owned-network-output\session-data',
    'owned-network-output\session-data\Cache', 'owned-network-output\crash-dumps', 'owned-network-output\native-collector')) {
    Assert-QaPath (Join-Path $ownedProfile $suffix)
  }
}
if (Test-Path -LiteralPath $RuntimeRoot) { throw 'MSIX observation directory already exists.' }
New-Item -ItemType Directory -Path $RuntimeRoot, $profile | Out-Null
$pkg = Get-Content package.json -Raw | ConvertFrom-ReleaseJson
$provenance = Get-Content (Join-Path $CandidatePath 'provenance.json') -Raw | ConvertFrom-ReleaseJson
$script:acceptanceProfile = 'strict-native-v1'
$script:storeFunctional = $false
if (!$diagnosticOnly) {
  $contractScript = @'
import { readFile } from 'node:fs/promises';
import { validateApproval } from './scripts/release-artifact-verification.mjs';
import { assertAcceptanceProfileBinding } from './scripts/release-target-policy.mjs';
const p = JSON.parse(await readFile(process.argv[1], 'utf8'));
const a = await validateApproval(process.cwd(), p.approval.path, { expectedHead: p.source.approvalCommit, expectedTarget: p.target });
if(a.sha256 !== p.approval.sha256 || a.targetCommit !== p.source.head) throw Error('Runtime approval identity differs.');
console.log(assertAcceptanceProfileBinding(a.approval, p, 'provenance'));
'@
  $selectedProfile = @(& node --input-type=module -e $contractScript (Join-Path $CandidatePath 'provenance.json'))
  if ($LASTEXITCODE -ne 0 -or $selectedProfile.Count -ne 1 -or
      $selectedProfile[0] -cnotin @('strict-native-v1','store-functional-v1')) { throw 'Canonical runtime acceptance contract validation failed.' }
  $script:acceptanceProfile = $selectedProfile[0]
  $script:storeFunctional = $script:acceptanceProfile -ceq 'store-functional-v1'
}
function Add-StoreContract($Value) {
  if ($script:storeFunctional) {
    if ($env:GITHUB_RUN_ID -cnotmatch '\A[1-9][0-9]*\z' -or
        $env:GITHUB_RUN_ATTEMPT -cnotmatch '\A[1-9][0-9]*\z') { throw 'Runtime run identity missing.' }
    $Value.schemaVersion = 2; $Value.acceptanceProfile = $script:acceptanceProfile
    $Value.runId = $env:GITHUB_RUN_ID; $Value.runAttempt = $env:GITHUB_RUN_ATTEMPT
  }
}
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
    sourceApprovalCommit = $provenance.source.approvalCommit
    sourceApprovalSha256 = $provenance.approval.sha256; provenanceSha256 = (Get-FileHash (Join-Path $CandidatePath 'provenance.json')).Hash.ToLowerInvariant() }
  checks = [ordered]@{}; observations = [ordered]@{}; errors = @()
  limitations = @('Isolated explicit QA profiles prove separation/retention, not default-profile migration.',
    'Screenshots and DOM are measured; independent Tank review remains required.',
    'Development certificate is trusted only on this disposable VM; no public trusted-signature or Store-certification claim.')
}
$evidence.observations.ownedOutputQaRoot = Join-Path $pwd 'qa'
Add-StoreContract $evidence
if ($script:storeFunctional) { Add-StoreContract $evidence.binding }
if ($script:storeFunctional) {
  $evidence.functionalEvidenceStatus = 'unexecuted'
  $evidence.checkEvidence = @{}
  foreach ($name in @('msixProductFunctional','msixMicrophoneMonitor')) { $evidence.checks[$name] = 'unexecuted' }
  $evidence.limitations += 'Real product/model/audio and hardware microphone cases require separately authorized independent raw case receipts; workflow startup/network controls do not pass them.'
}
if ($diagnosticOnly) {
  $evidence.kind = 'karaoke-owned-temp-diagnostic-only'
  $evidence.scope = 'unchanged-original-MSIX-and-fresh-approved-collector;NOT-installed-acceptance'
  $evidence.status = 'diagnostic-incomplete'
  $evidence.dualSource = $diagnosticBinding
  $evidence.ownershipAcceptance = 'unresolved'
  $evidence.productReadiness = 'not-verified'
  $evidence.cleanupProcessOwnersCleared = $false
}
$evidence.observations.ownedTempAppStops = @()
$script:ownedTempCollector = $null
function Measure-Case($Name, [scriptblock]$Body) {
  $evidence.checks[$Name] = 'failed'; & $Body; $evidence.checks[$Name] = 'measured'
}
function Automation([string]$PipeName, [string]$Action, $Value = $null) {
  $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', ($PipeName -split '\\')[-1], [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
  try {
    $pipe.Connect(3000)
    $writer = [IO.StreamWriter]::new($pipe); $writer.AutoFlush = $true
    $writer.WriteLine((@{ action = $Action; value = $Value } | ConvertTo-Json -Depth 10 -Compress))
    $task = [IO.StreamReader]::new($pipe).ReadToEndAsync()
    if (!$task.Wait(10000)) { throw 'Private automation observation timed out.' }
    $answer = $task.Result | ConvertFrom-ReleaseJson
    if (!$answer.ok) { throw $answer.error }
    return $answer.result
  } finally { $pipe.Dispose() }
}
function Stop-App {
  if ($script:app) {
    $scope = $script:appScope
    $stop = @{ pid = $script:app.Id; startTicks = $script:appStart; profile = $scope.profile; outputRoot = $scope.outputRoot
      startedAt = [DateTime]::UtcNow.ToString('o'); observedLifetimesExited = $false
      error = $null
      wholeTreeExitVerified = $false; tempEmpty = $false; rootExitConfirmed = $false; terminationErrors = @()
      childExits = @(); childWitnessErrors = @()
      limitations = @('Only exact children witnessed in request-bound diagnostics are checked; no complete tree/creator proof.',
        'Collector root termination is checked separately; compiler subprocess/whole-tree cleanup is not verified.') }
    $evidence.observations.ownedTempAppStops += @($stop)
    try {
      if (!$scope -or $scope.pid -ne $stop.pid -or $scope.startTicks -ne $stop.startTicks -or
          $scope.outputRoot -cne (Join-Path $scope.profile 'owned-network-output')) { throw 'Retained app lifetime/scope binding missing or changed.' }
      for ($retry = 0; $retry -lt 2 -and !$stop.rootExitConfirmed; $retry++) {
        try {
          if (!$script:app.HasExited) {
            if ($script:app.Id -ne $stop.pid -or
                $script:app.StartTime.ToUniversalTime().Ticks -ne $script:appStart) { throw 'Owned process identity changed.' }
            $script:app.Kill($true)
            if (!$script:app.WaitForExit(5000)) { throw 'Owned packaged app did not stop.' }
          }
          $stop.rootExitConfirmed = $script:app.HasExited
          if ($stop.rootExitConfirmed) { $stop.rootExitConfirmedAt = [DateTime]::UtcNow.ToString('o') }
        } catch { $stop.terminationErrors += $_.ToString() }
      }
      if (!$stop.rootExitConfirmed) { throw 'Owned packaged app exit unconfirmed; exact owner retained for cleanup retry.' }
      $knownChildren = @{}
      foreach ($attempt in @($evidence.observations.offline.packagedProbeAttempts)) {
        if ($attempt.expected.pid -ne $scope.pid -or $attempt.expected.startTicks -ne $scope.startTicks -or
            $attempt.expected.profile -cne $scope.profile -or $attempt.expected.outputRoot -cne $scope.outputRoot -or
            $attempt.expected.qaRoot -cne $scope.qaRoot -or $attempt.expected.program -cne $scope.program -or
            $attempt.expected.packageFullName -cne $scope.packageFullName) { continue }
        foreach ($observation in @($attempt.nativeBefore, $attempt.nativeAfter) +
            @($attempt.nativeCheckpoints | ForEach-Object { $_.native })) {
          if (!$observation) { continue }
          Read-OwnedTempObservation $observation $attempt.expected
          if (!$observation.diagnosticRequestBound) {
            $stop.childWitnessErrors += 'A matching native diagnostic could not bind its witnessed process rows.'
            continue
          }
          foreach ($child in @($observation.diagnosticResult.processes | Where-Object { $_.pid -ne $scope.pid })) {
            $key = "$($child.pid):$($child.startTicks)"
            if ($knownChildren.Count -ge 128 -and !$knownChildren.ContainsKey($key)) { throw 'Witnessed child lifetime bound exceeded.' }
            $knownChildren[$key] = $child
          }
        }
      }
      $childDeadline = [DateTime]::UtcNow.AddSeconds(5)
      foreach ($child in $knownChildren.Values) {
        if ([DateTime]::UtcNow -gt $childDeadline) { $stop.childWitnessErrors += 'Child exit observation deadline exceeded.'; break }
        $stop.childExits += @(Measure-OwnedChildExit $child)
      }
      $stop.observedLifetimesExited = !$stop.childWitnessErrors.Count -and
        !@($stop.childExits | Where-Object { !$_.exactLifetimeAbsent }).Count
      $expected = @{ nonce = [guid]::NewGuid().ToString(); pid = $scope.pid; startTicks = $scope.startTicks; profile = $scope.profile
        outputRoot = $scope.outputRoot; qaRoot = $scope.qaRoot; program = $scope.program
        packageFullName = $scope.packageFullName; mode = 'post-stop-files'; rootExitConfirmed = $true }
      Add-StoreContract $expected
      $stop.nativeFiles = Invoke-OwnedTempCensus $expected
      if ($stop.nativeFiles.exitConfirmed -cne $true) { throw 'Post-stop file collector exit unconfirmed; exact collector owner retained.' }
      if ($stop.nativeFiles.error -or !$stop.nativeFiles.diagnosticRequestBound -or
          $stop.nativeFiles.diagnosticResult.complete -cne $true) { throw 'Post-stop native file census incomplete; raw evidence retained.' }
      $stop.files = @($stop.nativeFiles.diagnosticResult.files)
      $stop.tempEmpty = $stop.files.Count -eq 0
      if (!$stop.observedLifetimesExited) {
        throw 'Previously witnessed child exit is unresolved; correct-scope native census retained without cleanup claim.'
      }
      if (!$stop.tempEmpty) { throw 'Temporary entries remain after exact owned app/observed-child exit; no files deleted.' }
    } catch {
      $stop.error = $_.ToString()
      throw
    } finally {
      $stop.completedAt = [DateTime]::UtcNow.ToString('o')
      $stop.ownerRetained = !$stop.rootExitConfirmed -or !$stop.observedLifetimesExited -or !$stop.tempEmpty -or !!$stop.error
      if (!$stop.ownerRetained) { $script:app.Dispose(); $script:app = $null; $script:appScope = $null }
    }
  }
}
function Start-App([switch]$Restart) {
  if ($script:app -or $script:ownedTempCollector) { throw 'Previous exact process owner still requires cleanup.' }
  $env:KARAOKE_AUTOMATION_PIPE = $msixPipe
  $env:KARAOKE_NETWORK_PROBE_CAPABILITY = ([guid]::NewGuid().ToString('N') + [guid]::NewGuid().ToString('N'))
  $qaRoot = Join-Path $pwd 'qa'
  $outputRoot = Join-Path $profile 'owned-network-output'
  $script:appScope = @{ profile = $profile; outputRoot = $outputRoot; qaRoot = $qaRoot
    program = $installedExecutable; packageFullName = $script:installed.PackageFullName; pid = $null; startTicks = $null }
  $arguments = "--user-data-dir=`"$profile`" --enable-private-automation --enable-owned-network-probe --owned-network-probe-capability=$env:KARAOKE_NETWORK_PROBE_CAPABILITY --owned-network-probe-package=$($script:installed.PackageFullName) --owned-network-probe-qa-root=`"$qaRoot`" --owned-network-probe-output-root=`"$outputRoot`" --remote-debugging-address=127.0.0.1 --remote-debugging-port=0"
  $activation = "$($script:installed.PackageFamilyName)!$($pkg.build.appx.applicationId)"
  $script:app = [PackageIdentity]::Activate($activation, $arguments)
  $null = $script:app.Handle
  $script:appStart = $script:app.StartTime.ToUniversalTime().Ticks.ToString()
  $script:appScope.pid = $script:app.Id
  $script:appScope.startTicks = $script:appStart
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
  if ($script:app.Path -ine $installedExecutable) { throw 'Activated app image differs from the installed executable.' }
  $script:appScope.program = $script:app.Path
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
    return @{ dom = ($dom | ConvertFrom-ReleaseJson); sha256 = (Get-FileHash $Output).Hash.ToLowerInvariant()
      bytes = (Get-Item $Output).Length; width = $bitmap.Width; height = $bitmap.Height; sampledColors = $colors.Count }
  } finally { $bitmap.Dispose() }
}
function ConvertTo-TypedIsolationValue($Value) {
  if ($null -eq $Value) { return @{ type = $null; value = $null } }
  $result = [ordered]@{ type = $Value.GetType().FullName; value = $Value }
  if ($Value -is [array]) {
    $result.value = @($Value | ForEach-Object { ConvertTo-TypedIsolationValue $_ })
    $result.count = $Value.Count
  } elseif ($Value -is [Enum]) {
    $result.value = $Value.ToString()
    $result.numericValue = $Value.ToString('d')
  }
  return $result
}
function ConvertTo-IsolationText($Value) {
  if ($null -ne $Value) { return $Value.ToString() }
}
function Test-IsolationMember($Value, [string]$Name) {
  if ($Value -is [Collections.IDictionary]) { return $Value.Contains($Name) }
  return $null -ne $Value.PSObject.Properties[$Name]
}
function Assert-IsolationPackageIntent($Target) {
  if ($Target.program -isnot [string] -or !$Target.program -or $Target.service -isnot [string] -or !$Target.service) {
    throw 'Missing exact scalar program/service request scope.'
  }
  if (!(Test-IsolationMember $Target 'packageIntent') -or !(Test-IsolationMember $Target 'package')) {
    throw 'Missing explicit isolation Package request intent/value.'
  }
  if ($Target.packageIntent -isnot [string]) { throw 'Isolation Package intent must be a scalar string.' }
  if ($Target.packageIntent -ceq 'omitted') {
    if ($null -ne $Target.package) { throw 'Omitted Package intent must have a null request value, not a wildcard.' }
    if ($Target.program -cnotmatch '\A[A-Za-z]:\\') {
      throw 'Omitted Package intent requires an exact executable scope.'
    }
  } elseif ($Target.packageIntent -ceq 'sid') {
    if ($Target.package -isnot [string] -or $Target.package -cnotmatch '\AS-1-15-2-(?:[0-9]+-){6}[0-9]+\z') {
      throw 'Requested Package intent requires an exact application SID.'
    }
  } else { throw 'Unknown isolation Package request intent.' }
}
function Get-IsolationExpected($Target, [string]$Group) {
  Assert-IsolationPackageIntent $Target
  if ($Target.name -isnot [string] -or !$Target.name -or !$Group) { throw 'Missing exact isolation rule ownership.' }
  return [ordered]@{ name = $Target.name; group = $Group; enabled = $(if ($Target.phase -ceq 'package-contract') { 'False' } else { 'True' }); direction = 'Outbound'
    action = 'Block'; profile = 'Any'; program = $Target.program; service = $Target.service; package = $Target.package
    packageIntent = $Target.packageIntent; packagePresent = $true; packageCimType = 'String'
    packageClrType = $(if ($Target.packageIntent -ceq 'sid') { 'System.String' } else { $null })
    protocol = 'Any'; localPort = @('Any'); remotePort = @('Any'); localAddress = @('Any'); remoteAddress = @('Any') }
}
function Get-IsolationDifferences($Expected, $Actual, [switch]$Cleanup) {
  Assert-IsolationPackageIntent $Expected
  foreach ($field in $Expected.Keys) {
    # Keep native comparisons, but never let an empty/mixed array stand in for a scalar scope.
    if ($Cleanup -and $field -ceq 'enabled') { continue }
    if (!(Test-IsolationMember $Actual $field)) { $field; continue }
    $wanted = $Expected[$field]; $found = $Actual[$field]
    $differs = if ($field -cin @('program', 'service', 'package', 'packageIntent', 'packagePresent', 'packageCimType', 'packageClrType') -and $found -is [array]) { $true }
      elseif ($field -ceq 'packagePresent' -and $found -isnot [bool]) { $true }
      elseif ($field -cin @('packageIntent', 'packageCimType') -and $found -isnot [string]) { $true }
      elseif ($field -cin @('program', 'service')) { $found -ine $wanted }
      elseif ($field -cin @('localPort', 'remotePort', 'localAddress', 'remoteAddress')) {
        ($found -join ',') -cne ($wanted -join ',')
      } else { $found -cne $wanted }
    if ($differs) { $field }
  }
  if ($Expected.program -ceq 'Any' -and $Expected.service -ceq 'Any' -and $Expected.packageIntent -cne 'sid') {
    'unscopedTarget'
  }
}
function Get-TypedIsolationRow($Row, [string[]]$Fields) {
  $properties = [ordered]@{}
  $cimTypes = [ordered]@{}
  foreach ($field in $Fields) {
    $property = $Row.PSObject.Properties[$field]
    $properties[$field] = @{ present = ($null -ne $property); actual = (ConvertTo-TypedIsolationValue $property.Value) }
    if ($Row -is [Microsoft.Management.Infrastructure.CimInstance]) {
      $cimProperty = $Row.CimInstanceProperties[$field]
      $cimTypes[$field] = if ($cimProperty) { $cimProperty.CimType.ToString() } else { $null }
    }
  }
  return @{ type = $Row.GetType().FullName; typeNames = @($Row.PSObject.TypeNames)
    properties = $properties; cimPropertyTypes = $cimTypes }
}
function Write-IsolationDiagnostic([string]$Path, $Record) {
  $bytes = [Text.UTF8Encoding]::new($false).GetBytes(($Record | ConvertTo-Json -Depth 30 -Compress) + "`n")
  $stream = [IO.FileStream]::new($Path, [IO.FileMode]::Append, [IO.FileAccess]::Write, [IO.FileShare]::Read)
  try { $stream.Write($bytes, 0, $bytes.Length); $stream.Flush($true) }
  finally { $stream.Dispose() }
}
function Read-IsolationRule($Target, [string]$Group, [string]$PolicyStore, [string]$DiagnosticPath,
    [string]$Token, [switch]$Cleanup, [ref]$RuleRows) {
  try { $expected = Get-IsolationExpected $Target $Group }
  catch {
    Write-IsolationDiagnostic $DiagnosticPath @{ schemaVersion = 1; token = $Token; pid = $PID
      at = [DateTime]::UtcNow.ToString('o'); stage = 'package-request-refusal'; name = $Target.name
      packageIntent = (ConvertTo-TypedIsolationValue $Target.packageIntent); package = (ConvertTo-TypedIsolationValue $Target.package)
      intentPresent = (Test-IsolationMember $Target 'packageIntent'); valuePresent = (Test-IsolationMember $Target 'package')
      error = $_.ToString() }
    throw
  }
  $typedExpected = [ordered]@{}
  foreach ($field in $expected.Keys) { $typedExpected[$field] = ConvertTo-TypedIsolationValue $expected[$field] }
  $record = [ordered]@{ schemaVersion = 1; token = $Token; at = [DateTime]::UtcNow.ToString('o')
    pid = $PID; policyStore = $PolicyStore; stage = $(if ($Cleanup) { 'owned-cleanup' } elseif ($Target.phase -ceq 'package-contract') { 'package-scope-roundtrip' } else { 'effective-assertion' })
    name = $Target.name; packageIntent = $Target.packageIntent; expected = $typedExpected; actual = [ordered]@{}; readErrors = @(); differingFields = @() }
  if ($Target.phase -ceq 'package-contract') {
    $record.creation = @{ enabled = 'False'; policyStore = 'PersistentStore'
      powerShellVersion = $PSVersionTable.PSVersion.ToString()
      packageParameter = $(if ($Target.packageIntent -ceq 'omitted') { 'omitted' } else { 'explicit-SID' })
      packageArgument = $Target.package }
  }
  $rows = @()
  try { $rows = @(Get-NetFirewallRule -PolicyStore $PolicyStore -Name $Target.name -ErrorAction Stop) }
  catch { $record.readErrors += @{ field = 'rule'; error = $_.ToString(); errorType = $_.Exception.GetType().FullName
      hresult = $_.Exception.HResult; errorId = $_.FullyQualifiedErrorId } }
  $record.actual.rule = @{ count = $rows.Count; rows = @($rows | ForEach-Object {
    Get-TypedIsolationRow $_ @('Name', 'Group', 'Enabled', 'Direction', 'Action', 'Profile', 'PolicyStoreSource', 'PolicyStoreSourceType')
  }) }
  $sets = @{ application = @(); service = @(); port = @(); address = @() }
  $commands = @{ application = 'Get-NetFirewallApplicationFilter'; service = 'Get-NetFirewallServiceFilter'
    port = 'Get-NetFirewallPortFilter'; address = 'Get-NetFirewallAddressFilter' }
  $fields = @{ application = @('Program', 'Package'); service = @('Service'); port = @('Protocol', 'LocalPort', 'RemotePort')
    address = @('LocalAddress', 'RemoteAddress') }
  foreach ($kind in @('application', 'service', 'port', 'address')) {
    foreach ($row in $rows) {
      try { $sets[$kind] += @($row | & $commands[$kind] -ErrorAction Stop) }
      catch { $record.readErrors += @{ field = $kind; error = $_.ToString(); errorType = $_.Exception.GetType().FullName
          hresult = $_.Exception.HResult; errorId = $_.FullyQualifiedErrorId } }
    }
    $record.actual[$kind] = @{ count = $sets[$kind].Count; rows = @($sets[$kind] | ForEach-Object {
      Get-TypedIsolationRow $_ $fields[$kind]
    }) }
  }
  $actual = [ordered]@{}
  if ($rows.Count -ne 1) { $record.differingFields += 'rule.count' }
  foreach ($kind in @('application', 'service', 'port', 'address')) {
    if ($sets[$kind].Count -ne 1) { $record.differingFields += "$kind.count" }
  }
  if (!$record.readErrors.Count -and !$record.differingFields.Count) {
    $r = $rows[0]; $a = $sets.application[0]; $s = $sets.service[0]; $p = $sets.port[0]; $n = $sets.address[0]
    $packageRow = $record.actual.application.rows[0]
    $actual = [ordered]@{ name = $r.Name; group = $r.Group; enabled = (ConvertTo-IsolationText $r.Enabled)
      direction = (ConvertTo-IsolationText $r.Direction); action = (ConvertTo-IsolationText $r.Action); profile = (ConvertTo-IsolationText $r.Profile)
      program = $a.Program; package = $a.Package; service = $s.Service; protocol = (ConvertTo-IsolationText $p.Protocol)
      packageIntent = $Target.packageIntent; packagePresent = $packageRow.properties.Package.present
      packageCimType = $packageRow.cimPropertyTypes.Package; packageClrType = $packageRow.properties.Package.actual.type
      filterCounts = @{ rule = $rows.Count; application = $sets.application.Count; service = $sets.service.Count
        port = $sets.port.Count; address = $sets.address.Count }
      localPort = @($p.LocalPort); remotePort = @($p.RemotePort); localAddress = @($n.LocalAddress); remoteAddress = @($n.RemoteAddress) }
    $record.differingFields = @(Get-IsolationDifferences $expected $actual)
    if (!$packageRow.properties.Package.present) { $record.differingFields += 'application.Package.present' }
    if ($packageRow.cimPropertyTypes.Package -cne 'String') { $record.differingFields += 'application.Package.cimType' }
    if ($null -ne $a.Package -and $a.Package -isnot [string]) { $record.differingFields += 'application.Package.clrType' }
  }
  $record.comparison = @{ enabledChecked = !$Cleanup; programAndServiceCaseInsensitive = $true; normalization = 'none'
    assertedDifferingFields = @((Get-IsolationDifferences $expected $actual -Cleanup:$Cleanup)
      $record.differingFields | Where-Object { $_ -like 'application.Package.*' }) }
  Write-IsolationDiagnostic $DiagnosticPath $record
  if ($record.readErrors.Count -or @($record.differingFields | Where-Object { $_ -like '*.count' -or $_ -like 'application.Package.*' }).Count) {
    throw "Isolation rule/filter read incomplete: $($Target.name); fields=$($record.differingFields -join ','); errors=$($record.readErrors.Count)"
  }
  if ($RuleRows) { $RuleRows.Value = $rows }
  return $actual
}
function Read-ScopedRule([string]$Name) {
  $target = @($isolation.targets | Where-Object { $_.name -ceq $Name })
  if ($target.Count -ne 1) { throw "Missing/ambiguous owned isolation target: $Name" }
  return Read-IsolationRule $target[0] $isolation.group ActiveStore $isolation.diagnostics $isolation.token
}
function Assert-ScopedRule($Target, $Actual, [string]$Group = $isolation.group, [switch]$Cleanup) {
  $differences = @(Get-IsolationDifferences (Get-IsolationExpected $Target $Group) $Actual -Cleanup:$Cleanup)
  if ($differences.Count) {
    throw "Isolation filter differs from its exact target: $($Target.name); fields=$($differences -join ',')"
  }
}
function Read-IsolationPresence($Target, [string]$Group, [string]$Store, [string]$Path, [string]$Token, [string]$Stage) {
  Assert-IsolationPackageIntent $Target
  if ($Target.name -isnot [string] -or !$Target.name -or !$Group -or $Token -cne $Group -or
      !$Target.name.StartsWith("$Group-", [StringComparison]::Ordinal)) { throw 'Isolation presence ownership differs.' }
  $record = @{ schemaVersion = 1; token = $Token; pid = $PID; at = [DateTime]::UtcNow.ToString('o')
    stage = $Stage; name = $Target.name; group = $Group; packageIntent = $Target.packageIntent
    policyStore = $Store; count = $null; rows = @(); readErrors = @() }
  try {
    # A successful whole-store read distinguishes absence from a suppressed query failure.
    $inventory = @(Get-NetFirewallRule -PolicyStore $Store -ErrorAction Stop)
    if (@($inventory | Where-Object { !(Test-IsolationMember $_ 'Name') -or $_.Name -isnot [string] -or !$_.Name }).Count) {
      throw 'Incomplete rule-name inventory cannot prove absence.'
    }
    $rows = @($inventory | Where-Object { $_.Name -ceq $Target.name })
    $record.count = $rows.Count
    $record.rows = @($rows | ForEach-Object { Get-TypedIsolationRow $_ @('Name', 'Group') })
  } catch {
    $record.readErrors += @{ error = $_.ToString(); errorType = $_.Exception.GetType().FullName }
  }
  Write-IsolationDiagnostic $Path $record
  if ($record.readErrors.Count) { throw "Isolation presence read failed: $($Target.name); store=$Store" }
  return @{ policyStore = $Store; count = $record.count }
}
function Remove-OwnedIsolationRule($Target, [string]$Group, [string]$Path, [string]$Token, [switch]$Cleanup) {
  $before = @('PersistentStore', 'ActiveStore' | ForEach-Object {
    Read-IsolationPresence $Target $Group $_ $Path $Token 'owned-removal-before'
  })
  if (@($before | Where-Object { $_.count -ne 0 }).Count) {
    if (@($before | Where-Object { $_.count -ne 1 }).Count) { throw 'Owned rule stores missing/ambiguous before removal.' }
    $rows = @()
    $persistent = Read-IsolationRule $Target $Group PersistentStore $Path $Token -Cleanup:$Cleanup -RuleRows ([ref]$rows)
    Assert-ScopedRule $Target $persistent $Group -Cleanup:$Cleanup
    $active = Read-IsolationRule $Target $Group ActiveStore $Path $Token -Cleanup:$Cleanup
    Assert-ScopedRule $Target $active $Group -Cleanup:$Cleanup
    foreach ($row in $rows) { $row | Remove-NetFirewallRule -ErrorAction Stop }
  }
  $after = @('PersistentStore', 'ActiveStore' | ForEach-Object {
    Read-IsolationPresence $Target $Group $_ $Path $Token 'owned-removal-after'
  })
  $record = @{ schemaVersion = 1; token = $Token; pid = $PID; at = [DateTime]::UtcNow.ToString('o')
    stage = 'owned-removal'; name = $Target.name; group = $Group; packageIntent = $Target.packageIntent
    package = $Target.package; before = $before; after = $after }
  Write-IsolationDiagnostic $Path $record
  if (@($after | Where-Object { $_.count -ne 0 }).Count) { throw 'Owned rule remains after removal in a policy store.' }
  return $record
}
function Assert-IsolationWatchdog {
  if (!$script:isolation) { throw 'Isolation watchdog is not armed.' }
  $watch = Get-Content -LiteralPath $isolation.state -Raw | ConvertFrom-ReleaseJson
  $age = ([DateTime]::UtcNow - ([DateTimeOffset]$watch.at).UtcDateTime).TotalSeconds
  if ($watch.token -cne $isolation.token -or $watch.status -cne 'armed' -or
      $age -gt 45 -or $age -lt -5) {
    throw 'Isolation watchdog expired/failed/stale; offline evidence is incomplete.'
  }
}
function Assert-Isolation {
  Assert-IsolationWatchdog
  if ($isolation.observeOnly -ceq $true) {
    if (!$diagnosticOnly -or $isolation.targets.Count -or $isolation.profiles.Count) { throw 'Diagnostic watchdog has mutation targets.' }
    return
  }
  if (@(Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object { $_.Enabled.ToString() -cne 'True' }).Count) {
    throw 'Effective firewall profile is disabled.'
  }
  $filters = @($isolation.targets | Where-Object { $_.created } | ForEach-Object {
    $actual = Read-ScopedRule $_.name
    Assert-ScopedRule $_ $actual
    $actual
  })
  foreach ($r in @(Get-NetFirewallRule -PolicyStore ActiveStore -Enabled True -Direction Outbound -Action Block)) {
    $a = $r | Get-NetFirewallApplicationFilter; $s = $r | Get-NetFirewallServiceFilter
    if ($a.Program -ceq 'Any' -and $s.Service -ceq 'Any' -and
        ($a.Package -isnot [string] -or $a.Package -cnotmatch '\AS-1-15-2-(?:[0-9]+-){6}[0-9]+\z')) {
      throw "Unscoped outbound block exists: $($r.Name)"
    }
  }
  return $filters
}
function Measure-ControlPlane {
  $channels = @()
  foreach ($identity in $isolation.runners) {
    $process = Get-Process -Id $identity.pid -ErrorAction Stop
    if ($process.Path -ine $identity.path -or $process.StartTime.ToUniversalTime().Ticks -ne $identity.startTicks) {
      throw 'Runner process identity changed.'
    }
    $connections = @(Get-NetTCPConnection -OwningProcess $identity.pid -State Established -ErrorAction SilentlyContinue |
      Where-Object { $_.RemotePort -eq 443 })
    foreach ($c in $connections) {
      $channels += @{ pid = $identity.pid; path = $identity.path; remoteAddress = $c.RemoteAddress
        remotePort = $c.RemotePort; state = $c.State.ToString() }
    }
  }
  if (!$channels.Count) { throw 'No live owned runner TLS control-plane transport.' }
  $uri = "https://api.github.com/repos/$env:GITHUB_REPOSITORY/actions/runs/$env:GITHUB_RUN_ID"
  $response = Invoke-WebRequest -Uri $uri -Headers @{ 'User-Agent' = 'karaoke-disposable-isolation' } -TimeoutSec 10
  $run = $response.Content | ConvertFrom-ReleaseJson
  if ($response.StatusCode -ne 200 -or [string]$run.id -cne $env:GITHUB_RUN_ID -or $run.status -cne 'in_progress') {
    throw 'Active GitHub control-plane request/readback failed.'
  }
  return @{ at = [DateTime]::UtcNow.ToString('o'); request = $uri; status = 200; runStatus = $run.status
    probeProgram = (Get-Process -Id $PID).Path; runnerTransports = $channels }
}
function Probe-InstallHost([string]$Address) {
  $hostPath = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
  if ($Address -cnotmatch '\A[0-9.]+\z') { throw 'Expected pinned IPv4 probe destination.' }
  $command = @'
$ErrorActionPreference='Stop'
$client=[Net.Sockets.TcpClient]::new([Net.Sockets.AddressFamily]::InterNetwork)
$result=[ordered]@{pid=$PID;program=(Get-Process -Id $PID).Path;address='__ADDRESS__';port=443;connected=$false;socketError=$null;nativeErrorCode=$null}
$result.startTicks=(Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks.ToString()
$result.powerShellVersion=$PSVersionTable.PSVersion.ToString()
$result.programSha256=(Get-FileHash -LiteralPath $result.program).Hash.ToLowerInvariant()
try {
  $task=$client.ConnectAsync([Net.IPAddress]::Parse($result.address),443)
  if(!$task.Wait(8000)){throw 'Exact install-host probe timed out'}
  $result.connected=$client.Connected
} catch {
  $probeException=$_.Exception
  while($probeException.InnerException){$probeException=$probeException.InnerException}
  if($probeException -isnot [Net.Sockets.SocketException]){throw}
  $result.socketError=$probeException.SocketErrorCode.ToString()
  $result.nativeErrorCode=$probeException.NativeErrorCode
} finally {$client.Dispose()}
$result.measuredAt=[DateTime]::UtcNow.ToString('o')
$result | ConvertTo-Json -Compress
'@
  $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command.Replace('__ADDRESS__', $Address)))
  $answer = & $hostPath -NoLogo -NoProfile -NonInteractive -EncodedCommand $encoded
  if ($LASTEXITCODE -ne 0) { throw 'Exact install-host network probe failed/incomplete.' }
  $result = $answer | ConvertFrom-ReleaseJson
  if ($result.program -ine $hostPath -or $result.powerShellVersion -cnotmatch '\A5\.1\.' -or
      $result.address -cne $Address -or $result.port -ne 443 -or
      $result.connected -isnot [bool] -or !$result.pid -or !$result.startTicks -or
      $result.programSha256 -cne (Get-FileHash $hostPath).Hash.ToLowerInvariant()) { throw 'Install-host probe binding failed.' }
  return $result
}
function New-OwnedTempRawCapture($Reader, [int]$Limit) {
  $capture = @{ reader = $Reader; buffer = [char[]]::new(4096); text = [Text.StringBuilder]::new()
    limit = $Limit; budgetBytes = 0; truncated = $false; eof = $false; error = $null; pending = $null }
  $capture.pending = $Reader.ReadAsync($capture.buffer, 0, $capture.buffer.Length)
  return $capture
}
function Read-OwnedTempRawCapture($Capture) {
  if (!$Capture) { return }
  for ($read = 0; $read -lt 16 -and !$Capture.eof -and !$Capture.error -and $Capture.pending.IsCompleted; $read++) {
    try {
      $count = $Capture.pending.GetAwaiter().GetResult()
      if (!$count) { $Capture.eof = $true; break }
      # UTF-8 budgeting is conservative if a surrogate pair straddles reads.
      $bytes = [Text.Encoding]::UTF8.GetByteCount($Capture.buffer, 0, $count)
      $keep = if ($Capture.budgetBytes + $bytes -le $Capture.limit) { $count } else {
        [Math]::Min($count, [Math]::Max(0, [int][Math]::Floor(($Capture.limit - $Capture.budgetBytes) / 3)))
      }
      if ($keep -gt 0) { $null = $Capture.text.Append($Capture.buffer, 0, $keep) }
      $Capture.budgetBytes += $bytes
      if ($keep -lt $count) { $Capture.truncated = $true }
      $Capture.pending = $Capture.reader.ReadAsync($Capture.buffer, 0, $Capture.buffer.Length)
    } catch { $Capture.error = $_.ToString() }
  }
}
function Wait-OwnedTempRawCapture($Stdout, $Stderr, [int]$Milliseconds = 10) {
  $tasks = @($Stdout, $Stderr | Where-Object { $_ -and !$_.eof -and !$_.error } |
    ForEach-Object { $_.pending })
  if ($tasks.Count) { $null = [Threading.Tasks.Task]::WaitAny([Threading.Tasks.Task[]]$tasks, $Milliseconds) }
  else { Start-Sleep -Milliseconds $Milliseconds }
}
function Receive-OwnedTempCollector($Owner, [int]$TimeoutMilliseconds = 20000) {
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($clock.ElapsedMilliseconds -lt $TimeoutMilliseconds) {
    Read-OwnedTempRawCapture $Owner.stdout
    Read-OwnedTempRawCapture $Owner.stderr
    if ($Owner.stdout.truncated -or $Owner.stderr.truncated -or $Owner.stdout.error -or $Owner.stderr.error) {
      throw 'Native census transport byte limit/read failure; exact owner termination required.'
    }
    if ($Owner.process.HasExited -and $Owner.stdout.eof -and $Owner.stderr.eof) { return }
    Wait-OwnedTempRawCapture $Owner.stdout $Owner.stderr
  }
  throw 'Native census timed out; ownership remains unknown.'
}
function Stop-OwnedTempCollector {
  $owner = $script:ownedTempCollector
  if (!$owner) { return }
  $observation = $owner.observation
  $termination = @{ startedAt = [DateTime]::UtcNow.ToString('o'); errors = @()
    exitConfirmed = $false; killRequests = 0; wholeTreeExitVerified = $false }
  $observation.terminationAttempts += @($termination)
  $observation.termination = $termination
  for ($retry = 0; $retry -lt 2 -and !$termination.exitConfirmed; $retry++) {
    try {
      $null = $owner.process.Handle
      if (!$owner.process.HasExited) {
        if ($null -eq $owner.pid) { $owner.pid = $owner.process.Id }
        if ($null -eq $owner.startTicks) { $owner.startTicks = $owner.process.StartTime.ToUniversalTime().Ticks.ToString() }
        if ($owner.process.Id -ne $owner.pid -or
            $owner.process.StartTime.ToUniversalTime().Ticks.ToString() -cne $owner.startTicks) { throw 'Collector lifetime changed; termination refused.' }
        $termination.killRequests++
        $owner.process.Kill()
        if (!$owner.process.WaitForExit(2500)) { throw 'Exact collector termination wait failed.' }
      }
      $termination.exitConfirmed = $owner.process.HasExited
    } catch { $termination.errors += $_.ToString() }
    Read-OwnedTempRawCapture $owner.stdout
    Read-OwnedTempRawCapture $owner.stderr
  }
  $observation.collector = @{ pid = $owner.pid; startTicks = $owner.startTicks; program = $owner.program
    programSha256 = $owner.programSha256 }
  # Capture pending partial chunks even when the process cannot be stopped.
  for ($drain = 0; $drain -lt 100; $drain++) {
    Read-OwnedTempRawCapture $owner.stdout
    Read-OwnedTempRawCapture $owner.stderr
    if (!$termination.exitConfirmed -or
        ((!$owner.stdout -or $owner.stdout.eof -or $owner.stdout.error) -and
         (!$owner.stderr -or $owner.stderr.eof -or $owner.stderr.error))) { break }
    Wait-OwnedTempRawCapture $owner.stdout $owner.stderr
  }
  foreach ($stream in @('stdout', 'stderr')) {
    $capture = $owner[$stream]
    if ($capture) {
      $observation[$stream] = $capture.text.ToString()
      $observation["${stream}Capture"] = @{ eof = $capture.eof; truncated = $capture.truncated; error = $capture.error
        bytes = [Text.Encoding]::UTF8.GetByteCount($observation[$stream]); limit = $capture.limit }
    }
  }
  $observation.exitConfirmed = $termination.exitConfirmed
  $termination.ownerRetained = !$termination.exitConfirmed
  $termination.completedAt = [DateTime]::UtcNow.ToString('o')
  if ($termination.exitConfirmed) {
    $observation.exitCode = $owner.process.ExitCode
    $owner.process.Dispose()
    $script:ownedTempCollector = $null
  }
}
function Read-OwnedTempObjectNameMeasurement($Native, $Row) {
  function Test-ObjectNameUInt($Value) {
    return (($Value -is [int] -or $Value -is [long]) -and $Value -ge 0 -and $Value -le [uint32]::MaxValue)
  }
  foreach ($field in @('fileId', 'identityRaw', 'alternateIdentity', 'standardFile', 'error', 'parentStartTicks')) {
    if (!$Row.PSObject.Properties[$field]) { throw 'Native namespace measurement: missing descriptor field.' }
  }
  if ($Native.classificationPolicy -cne 'file-id-device-or-directory-namespace-measurement-v3' -or
      $Native.fileObjectTypeVerified -isnot [bool] -or !$Native.fileObjectTypeVerified -or
      !(Test-ObjectNameUInt $Native.fileObjectTypeIndex) -or $Native.fileObjectTypeIndex -le 0 -or
      $Native.fileObjectTypeIndex -gt 65535 -or !(Test-ObjectNameUInt $Row.objectTypeIndex) -or
      $Row.objectTypeIndex -cne $Native.fileObjectTypeIndex -or !(Test-ObjectNameUInt $Row.fileType) -or $Row.fileType -cne 0 -or
      !(Test-ObjectNameUInt $Row.win32Error) -or $Row.win32Error -cne 0 -or
      !(Test-ObjectNameUInt $Row.getFileTypeWin32Error) -or $Row.getFileTypeWin32Error -cne 0 -or
      $Row.identityQuerySucceeded -isnot [bool] -or $Row.identityQuerySucceeded -or
      $null -ne $Row.fileId -or $null -ne $Row.identityRaw -or
      ($Row.identityWin32Error -isnot [int] -and $Row.identityWin32Error -isnot [long]) -or
      $Row.identityWin32Error -lt [int]::MinValue -or $Row.identityWin32Error -gt [int]::MaxValue -or
      $Row.identityError -isnot [string] -or !$Row.identityError.Length -or
      $null -ne $Row.alternateIdentity -or $null -ne $Row.standardFile -or
      !(Test-ObjectNameUInt $Row.deviceCharacteristics) -or !(Test-ObjectNameUInt $Row.pid) -or $Row.pid -le 0 -or
      !(Test-ObjectNameUInt $Row.parentPid) -or !(Test-ObjectNameUInt $Row.observedParentPid) -or
      !(Test-ObjectNameUInt $Row.grantedAccess) -or !(Test-ObjectNameUInt $Row.attributes) -or
      $Row.handleValue -isnot [string] -or $Row.handleValue -cnotmatch '\A[0-9a-f]{1,16}\z' -or
      [Convert]::ToUInt64($Row.handleValue, 16) -eq 0 -or
      !(Test-ObjectNameUInt $Row.deviceType) -or $Row.deviceType -cne 0x22 -or
      $Row.deviceCallStatus -isnot [string] -or $Row.deviceCallStatus -cnotin @('00000000', '00000103') -or
      $Row.deviceIoStatus -isnot [string] -or $Row.deviceIoStatus -cne '00000000' -or $Row.deviceReturnedBytes -isnot [string] -or
      $Row.deviceReturnedBytes -cne '8' -or $Row.deviceRequestRetained -isnot [bool] -or
      $Row.deviceRequestRetained -or $null -ne $Row.error -or $Row.outcome -cne 'unknown-file-type' -or
      $Row.operation -cne 'NtQueryObject(ObjectNameInformation=1)' -or $Row.startTicks -isnot [string] -or
      $Row.startTicks -cnotmatch '\A[0-9]{1,19}\z' -or [decimal]$Row.startTicks -le 0 -or
      $Native.processes -isnot [array] -or
      !@($Native.processes | Where-Object {
        (Test-ObjectNameUInt $_.pid) -and (Test-ObjectNameUInt $_.parentPid) -and
        (Test-ObjectNameUInt $_.observedParentPid) -and $_.startTicks -is [string] -and
        $_.pid -ceq $Row.pid -and $_.parentPid -ceq $Row.parentPid -and
        $_.observedParentPid -ceq $Row.observedParentPid -and $_.startTicks -ceq $Row.startTicks
      }).Count) { throw 'Native namespace measurement: same-snapshot held owner/device binding differs.' }
  if (($Row.parentPid -eq 0 -and $null -ne $Row.parentStartTicks) -or
      ($Row.parentPid -ne 0 -and ($Row.parentStartTicks -isnot [string] -or !@($Native.processes | Where-Object {
        (Test-ObjectNameUInt $_.pid) -and $_.pid -ceq $Row.parentPid -and $_.startTicks -ceq $Row.parentStartTicks -and
        $_.startTicks -is [string] -and $_.startTicks -cmatch '\A[0-9]{1,19}\z' -and
        [decimal]$_.startTicks -gt 0 -and [decimal]$_.startTicks -lt [decimal]$Row.startTicks
      }).Count))) { throw 'Native namespace measurement: parent creation binding differs.' }
  foreach ($value in @($Native.startedAt, $Native.completedAt, $Row.beforeChainValidatedAt,
      $Row.afterChainValidatedAt, $Row.classificationChainValidatedAt)) {
    if ($value -isnot [string]) { throw 'Native namespace measurement: interval type differs.' }
    $null = [DateTimeOffset]::Parse($value)
  }
  if ([DateTimeOffset]::Parse($Row.beforeChainValidatedAt) -lt [DateTimeOffset]::Parse($Native.startedAt) -or
      [DateTimeOffset]::Parse($Row.afterChainValidatedAt) -lt [DateTimeOffset]::Parse($Row.beforeChainValidatedAt) -or
      [DateTimeOffset]::Parse($Row.classificationChainValidatedAt) -lt [DateTimeOffset]::Parse($Row.afterChainValidatedAt) -or
      [DateTimeOffset]::Parse($Row.classificationChainValidatedAt) -gt [DateTimeOffset]::Parse($Native.completedAt) -or
      $Row.objectName -isnot [array] -or !$Row.objectName.Count -or $Row.objectName.Count -gt 2) {
    throw 'Native namespace measurement: held chain interval/attempt bound differs.'
  }
  $capacity = 1024; $prior = [DateTimeOffset]::Parse($Row.afterChainValidatedAt)
  for ($i = 0; $i -lt $Row.objectName.Count; $i++) {
    $q = $Row.objectName[$i]
    if (!$q.PSObject.Properties['name'] -or !$q.PSObject.Properties['error']) {
      throw 'Native namespace measurement: missing query result field.'
    }
    if (!(Test-ObjectNameUInt $q.attempt) -or $q.attempt -cne ($i + 1) -or
        !(Test-ObjectNameUInt $q.informationClass) -or $q.informationClass -cne 1 -or
        !(Test-ObjectNameUInt $q.bufferBytes) -or $q.bufferBytes -cne $capacity -or $capacity -gt 8192 -or
        $q.bufferAddress -isnot [string] -or $q.bufferAddress -cnotmatch '\A[0-9a-f]{16}\z' -or
        $q.requestRetained -isnot [bool] -or $q.requestRetained -or
        $q.callStatus -isnot [string] -or $q.callStatus -cnotmatch '\A[0-9a-f]{8}\z' -or
        !(Test-ObjectNameUInt $q.returnLength) -or $q.raw -isnot [string] -or
        $q.raw.Length -ne ($capacity * 2) -or $q.raw -cnotmatch '\A[0-9a-f]+\z' -or
        $q.startedAt -isnot [string] -or $q.completedAt -isnot [string] -or
        [DateTimeOffset]::Parse($q.startedAt) -lt $prior -or
        [DateTimeOffset]::Parse($q.completedAt) -lt [DateTimeOffset]::Parse($q.startedAt) -or
        [DateTimeOffset]::Parse($q.completedAt) -gt [DateTimeOffset]::Parse($Row.classificationChainValidatedAt)) {
      throw 'Native namespace measurement: attempt type/status/raw/interval differs.'
    }
    $address = [Numerics.BigInteger]::Parse("0$($q.bufferAddress)", [Globalization.NumberStyles]::AllowHexSpecifier)
    if ($address -le 0 -or $address + $capacity -gt [Numerics.BigInteger]::Parse('18446744073709551615')) {
      throw 'Native namespace measurement: allocation address overflow.'
    }
    if ($q.callStatus -cne '00000000') {
      if ($null -ne $q.name -or $q.error -isnot [string] -or !$q.error.Length) {
        throw 'Native namespace measurement: failed query claims a name.'
      }
      if ($i -eq $Row.objectName.Count - 1) { return @{status='failed'; name=$null; classification='unresolved'} }
      if ($q.callStatus -cnotin @('c0000004', 'c0000023', '80000005') -or
          $q.returnLength -le $capacity -or $q.returnLength -gt 8192) {
        throw 'Native namespace measurement: unbounded or unjustified retry.'
      }
      $capacity = $q.returnLength; $prior = [DateTimeOffset]::Parse($q.completedAt); continue
    }
    if ($i -ne $Row.objectName.Count - 1 -or $null -ne $q.error -or
        $q.returnLength -lt 16 -or $q.returnLength -gt $capacity) {
      throw 'Native namespace measurement: success length/error/retry differs.'
    }
    $raw = [byte[]]::new($capacity)
    for ($j = 0; $j -lt $capacity; $j++) { $raw[$j] = [Convert]::ToByte($q.raw.Substring($j * 2, 2), 16) }
    $length = [BitConverter]::ToUInt16($raw, 0); $maximum = [BitConverter]::ToUInt16($raw, 2)
    $pointer = [Numerics.BigInteger][BitConverter]::ToUInt64($raw, 8)
    $name = ''
    if ($length -ne 0 -or $maximum -ne 0 -or $pointer -ne 0) {
      if ($length % 2 -or $maximum % 2 -or $length -gt $maximum -or $pointer % 2 -or
          $pointer -lt $address + 16 -or $pointer + $maximum -gt $address + $capacity -or
          $pointer + $length -gt $address + $q.returnLength) {
        throw 'Native namespace measurement: UNICODE_STRING pointer/length escapes buffer.'
      }
      $name = [Text.UnicodeEncoding]::new($false, $false, $true).GetString($raw, [int]($pointer - $address), $length)
      if ($name.Contains([char]0)) { throw 'Native namespace measurement: embedded NUL.' }
    }
    if ($q.name -isnot [string] -or $q.name -cne $name) {
      throw 'Native namespace measurement: decoded name differs from original UTF16 bytes.'
    }
    return @{status=if ($name.Length) {'measured'} else {'empty'}; name=$name; classification='unresolved'}
  }
}
function Test-OwnedTempHandleClassification($Native) {
  function Test-NativeUInt($Value) {
    return (($Value -is [int] -or $Value -is [long]) -and $Value -ge 0 -and $Value -le [uint32]::MaxValue)
  }
  function Test-NativeInt32($Value) {
    return (($Value -is [int] -or $Value -is [long]) -and $Value -ge [int]::MinValue -and $Value -le [int]::MaxValue)
  }
  function Test-NativeFileId($Value) {
    return ($Value -is [string] -and $Value -cmatch '\A[0-9a-f]{48}\z' -and $Value.Substring(16) -cne ('0' * 32))
  }
  function Test-NativeFileQuery($Query, [int]$InformationClass, $Row) {
    if ($null -eq $Query -or ($Query.informationClass -isnot [long] -and $Query.informationClass -isnot [int]) -or
        $Query.informationClass -cne $InformationClass -or $Query.requestRetained -isnot [bool] -or
        $Query.requestRetained -or $Query.callStatus -isnot [string] -or $Query.callStatus -cnotmatch '\A[0-9a-f]{8}\z' -or
        $Query.ioStatus -isnot [string] -or $Query.ioStatus -cnotmatch '\A[0-9a-f]{8}\z' -or
        $Query.returnedBytes -isnot [string] -or $Query.returnedBytes -cnotmatch '\A(?:0|[1-9][0-9]?)\z' -or
        [int]$Query.returnedBytes -gt 24 -or $Query.raw -isnot [string] -or $Query.raw -cnotmatch '\A[0-9a-f]{48}\z' -or
        ($Query.callStatus -ceq '00000103' -and $Query.ioStatus -ceq '00000103')) { return $false }
    try {
      if ($Query.startedAt -isnot [string] -or $Query.completedAt -isnot [string] -or
          [DateTimeOffset]::Parse($Query.startedAt) -lt [DateTimeOffset]::Parse($Row.afterChainValidatedAt) -or
          [DateTimeOffset]::Parse($Query.completedAt) -lt [DateTimeOffset]::Parse($Query.startedAt) -or
          [DateTimeOffset]::Parse($Query.completedAt) -gt [DateTimeOffset]::Parse($Row.classificationChainValidatedAt)) { return $false }
    } catch { return $false }
    return $true
  }
  function Test-NativeFileQuerySuccess($Query) {
    return ($Query.callStatus -cin @('00000000', '00000103') -and
      $Query.ioStatus -ceq '00000000' -and $Query.returnedBytes -ceq '24')
  }
  function Test-NativeDirectory($Raw) {
    $bytes = [byte[]]::new(24)
    for ($i = 0; $i -lt 24; $i++) { $bytes[$i] = [Convert]::ToByte($Raw.Substring($i * 2, 2), 16) }
    return ([BitConverter]::ToInt64($bytes, 0) -ge 0 -and [BitConverter]::ToInt64($bytes, 8) -ge 0 -and
      [BitConverter]::ToUInt32($bytes, 16) -gt 0 -and $bytes[20] -le 1 -and $bytes[21] -ceq 1)
  }
  $counters = @('unknownFileTypes', 'resolvedUnknownFileTypes', 'unresolvedUnknownFileTypes',
    'unknownTypeIdentityMatches', 'unknownTypeOtherFiles', 'unknownTypeNonFilesystemDevices', 'unknownTypeDirectories')
  if ($Native.classificationPolicy -cne 'file-id-device-or-directory-namespace-measurement-v3' -or
      $Native.fileObjectTypeVerified -isnot [bool] -or !$Native.fileObjectTypeVerified -or
      !(Test-NativeUInt $Native.fileObjectTypeIndex) -or
      $Native.fileObjectTypeIndex -le 0 -or $Native.fileObjectTypeIndex -gt 65535) { return $false }
  foreach ($key in $counters) {
    if (!(Test-NativeUInt $Native.$key) -or $Native.$key -gt 8192) { return $false }
  }
  if ($Native.unresolvedUnknownFileTypes -ne 0 -or $Native.unknownFileTypes -ne $Native.resolvedUnknownFileTypes -or
      $Native.resolvedUnknownFileTypes -ne ($Native.unknownTypeIdentityMatches + $Native.unknownTypeOtherFiles +
        $Native.unknownTypeNonFilesystemDevices + $Native.unknownTypeDirectories) -or $Native.handles -isnot [array] -or
      $Native.files -isnot [array] -or $Native.handles.Count -gt 1024) { return $false }
  $unknown = @($Native.handles | Where-Object { $_.fileType -ceq 0 })
  if ($unknown.Count -ne $Native.unknownFileTypes -or
      @($unknown | Where-Object outcome -CEQ 'matched-file').Count -ne $Native.unknownTypeIdentityMatches -or
      @($unknown | Where-Object outcome -CEQ 'other-identity-file').Count -ne $Native.unknownTypeOtherFiles -or
      @($unknown | Where-Object outcome -CEQ 'non-filesystem-device').Count -ne $Native.unknownTypeNonFilesystemDevices -or
      @($unknown | Where-Object outcome -CEQ 'other-directory').Count -ne $Native.unknownTypeDirectories) { return $false }
  foreach ($row in $Native.handles) {
    if ($null -eq $row -or !$row.PSObject.Properties['objectName'] -or $null -ne $row.objectName -or
        !(Test-NativeUInt $row.objectTypeIndex) -or
        $row.objectTypeIndex -le 0 -or $row.objectTypeIndex -gt 65535 -or
        $row.objectTypeIndex -cne $Native.fileObjectTypeIndex -or
        $null -ne $row.error -or $row.deviceRequestRetained -isnot [bool] -or
        $row.deviceRequestRetained -or !(Test-NativeInt32 $row.getFileTypeWin32Error) -or
        !(Test-NativeUInt $row.fileType)) { return $false }
    if ($row.startTicks -isnot [string] -or !@($Native.processes | Where-Object {
          $_.pid -ceq $row.pid -and $_.parentPid -ceq $row.parentPid -and $_.startTicks -ceq $row.startTicks
        }).Count) { return $false }
    try {
      foreach ($value in @($row.beforeChainValidatedAt, $row.afterChainValidatedAt)) {
        if ($value -isnot [string] -or [DateTimeOffset]::Parse($value) -lt [DateTimeOffset]::Parse($Native.startedAt) -or
            [DateTimeOffset]::Parse($value) -gt [DateTimeOffset]::Parse($Native.completedAt)) { return $false }
      }
    } catch { return $false }
    $matched = (Test-NativeFileId $row.fileId) -and @($Native.files | Where-Object fileId -CEQ $row.fileId).Count -gt 0
    $noDeviceQuery = $true
    $noFileQuery = $null -eq $row.alternateIdentity -and $null -eq $row.standardFile
    foreach ($key in @('deviceCallStatus', 'deviceIoStatus', 'deviceReturnedBytes', 'deviceType', 'deviceCharacteristics')) {
      if ($null -ne $row.$key) { $noDeviceQuery = $false }
    }
    if ($row.fileType -ceq 1) {
      if ($row.outcome -cne 'matched-file' -or $null -ne $row.win32Error -or !$matched -or
          $null -ne $row.identityQuerySucceeded -or $null -ne $row.identityWin32Error -or
          $null -ne $row.identityRaw -or $null -ne $row.identityError -or
          $null -ne $row.classificationChainValidatedAt -or !$noDeviceQuery -or !$noFileQuery) { return $false }
      continue
    }
    if ($row.fileType -cne 0 -or !(Test-NativeUInt $row.win32Error) -or $row.win32Error -cne 0 -or
        $row.getFileTypeWin32Error -cne 0 -or
        $row.identityQuerySucceeded -isnot [bool] -or $row.classificationChainValidatedAt -isnot [string]) { return $false }
    try {
      $classified = [DateTimeOffset]::Parse($row.classificationChainValidatedAt)
      if ($classified -lt [DateTimeOffset]::Parse($row.afterChainValidatedAt) -or
          $classified -gt [DateTimeOffset]::Parse($Native.completedAt)) { return $false }
    } catch { return $false }
    if ($row.identityQuerySucceeded -ceq $true) {
      if (!(Test-NativeInt32 $row.identityWin32Error) -or $null -ne $row.identityError -or
          !(Test-NativeFileId $row.fileId) -or $row.identityRaw -cne $row.fileId -or !$noDeviceQuery -or !$noFileQuery -or
          $row.operation -cne 'GetFileInformationByHandleEx(FileIdInfo=18)' -or
          !(($row.outcome -ceq 'matched-file' -and $matched) -or
            ($row.outcome -ceq 'other-identity-file' -and !$matched))) { return $false }
      continue
    }
    if ($row.identityQuerySucceeded -cne $false -or
        !(Test-NativeInt32 $row.identityWin32Error) -or $row.identityError -isnot [string] -or !$row.identityError.Length -or
        $null -ne $row.identityRaw -or
        $row.deviceCallStatus -isnot [string] -or $row.deviceCallStatus -cnotin @('00000000', '00000103') -or
        $row.deviceIoStatus -isnot [string] -or $row.deviceIoStatus -cne '00000000' -or
        $row.deviceReturnedBytes -isnot [string] -or $row.deviceReturnedBytes -cne '8' -or
        !(Test-NativeUInt $row.deviceType) -or
        !(Test-NativeUInt $row.deviceCharacteristics)) { return $false }
    if ($row.deviceType -cin @(0x12, 0x39, 0x3f)) {
      if ($row.outcome -cne 'non-filesystem-device' -or $null -ne $row.fileId -or !$noFileQuery -or
          $row.operation -cne 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)') { return $false }
      continue
    }
    if ($row.deviceType -cne 0x22 -or !(Test-NativeFileQuery $row.alternateIdentity 59 $row)) { return $false }
    if (Test-NativeFileQuerySuccess $row.alternateIdentity) {
      if (!(Test-NativeFileId $row.fileId) -or $row.fileId -cne $row.alternateIdentity.raw -or
          $null -ne $row.standardFile -or $row.operation -cne 'NtQueryInformationFile(FileIdInformation=59)' -or
          !(($row.outcome -ceq 'matched-file' -and $matched) -or
            ($row.outcome -ceq 'other-identity-file' -and !$matched))) { return $false }
      continue
    }
    if ($row.alternateIdentity.callStatus -ceq '00000000' -or
        ($row.alternateIdentity.callStatus -ceq '00000103' -and $row.alternateIdentity.ioStatus -ceq '00000000')) { return $false }
    if ($row.outcome -cne 'other-directory' -or $null -ne $row.fileId -or
        !(Test-NativeFileQuery $row.standardFile 5 $row) -or
        !(Test-NativeFileQuerySuccess $row.standardFile) -or !(Test-NativeDirectory $row.standardFile.raw) -or
        [DateTimeOffset]::Parse($row.standardFile.startedAt) -lt [DateTimeOffset]::Parse($row.alternateIdentity.completedAt) -or
        $row.operation -cne 'NtQueryInformationFile(FileStandardInformation=5)') { return $false }
  }
  return $true
}

function Read-OwnedTempObservation($Observation, $Expected) {
  $null = $Observation.Remove('result')
  $null = $Observation.Remove('lifecycleResult')
  $null = $Observation.Remove('diagnosticResult')
  $Observation.diagnosticRequestBound = $false
  $Observation.diagnosticPurpose = 'diagnostic-only-not-ownership-acceptance'
  try {
    if ($Observation.exitConfirmed -cne $true -or
        $Observation.stdoutCapture.eof -cne $true -or $Observation.stderrCapture.eof -cne $true -or
        $Observation.stdoutCapture.truncated -or $Observation.stderrCapture.truncated -or
        $Observation.stdoutCapture.error -or $Observation.stderrCapture.error -or
        $Observation.stdout -isnot [string] -or [Text.Encoding]::UTF8.GetByteCount($Observation.stdout) -gt 2097152 -or
        $Observation.collector.programSha256 -cnotmatch '\A[0-9a-f]{64}\z' -or
        $Observation.collector.program -cne $Observation.expectedCollector.program -or
        $Observation.collector.programSha256 -cne $Observation.expectedCollector.programSha256 -or
        !$Observation.collector.pid -or !$Observation.collector.startTicks -or
        ($Observation.expected | ConvertTo-Json -Depth 8 -Compress) -cne ($Expected | ConvertTo-Json -Depth 8 -Compress)) {
      throw 'Native diagnostic transport/collector/request binding incomplete.'
    }
    $native = $Observation.stdout | ConvertFrom-ReleaseJson
    $postStop = $Expected.mode -ceq 'post-stop-files'
    $kind = if ($postStop) { 'owned-temp-native-post-stop-files' } else { 'owned-temp-native-observation' }
    if ($native.kind -cne $kind -or $native.requestNonce -cne $Expected.nonce -or $native.root -cne (Join-Path $Expected.outputRoot 'temp') -or
        $native.ownership -cne 'unproven-stream-association' -or $native.complete -isnot [bool] -or
        $native.fileIdKind -cne 'FILE_ID_INFO-volume64-file128-le' -or $native.fileTimeEpoch -cne '1601-01-01') {
      throw 'Native diagnostic kind/root/identity contract differs.'
    }
    $Observation.diagnosticResult = $native
    $started = [DateTimeOffset]::Parse($native.startedAt)
    $completed = [DateTimeOffset]::Parse($native.completedAt)
    if ($completed -lt $started -or ($completed - $started).TotalSeconds -gt 10 -or
        $started -lt [DateTimeOffset]::Parse($Observation.startedAt) -or
        $completed -gt [DateTimeOffset]::Parse($Observation.completedAt)) { throw 'Native diagnostic interval differs.' }
    if ($postStop) {
      if ($Expected.rootExitConfirmed -isnot [bool] -or $Expected.rootExitConfirmed -cne $true -or
          $native.stoppedPid -ne $Expected.pid -or $native.stoppedStartTicks -cne [string]$Expected.startTicks -or
          @($native.processes).Count -or $native.handleTableScanComplete -or $native.processLifetimesRechecked) {
        throw 'Post-stop file-only diagnostic binding differs.'
      }
    } else {
      $seen = @{}
      if (!@($native.processes).Count -or @($native.processes).Count -gt 64 -or
          $native.processes[0].pid -ne $Expected.pid -or $native.processes[0].parentPid -ne 0 -or
          $native.processes[0].startTicks -cne [string]$Expected.startTicks) { throw 'Native diagnostic root lifetime differs.' }
      foreach ($process in $native.processes) {
        if ($process.pid -le 0 -or $process.pid -gt [uint32]::MaxValue -or $seen.ContainsKey([string]$process.pid) -or
            $process.startTicks -isnot [string] -or $process.startTicks -cnotmatch '\A[0-9]{1,19}\z' -or
            [long]$process.startTicks -le 0 -or $process.program -ine $Expected.program -or
            $process.packageFullName -cne $Expected.packageFullName) { throw 'Native diagnostic process identity differs.' }
        if ($seen.Count -and (!$seen.ContainsKey([string]$process.parentPid) -or
            [long]$process.startTicks -le [long]$seen[[string]$process.parentPid].startTicks)) {
          throw 'Native diagnostic child/parent lifetime binding differs.'
        }
        $seen[[string]$process.pid] = $process
      }
    }
    if ($null -eq $native.files -or @($native.files).Count -gt 256) { throw 'Native diagnostic file census bound differs.' }
    foreach ($file in $native.files) {
      if ($file.path -isnot [string] -or (Join-Path $native.root ([IO.Path]::GetFileName($file.path))) -cne $file.path -or
          $file.fileId -cnotmatch '\A[0-9a-f]{48}\z' -or $file.fileId.Substring(16) -ceq ('0' * 32) -or
          $file.links -ne 1 -or $file.bytes -lt 0) { throw 'Native diagnostic file identity/type differs.' }
    }
    $Observation.diagnosticRequestBound = $true
    $Observation.objectNamespaceMeasurements = @($native.handles | Where-Object { $null -ne $_.objectName } | Select-Object -First 16 | ForEach-Object {
      $row = $_
      try {
        @{pid=$row.pid; handleValue=$row.handleValue; measurement=(Read-OwnedTempObjectNameMeasurement $native $row)}
      } catch {
        @{pid=$row.pid; handleValue=$row.handleValue; error=$_.ToString()}
      }
    })
    if ($script:storeFunctional -and !$postStop) {
      $Observation.lifecycleResult = $native
      $Observation.classificationStatus = if ($native.complete) { 'verified' } else { 'NOT VERIFIED' }
      $null = Assert-StoreLifecycleObservation $Observation $Expected
      $validation = ($Observation | ConvertTo-Json -Depth 40 -Compress) |
        node scripts\capture-release-ui.mjs $Expected.profile --validate-native-observation ($Expected | ConvertTo-Json -Compress) $provenance.approval.path $provenance.source.approvalCommit 2>&1
      if ($LASTEXITCODE -ne 0) {
        $null = $Observation.Remove('lifecycleResult')
        $Observation.lifecycleValidationMessages = @($validation | ForEach-Object { $_.ToString() })
        throw 'Separately validated native lifecycle failed; original diagnostic retained.'
      }
      if ($native.complete -ceq $true -and (Test-OwnedTempHandleClassification $native)) { $Observation.result = $native }
      return
    }
    if ($native.complete -ceq $true) {
      if ($native.fileCensusRechecked -cne $true -or ($postStop -and
          $native.coverage -cne 'file-census-only-no-handle-or-tree-proof')) { throw 'Native file recheck/coverage incomplete.' }
      if (!$postStop -and ($native.handleTableScanComplete -cne $true -or $native.processLifetimesRechecked -cne $true -or
          $native.duplicateFailures -ne 0 -or $native.unreadableOwnedDiskHandles -ne 0 -or
          !(Test-OwnedTempHandleClassification $native) -or
          $native.inspectedOwnedHandles -gt 8192 -or $native.fileObjectTypeVerified -cne $true -or
          $native.fileObjectTypeIndex -le 0 -or @($native.handles).Count -gt 1024 -or
          $native.inspectedOwnedHandles -ne ($native.skippedNonFileHandles + $native.duplicateSuccesses + $native.duplicateFailures) -or
          $native.duplicateSuccesses -ne ($native.otherDiskFiles + $native.nonDiskFiles + @($native.handles).Count) -or
          $native.coverage -cne 'same-snapshot-file-type-owned-handles-rechecked-not-creator-proof')) {
        throw 'Native complete flag contradicts handle coverage/rechecks.'
      }
      if (!$postStop -and @($native.processes | Where-Object { !$_.tempEnvironmentVerified -or
          $_.environmentTemp -cne $native.root -or $_.environmentTmp -cne $native.root }).Count) {
        throw 'Effective root/child TEMP/TMP readback incomplete.'
      }
    }
    if ($Observation.exitCode -ne 0 -or $Observation.stderr -or $native.complete -cne $true -or $native.error) {
      throw 'Native census failed/incomplete; parsed diagnostic and original raw retained without ownership acceptance.'
    }
    if (!$postStop -and !$Observation.error) { $Observation.result = $native }
  } catch {
    $Observation.diagnosticError = $_.ToString()
    if (!$Observation.error) { $Observation.error = $Observation.diagnosticError }
  }
}
function Measure-OwnedChildExit($Child) {
  $exit = @{ pid = $Child.pid; startTicks = $Child.startTicks; observedAt = [DateTime]::UtcNow.ToString('o')
    exactLifetimeAbsent = $false; status = 'unresolved' }
  $process = $null
  try {
    $process = Get-Process -Id $Child.pid -ErrorAction Stop
    $null = $process.Handle
    if ($process.HasExited) { $exit.status = 'queried-process-exited'; $exit.exactLifetimeAbsent = $true }
    else {
      $exit.actualStartTicks = $process.StartTime.ToUniversalTime().Ticks.ToString()
      if ($exit.actualStartTicks -cne $Child.startTicks) {
        $exit.status = 'pid-reused-original-lifetime-absent'; $exit.exactLifetimeAbsent = $true
      } else { $exit.status = 'exact-witnessed-lifetime-still-live' }
    }
  } catch {
    $exit.error = $_.ToString(); $exit.errorId = $_.FullyQualifiedErrorId
    if ($_.FullyQualifiedErrorId -ceq 'NoProcessFoundForGivenId,Microsoft.PowerShell.Commands.GetProcessCommand') {
      $exit.status = 'pid-not-present'; $exit.exactLifetimeAbsent = $true
    }
  } finally {
    if ($process) { $process.Dispose() }
    $exit.completedAt = [DateTime]::UtcNow.ToString('o')
  }
  return $exit
}
function Read-OwnedTempFileQueryDiagnostic([string]$Path) {
  Assert-QaPath $Path
  if (!(Test-Path -LiteralPath $Path)) { return $null }
  $file = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
  try {
    $buffer = [byte[]]::new(1048577)
    $count = 0
    while ($count -lt $buffer.Length) {
      $read = $file.Read($buffer, $count, $buffer.Length - $count)
      if (!$read) { break }
      $count += $read
    }
    $bytes = [byte[]]::new($count)
    [Array]::Copy($buffer, $bytes, $count)
    return @{ path = $Path; rawBase64 = [Convert]::ToBase64String($bytes); bytes = $count
      sha256 = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
      truncated = $count -gt 1048576; purpose = 'diagnostic-only-not-ownership-acceptance' }
  } finally { $file.Dispose() }
}
function Invoke-OwnedTempCensus($Expected) {
  if ($script:ownedTempCollector) { throw 'Unresolved exact collector owner; further collection refused.' }
  $observation = @{ expected = $Expected; startedAt = [DateTime]::UtcNow.ToString('o')
    acceptedOwnership = $false; exitConfirmed = $false }
  Add-StoreContract $observation
  $scratch = Join-Path $Expected.outputRoot 'native-collector'
  Assert-QaPath $scratch
  if (!(Test-Path -LiteralPath $scratch)) { $null = New-Item -ItemType Directory -Path $scratch }
  $diagnosticNonce = [guid]::NewGuid().ToString()
  $diagnosticPath = Join-Path $scratch "classification-$diagnosticNonce.jsonl"
  Assert-QaPath $diagnosticPath
  if (Test-Path -LiteralPath $diagnosticPath) { throw 'Native file-query diagnostic path already exists.' }
  $nativeHost = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
  $hostItem = Get-Item -LiteralPath $nativeHost -Force
  if ($hostItem.PSIsContainer -or ($hostItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Native census host refused.'
  }
  $observation.expectedCollector = @{ program = $nativeHost; programSha256 = (Get-FileHash $nativeHost).Hash.ToLowerInvariant() }
  $request = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes(($Expected | ConvertTo-Json -Compress)))
  $helper = Join-Path $PSScriptRoot 'owned-temp-lifecycle.ps1'
  $helperEncoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($helper))
  $bridge = "`$ProgressPreference = 'SilentlyContinue'; & ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('$helperEncoded'))) -BindingJson ([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('$request'))) -DiagnosticNonce '$diagnosticNonce'"
  $process = [Diagnostics.Process]::new()
  $process.StartInfo.FileName = $nativeHost
  $process.StartInfo.UseShellExecute = $false
  $process.StartInfo.CreateNoWindow = $true
  $process.StartInfo.RedirectStandardOutput = $true
  $process.StartInfo.RedirectStandardError = $true
  $process.StartInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
  $process.StartInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
  $process.StartInfo.Environment['TMP'] = $scratch
  $process.StartInfo.Environment['TEMP'] = $scratch
  $process.StartInfo.Arguments = '-NoLogo -NoProfile -NonInteractive -EncodedCommand ' +
    [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($bridge))
  $owner = $null
  try {
    if (!$process.Start()) { throw 'Native census did not start.' }
    $owner = @{ process = $process; pid = $null; startTicks = $null; program = $nativeHost
      programSha256 = $null; observation = $observation; stdout = $null; stderr = $null }
    $script:ownedTempCollector = $owner
    $null = $process.Handle
    $owner.pid = $process.Id
    $owner.startTicks = $process.StartTime.ToUniversalTime().Ticks.ToString()
    $owner.stdout = New-OwnedTempRawCapture $process.StandardOutput 2097152
    $owner.stderr = New-OwnedTempRawCapture $process.StandardError 65536
    $owner.programSha256 = (Get-FileHash $nativeHost).Hash.ToLowerInvariant()
    if ($owner.programSha256 -cne $observation.expectedCollector.programSha256) { throw 'Collector host changed across start.' }
    Receive-OwnedTempCollector $owner
  } catch { $observation.error = $_.ToString() }
  finally {
    if ($owner) {
      try { Stop-OwnedTempCollector } catch {
        $observation.cleanupError = $_.ToString()
        if (!$observation.error) { $observation.error = $observation.cleanupError }
      }
    } else { $process.Dispose() }
    if ($owner) {
      try {
        $observation.fileQueryDiagnostic = Read-OwnedTempFileQueryDiagnostic $diagnosticPath
        if ($observation.fileQueryDiagnostic -and $observation.fileQueryDiagnostic.truncated) {
          throw 'Native file-query diagnostics exceeded byte bound; partial original bytes retained.'
        }
      } catch {
        $observation.fileQueryDiagnosticError = $_.ToString()
        if (!$observation.error) { $observation.error = $observation.fileQueryDiagnosticError }
      }
    }
    $observation.completedAt = [DateTime]::UtcNow.ToString('o')
  }
  if (!$observation.exitConfirmed) {
    $observation.exitError = 'Native census exit unconfirmed; further probes blocked.'
    if (!$observation.error) { $observation.error = $observation.exitError }
  }
  Read-OwnedTempObservation $observation $Expected
  return $observation
}
function Probe-PackagedApp {
  if ($script:ownedTempCollector) { throw 'Unresolved exact collector owner; private probe refused.' }
  $scope = $script:appScope
  if (!$app -or $app.HasExited -or $app.StartTime.ToUniversalTime().Ticks -ne $appStart -or
      $app.Path -ine $installedExecutable -or !$scope -or $scope.pid -ne $app.Id -or $scope.startTicks -ne $appStart) {
    throw 'Packaged network probe process identity/scope changed.'
  }
  $expected = @{ nonce = [guid]::NewGuid().ToString(); mode = 'live-owned-handles'; pid = $app.Id; startTicks = [string]$appStart
    program = $app.Path; profile = $scope.profile; packageFullName = $scope.packageFullName
    qaRoot = $scope.qaRoot; outputRoot = $scope.outputRoot
    programSha256 = (Get-FileHash $app.Path).Hash.ToLowerInvariant() }
  Add-StoreContract $expected
  $attempt = @{ expected = $expected; startedAt = [DateTime]::UtcNow.ToString('o'); nativeCheckpoints = @() }
  if (!$evidence.observations.offline.ContainsKey('packagedProbeAttempts')) { $evidence.observations.offline.packagedProbeAttempts = @() }
  $evidence.observations.offline.packagedProbeAttempts += @($attempt)
  $attempt.nativeBefore = Invoke-OwnedTempCensus $expected
  if ($attempt.nativeBefore.exitConfirmed -cne $true) { throw 'Pre-probe collector exit unconfirmed; private RPC and further census blocked.' }
  if (!$diagnosticOnly -and ($attempt.nativeBefore.error -or
      ($script:storeFunctional -and !$attempt.nativeBefore.lifecycleResult) -or
      (!$script:storeFunctional -and !$attempt.nativeBefore.result))) { throw 'Unsafe/incomplete pre-probe census; private RPC refused.' }
  # Keep the private RPC pending while collecting each explicitly held resource boundary.
  # Neither release of a checkpoint nor this producer is an independent acceptance.
  $pipe = [IO.Pipes.NamedPipeClientStream]::new('.', ($msixPipe -split '\\')[-1],
    [IO.Pipes.PipeDirection]::InOut, [IO.Pipes.PipeOptions]::Asynchronous)
  $answer = $null; $probeExit = 2; $capture = $null
  try {
    $pipe.Connect(3000)
    $writer = [IO.StreamWriter]::new($pipe); $writer.AutoFlush = $true
    $binding = @{}; foreach ($key in $expected.Keys) { $binding[$key] = $expected[$key] }
    $binding.capability = $env:KARAOKE_NETWORK_PROBE_CAPABILITY
    $writer.WriteLine((@{ action = 'owned-network-probe'; value = $binding } | ConvertTo-Json -Compress))
    $reader = [IO.StreamReader]::new($pipe)
    $capture = New-OwnedTempRawCapture $reader 2097152
    $deadline = [DateTime]::UtcNow.AddSeconds(160)
    $seen = @{}
    while (!$capture.eof -and [DateTime]::UtcNow -lt $deadline) {
      Read-OwnedTempRawCapture $capture
      if ($capture.truncated -or $capture.error) { throw 'Private probe response limit/read failed.' }
      if ($capture.eof) { break }
      $query = @{ capability = $binding.capability; nonce = $expected.nonce; pid = $expected.pid; startTicks = $expected.startTicks }
      $state = $null
      try { $state = Automation $msixPipe 'owned-network-checkpoint' $query } catch {
        $attempt.lastCheckpointPollError = $_.ToString()
      }
      if ($state -and !$state.released -and !$seen.ContainsKey($state.phase)) {
        if ($state.nonce -cne $expected.nonce -or $state.startTicks -cne $expected.startTicks -or
            $state.phase -cnotin @('baseline','before-resource','stream-held','after-close','resources-destroyed')) {
          throw 'Native checkpoint request identity/phase differs.'
        }
        $seen[$state.phase] = $true
        $measurement = @{ state = $state; startedAt = [DateTime]::UtcNow.ToString('o') }
        $attempt.nativeCheckpoints += @($measurement)
        $measurement.native = Invoke-OwnedTempCensus $expected
        if (!$measurement.native.exitConfirmed) { throw 'Held-boundary collector exit unresolved; no checkpoint release.' }
        if (!$diagnosticOnly -and ($measurement.native.error -or
            ($script:storeFunctional -and !$measurement.native.lifecycleResult) -or
            (!$script:storeFunctional -and !$measurement.native.result))) { throw 'Unsafe/incomplete held-boundary census; checkpoint release refused.' }
        $query.release = $state.phase
        $measurement.release = Automation $msixPipe 'owned-network-checkpoint' $query
        $measurement.completedAt = [DateTime]::UtcNow.ToString('o')
      }
      Wait-OwnedTempRawCapture $capture $null
    }
    if (!$capture.eof) { throw 'Private held-boundary probe timed out; app owner retained for exact cleanup.' }
    $rpc = $capture.text.ToString() | ConvertFrom-ReleaseJson
    if (!$rpc.ok) { throw $rpc.error }
    $answer = $rpc.result | ConvertTo-Json -Depth 30 -Compress
    $attempt.stdout = $answer
    $validationSamples = @($attempt.nativeCheckpoints | ForEach-Object {
      $native = @{}
      foreach ($key in $_.native.Keys) { if ($key -cne 'diagnosticResult') { $native[$key] = $_.native[$key] } }
      @{ state = $_.state; release = $_.release; native = $native }
    })
    $validationInput = @{ result = $rpc.result; attempt = @{ nativeCheckpoints = $validationSamples } } | ConvertTo-Json -Depth 40 -Compress
    if ($diagnosticOnly) {
      $validation = $validationInput | node scripts\windows-owned-temp-diagnostic.mjs --validate-diagnostic-probe ($expected | ConvertTo-Json -Compress) 2>&1
    } else {
      $validation = $validationInput | node scripts\capture-release-ui.mjs $expected.profile --validate-network-probe ($expected | ConvertTo-Json -Compress) $provenance.approval.path $provenance.source.approvalCommit 2>&1
    }
    $probeExit = $LASTEXITCODE
    $attempt.validationMessages = @($validation | ForEach-Object { $_.ToString() })
  } catch {
    $attempt.error = $_.ToString()
    throw
  } finally {
    if ($capture) {
      $attempt.rpcStdout = $capture.text.ToString()
      $attempt.rpcCapture = @{ eof = $capture.eof; truncated = $capture.truncated; error = $capture.error
        bytes = [Text.Encoding]::UTF8.GetByteCount($attempt.rpcStdout); limit = $capture.limit }
    }
    $attempt.exitCode = $probeExit
    $attempt.completedAt = [DateTime]::UtcNow.ToString('o')
    $pipe.Dispose()
  }
  $attempt.stdout = $answer
  $attempt.completedAt = [DateTime]::UtcNow.ToString('o')
  $attempt.exitCode = $probeExit
  $attempt.nativeAfter = Invoke-OwnedTempCensus $expected
  if ($attempt.nativeAfter.exitConfirmed -cne $true) { throw 'Post-probe collector exit unconfirmed; further probes blocked.' }
  if (!$diagnosticOnly -and ($attempt.nativeAfter.error -or
      ($script:storeFunctional -and !$attempt.nativeAfter.lifecycleResult) -or
      (!$script:storeFunctional -and !$attempt.nativeAfter.result))) { throw 'Unsafe/incomplete post-probe census; raw evidence retained.' }
  if ($diagnosticOnly -and ($attempt.nativeBefore.diagnosticRequestBound -cne $true -or
      $attempt.nativeAfter.diagnosticRequestBound -cne $true -or
      $attempt.nativeBefore.diagnosticResult.complete -cne $false -or
      $attempt.nativeAfter.diagnosticResult.complete -cne $false)) {
    throw 'Diagnostic before/after raw collector binding incomplete; no collection-complete claim.'
  }
  if ($probeExit -ne 0) { throw 'Exact packaged-app network probe failed/incomplete; owned attempt retained.' }
  if ($app.HasExited -or $app.StartTime.ToUniversalTime().Ticks -ne $appStart -or $app.Path -ine $installedExecutable) {
    throw 'Packaged process changed during owned diagnostic.'
  }
  return @{ measuredAt = [DateTime]::UtcNow.ToString('o'); pid = $app.Id; startTicks = $appStart; program = $app.Path
    packageFullName = $scope.packageFullName; profile = $scope.profile; programSha256 = $expected.programSha256
    result = ($answer | ConvertFrom-ReleaseJson) }
}
function Measure-FinalIsolation([string]$Address) {
  $offline = $evidence.observations.offline
  $final = @{ startedAt = [DateTime]::UtcNow.ToString('o'); group = $isolation.group
    binding = $evidence.binding; restartedProcess = @{ pid = $app.Id; startTicks = $appStart
      program = $app.Path; packageFullName = $installed.PackageFullName } }
  $offline.finalDenial = $final
  $final.beforeFilters = @(Assert-Isolation)
  if (($offline.appFilters | ConvertTo-Json -Depth 12 -Compress) -cne
      ($final.beforeFilters | ConvertTo-Json -Depth 12 -Compress)) { throw 'Isolation rules changed across packaged restart.' }
  $final.appNegative = Probe-PackagedApp
  $negative = $final.appNegative
  if ($negative.result.resource.success -isnot [bool] -or $negative.result.resource.success -cne $false -or
      ($negative.result.resource.netError -isnot [int] -and $negative.result.resource.netError -isnot [long]) -or
      $negative.result.resource.netError -cne -138 -or
      $negative.pid -ne $app.Id -or $negative.startTicks -ne $appStart -or
      $negative.program -ine $installedExecutable -or $negative.packageFullName -cne $installed.PackageFullName -or
      $negative.startTicks -eq $offline.appNegative.startTicks) {
    throw 'Final restarted packaged-app ERR_NETWORK_ACCESS_DENIED not measured/bound.'
  }
  $final.installHostNegative = Probe-InstallHost $Address
  $hostNegative = $final.installHostNegative
  if ($hostNegative.connected -isnot [bool] -or $hostNegative.connected -cne $false -or
      $hostNegative.powerShellVersion -cnotmatch '\A5\.1\.' -or $hostNegative.socketError -cne 'AccessDenied' -or
      ($hostNegative.nativeErrorCode -isnot [int] -and $hostNegative.nativeErrorCode -isnot [long]) -or
      $hostNegative.nativeErrorCode -cne 10013 -or
      $hostNegative.program -ine $offline.installHostPositive.program -or
      $hostNegative.programSha256 -cne $offline.installHostPositive.programSha256 -or
      $hostNegative.address -cne $Address -or $hostNegative.port -ne 443 -or
      !$hostNegative.pid -or !$hostNegative.startTicks) {
    throw 'Final exact native install-host AccessDenied/WSA10013 not measured/bound.'
  }
  if ($app.HasExited -or $app.StartTime.ToUniversalTime().Ticks -ne $appStart -or
      $app.Path -ine $installedExecutable) { throw 'Final packaged process changed during denial probes.' }
  $final.afterFilters = @(Assert-Isolation)
  if (($final.beforeFilters | ConvertTo-Json -Depth 12 -Compress) -cne
      ($final.afterFilters | ConvertTo-Json -Depth 12 -Compress)) { throw 'Isolation rules changed during final denial probes.' }
  $offline.finalFilters = $final.afterFilters
  $offline.controlPlane += Measure-ControlPlane
  $final.completedAt = [DateTime]::UtcNow.ToString('o')
}
function Add-IsolationRules([string]$Phase) {
  $null = Assert-Isolation
  foreach ($target in @($isolation.targets | Where-Object { $_.phase -ceq $Phase })) {
    Assert-IsolationWatchdog
    Assert-IsolationPackageIntent $target
    $args = @{ Name = $target.name; DisplayName = $target.name; Group = $isolation.group; PolicyStore = 'PersistentStore'
      Enabled = 'True'; Direction = 'Outbound'; Action = 'Block'; Profile = 'Any'; Protocol = 'Any'; RemoteAddress = 'Any' }
    if ($target.program -cne 'Any') { $args.Program = $target.program }
    if ($target.service -cne 'Any') { $args.Service = $target.service }
    if ($target.packageIntent -ceq 'sid') { $args.Package = $target.package }
    New-NetFirewallRule @args | Out-Null
    $target.created = $true
    Assert-ScopedRule $target (Read-ScopedRule $target.name)
    Assert-IsolationWatchdog
  }
  $null = Assert-Isolation
}
function Measure-PackageScopeContract {
  # Optional/default-None and explicit-SID requests have distinct observed native
  # readbacks. Collect both disabled roundtrips before asserting either contract.
  $failures = @(); $readbacks = @()
  $targets = @($isolation.targets | Where-Object { $_.phase -ceq 'package-contract' })
  if ($targets.Count -ne 2 -or @($targets | Where-Object { $_.packageIntent -ceq 'omitted' }).Count -ne 1 -or
      @($targets | Where-Object { $_.packageIntent -ceq 'sid' -and $_.package -ceq $isolation.packageSid }).Count -ne 1) {
    throw 'Missing/ambiguous package contract targets.'
  }
  foreach ($target in $targets) {
    Assert-IsolationWatchdog
    Assert-IsolationPackageIntent $target
    $args = @{ Name = $target.name; DisplayName = $target.name; Group = $isolation.group; PolicyStore = 'PersistentStore'
      Enabled = 'False'; Direction = 'Outbound'; Action = 'Block'; Profile = 'Any'; Protocol = 'Any'; RemoteAddress = 'Any' }
    if ($target.program -cne 'Any') { $args.Program = $target.program }
    if ($target.packageIntent -ceq 'sid') { $args.Package = $target.package }
    try { New-NetFirewallRule @args | Out-Null }
    catch {
      $failures += $_.ToString()
      Write-IsolationDiagnostic $isolation.diagnostics @{ schemaVersion = 1; token = $isolation.token; pid = $PID
        at = [DateTime]::UtcNow.ToString('o'); stage = 'package-scope-creation-failure'; name = $target.name
        requested = $args; error = $_.ToString(); errorType = $_.Exception.GetType().FullName }
      continue
    }
    foreach ($store in @('PersistentStore', 'ActiveStore')) {
      try {
        $actual = Read-IsolationRule $target $isolation.group $store $isolation.diagnostics $isolation.token
        $readbacks += @{ target = $target; store = $store; actual = $actual }
      } catch { $failures += $_.ToString() }
    }
  }
  foreach ($readback in $readbacks) {
    try { Assert-ScopedRule $readback.target $readback.actual }
    catch { $failures += $_.ToString() }
  }
  $contract = @{ schemaVersion = 1; token = $isolation.token; pid = $PID; binding = $evidence.binding
    at = [DateTime]::UtcNow.ToString('o'); stage = 'package-scope-contract'; normalization = 'none'
    readbackCount = $readbacks.Count; readbacks = $readbacks; removals = @(); errors = $failures
    status = $(if ($failures.Count -or $readbacks.Count -ne 4) { 'blocked' } else { 'exact-readback' }) }
  $evidence.observations.packageScopeContract = $contract
  Write-IsolationDiagnostic $isolation.diagnostics $contract
  if ($failures.Count -or $readbacks.Count -ne 4) {
    throw "Native Package request/readback contract differs: $($failures -join '; ')"
  }
  foreach ($target in $targets) {
    $contract.removals += Remove-OwnedIsolationRule $target $isolation.group $isolation.diagnostics $isolation.token
  }
  $contract.status = 'verified'; $contract.completedAt = [DateTime]::UtcNow.ToString('o')
  $evidence.checks.packageScopeContract = 'measured'
  Write-IsolationDiagnostic $isolation.diagnostics $contract
}
function Remove-AppProbeRules {
  foreach ($target in @($isolation.targets | Where-Object { $_.phase -ceq 'app' })) {
    $null = Remove-OwnedIsolationRule $target $isolation.group $isolation.diagnostics $isolation.token
    $target.created = $false
  }
  $null = Assert-Isolation
}
function Start-Isolation([switch]$ObserveOnly) {
  if ($ObserveOnly -and !$diagnosticOnly) { throw 'Observation-only watchdog is restricted to diagnostic mode.' }
  $prefix = "karaoke-msix-offline-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT-$([Guid]::NewGuid().ToString('N'))"
  $script:isolation = @{ token = $prefix; group = $prefix; task = $prefix; targets = @(); runners = @()
    root = $pwd.Path; parentPid = $PID; parentStartTicks = (Get-Process -Id $PID).StartTime.ToUniversalTime().Ticks
    state = "$RuntimeRoot\isolation-state.json"; request = "$RuntimeRoot\isolation-stop.json"
    receipt = "$RuntimeRoot\isolation-owner.json"; watcher = "$RuntimeRoot\isolation-watchdog.ps1"
    log = "$RuntimeRoot\isolation-watchdog.json"; profiles = @()
    diagnostics = "$RuntimeRoot\isolation-diagnostics.jsonl"; watchdogDiagnostics = "$RuntimeRoot\isolation-watchdog-diagnostics.jsonl"
    deadline = [DateTime]::UtcNow.AddMinutes(20).ToString('o')
    repository = $env:GITHUB_REPOSITORY; runId = $env:GITHUB_RUN_ID; observeOnly = [bool]$ObserveOnly }
  foreach ($path in @($isolation.state, "$($isolation.state).tmp", $isolation.request, $isolation.receipt,
      $isolation.watcher, $isolation.log, "$($isolation.log).tmp", $isolation.diagnostics, $isolation.watchdogDiagnostics)) {
    Assert-QaPath $path
    if (Test-Path -LiteralPath $path) { throw 'Isolation ownership path collision.' }
  }
  $isolation.runners = @(Get-Process | Where-Object { $_.ProcessName -cin @('Runner.Listener', 'Runner.Worker') } |
    ForEach-Object { @{ pid = $_.Id; startTicks = $_.StartTime.ToUniversalTime().Ticks; path = $_.Path } })
  if (!$isolation.runners.Count) { throw 'No exact GitHub runner process inventory.' }
  if (!$ObserveOnly) {
    $isolation.profiles = @(Get-NetFirewallProfile -PolicyStore PersistentStore | ForEach-Object {
      @{ name = $_.Name; enabled = $_.Enabled.ToString() }
    })
    if ($isolation.profiles.Count -ne 3) { throw 'Incomplete original firewall profile inventory.' }
  }
  $hostPath = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell\v1.0\powershell.exe'
  if (!$ObserveOnly) {
    $isolation.targets += @{ phase = 'install'; program = $hostPath; service = 'Any'; packageIntent = 'omitted'; package = $null }
  }
  foreach ($serviceName in $(if (!$ObserveOnly) { @('AppXSvc', 'ClipSVC', 'InstallService', 'AppReadiness', 'StateRepository', 'BITS', 'DoSvc', 'wuauserv') })) {
    $service = Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
    if (!$service -or $service.PathName -notmatch '\A"?([^"]+?\.exe)"?(?:\s|\z)') { throw "Deployment service executable unavailable: $serviceName" }
    $program = [Environment]::ExpandEnvironmentVariables($Matches[1])
    if ($program.StartsWith('\SystemRoot\', [StringComparison]::OrdinalIgnoreCase)) {
      $program = Join-Path $env:SystemRoot $program.Substring(12)
    }
    if (!(Test-Path -LiteralPath $program -PathType Leaf)) { throw "Missing deployment service program: $program" }
    $isolation.targets += @{ phase = 'install'; program = [IO.Path]::GetFullPath($program); service = $service.Name; packageIntent = 'omitted'; package = $null
      observedServicePid = $service.ProcessId; observedServiceState = $service.State; observedStartMode = $service.StartMode }
  }
  $zip = [IO.Compression.ZipFile]::OpenRead($msix)
  try {
    $manifestEntry = $zip.GetEntry('AppxManifest.xml')
    if (!$manifestEntry) { throw 'MSIX manifest missing.' }
    $reader = [IO.StreamReader]::new($manifestEntry.Open())
    try { [xml]$manifest = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $identity = $manifest.Package.Identity
    if ($identity.Name -cne $pkg.build.appx.identityName -or $identity.Publisher -cne $pkg.build.appx.publisher -or
        $identity.Version -cne "$($pkg.version).0" -or $identity.ProcessorArchitecture -cne 'x64') {
      throw 'Offline target manifest identity differs.'
    }
    $family = [PackageIdentity]::Family($identity.Name, $identity.Publisher)
    $sid = [PackageIdentity]::Sid($family)
    $publisherId = $family.Substring($identity.Name.Length + 1)
    $fullName = "$($identity.Name)_$($identity.Version)_x64_$([string]$identity.ResourceId)_$publisherId"
    $isolation.expectedFamily = $family; $isolation.expectedFullName = $fullName; $isolation.packageSid = $sid
    $isolation.installLocation = Join-Path $env:ProgramFiles "WindowsApps\$fullName"
    if (!$ObserveOnly) {
    $executables = @($zip.Entries | Where-Object { $_.FullName.StartsWith('app/', [StringComparison]::Ordinal) -and $_.FullName -match '(?i)\.(exe|com)$' })
    if (!$executables.Count) { throw 'No exact packaged executable targets.' }
    foreach ($entry in $executables) {
      $relative = [Uri]::UnescapeDataString($entry.FullName).Replace('/', '\')
      if ($relative.Contains('..') -or $relative.Contains(':') -or $relative.StartsWith('\')) { throw 'Unsafe packaged executable path.' }
      $isolation.targets += @{ phase = 'app'; program = Join-Path $isolation.installLocation $relative; service = 'Any'; packageIntent = 'omitted'; package = $null }
      $candidate = Join-Path "$CandidatePath\win-unpacked" $relative.Substring(4)
      if (!(Test-Path -LiteralPath $candidate -PathType Leaf)) { throw 'Candidate executable inventory differs.' }
      $isolation.targets += @{ phase = 'install'; program = $candidate; service = 'Any'; packageIntent = 'omitted'; package = $null }
    }
    $isolation.targets += @{ phase = 'app'; program = 'Any'; service = 'Any'; packageIntent = 'sid'; package = $sid }
    $isolation.targets += @{ phase = 'package-contract'; program = $hostPath; service = 'Any'; packageIntent = 'omitted'; package = $null }
    $isolation.targets += @{ phase = 'package-contract'; program = 'Any'; service = 'Any'; packageIntent = 'sid'; package = $sid }
    }
  } finally { $zip.Dispose() }
  for ($i = 0; $i -lt $isolation.targets.Count; $i++) {
    $target = $isolation.targets[$i]; $target.name = "$prefix-$i"; $target.created = $false
    if (@($isolation.runners | Where-Object { $_.path -ieq $target.program }).Count -or
        $target.program -ieq (Get-Process -Id $PID).Path) { throw 'Isolation target overlaps runner/control-plane host.' }
    if (Get-NetFirewallRule -Name $target.name -ErrorAction SilentlyContinue) { throw 'Isolation rule ownership collision.' }
  }
  if (Get-ScheduledTask -TaskPath '\' -TaskName $isolation.task -ErrorAction SilentlyContinue) { throw 'Watchdog task ownership collision.' }
  $watchdog = @'
param([string]$Receipt)
$ErrorActionPreference='Stop'
__RELEASE_JSON__
Assert-ReleaseJsonParser
$owner=Get-Content -LiteralPath $Receipt -Raw | ConvertFrom-ReleaseJson
$errors=@();$samples=@();$reason='failed';$restored=$false
__ISOLATION_DIAGNOSTICS__
function Write-State($Status) {
  $value=@{token=$owner.token;status=$Status;at=[DateTime]::UtcNow.ToString('o');pid=$PID}
  [IO.File]::WriteAllText("$($owner.state).tmp",($value | ConvertTo-Json -Compress))
  [IO.File]::Move("$($owner.state).tmp",$owner.state,$true)
}
function Restore-Owned {
  $failures=@()
  $script:removals=@()
  foreach($target in $owner.targets) {
    try {
      $script:removals+=Remove-OwnedIsolationRule $target $owner.group $owner.watchdogDiagnostics $owner.token -Cleanup
    } catch {
      $failures+=$_.ToString()
      try {
        Write-IsolationDiagnostic $owner.watchdogDiagnostics @{schemaVersion=1;token=$owner.token;pid=$PID
          at=[DateTime]::UtcNow.ToString('o');stage='cleanup-refusal';name=$target.name;error=$failures[-1]}
      } catch {$failures+=$_.ToString()}
    }
  }
  foreach($original in $owner.profiles) {
    try {
      $profile=Get-NetFirewallProfile -PolicyStore PersistentStore -Name $original.name
      Write-IsolationDiagnostic $owner.watchdogDiagnostics @{schemaVersion=1;token=$owner.token;pid=$PID
        at=[DateTime]::UtcNow.ToString('o');stage='profile-cleanup';name=$original.name
        expectedEnabled=(ConvertTo-TypedIsolationValue $original.enabled)
        actual=@{count=@($profile).Count;rows=@($profile | ForEach-Object {Get-TypedIsolationRow $_ @('Name','Enabled')})}
        differingFields=@(if([string]$profile.Enabled -cne $original.enabled){'enabled'})}
      if($profile.Enabled.ToString() -cne $original.enabled) {
        if($profile.Enabled.ToString() -cne 'True') {throw 'Profile setting changed outside owned enable operation'}
        Set-NetFirewallProfile -Profile $original.name -Enabled $original.enabled
      }
    } catch {
      $failures+=$_.ToString()
      try {
        Write-IsolationDiagnostic $owner.watchdogDiagnostics @{schemaVersion=1;token=$owner.token;pid=$PID
          at=[DateTime]::UtcNow.ToString('o');stage='profile-cleanup-refusal';name=$original.name;error=$failures[-1]}
      } catch {$failures+=$_.ToString()}
    }
  }
  if($failures.Count){throw ($failures -join "`n")}
}
try {
  if((Get-FileHash -LiteralPath $owner.watcher).Hash.ToLowerInvariant() -cne $owner.watcherSha256){throw 'Watchdog source binding differs'}
  while($true) {
    if(Test-Path -LiteralPath $owner.request) {
      $request=Get-Content -LiteralPath $owner.request -Raw | ConvertFrom-ReleaseJson
      if($request.token -cne $owner.token){throw 'Watchdog stop ownership differs'}
      $reason='requested';break
    }
    $parent=Get-Process -Id $owner.parentPid -ErrorAction SilentlyContinue
    if(!$parent -or $parent.StartTime.ToUniversalTime().Ticks -ne $owner.parentStartTicks){$reason='parent-exited';break}
    if([DateTime]::UtcNow -ge ([DateTimeOffset]$owner.deadline).UtcDateTime){$reason='timeout';break}
    $channels=@()
    foreach($runner in $owner.runners) {
      $p=Get-Process -Id $runner.pid -ErrorAction Stop
      if($p.Path -ine $runner.path -or $p.StartTime.ToUniversalTime().Ticks -ne $runner.startTicks){throw 'Runner ownership changed'}
      $channels+=@(Get-NetTCPConnection -OwningProcess $runner.pid -State Established -ErrorAction SilentlyContinue | Where-Object {$_.RemotePort -eq 443} |
        ForEach-Object {@{pid=$runner.pid;remoteAddress=$_.RemoteAddress;remotePort=$_.RemotePort}})
    }
    if(!$channels.Count){throw 'Runner TLS transport lost'}
    $uri="https://api.github.com/repos/$($owner.repository)/actions/runs/$($owner.runId)"
    $response=Invoke-WebRequest -Uri $uri -Headers @{'User-Agent'='karaoke-disposable-watchdog'} -TimeoutSec 10
    $run=$response.Content | ConvertFrom-ReleaseJson
    if($response.StatusCode -ne 200 -or [string]$run.id -cne $owner.runId -or $run.status -cne 'in_progress'){throw 'GitHub control-plane readback failed'}
    $samples+=@{at=[DateTime]::UtcNow.ToString('o');status=200;runStatus=$run.status;runnerTransports=$channels}
    Write-State 'armed'
    Start-Sleep -Seconds 10
  }
} catch {$errors+=$_.ToString();$reason='failed'}
finally {
  try {Write-State 'cleaning'} catch {$errors+=$_.ToString()}
  # Keep reaping only planned exact owned rules after a timeout, including a late in-flight creation.
  $settle=([DateTimeOffset]$owner.deadline).UtcDateTime.AddMinutes(11)
  do {
    try {Restore-Owned} catch {$errors+=$_.ToString()}
    $parent=Get-Process -Id $owner.parentPid -ErrorAction SilentlyContinue
    $stop=Test-Path -LiteralPath $owner.request
    if($reason -ceq 'requested' -or $stop -or !$parent -or
       $parent.StartTime.ToUniversalTime().Ticks -ne $owner.parentStartTicks){break}
    Start-Sleep -Seconds 1
  } until([DateTime]::UtcNow -ge $settle)
  try {
    Restore-Owned
    foreach($target in $owner.targets) {
      foreach($store in @('PersistentStore','ActiveStore')) {
        $presence=Read-IsolationPresence $target $owner.group $store $owner.watchdogDiagnostics $owner.token 'watchdog-final-absence'
        if($presence.count -ne 0){throw 'Owned rule remains'}
      }
    }
    foreach($original in $owner.profiles) {
      if((Get-NetFirewallProfile -PolicyStore PersistentStore -Name $original.name).Enabled.ToString() -cne $original.enabled){throw 'Original profile setting not restored'}
    }
    $restored=$true
  } catch {$errors+=$_.ToString()}
  try {
    $task=Get-ScheduledTask -TaskPath '\' -TaskName $owner.task -ErrorAction Stop
    if($task.Actions.Count -ne 1 -or $task.Actions[0].Execute -ine $owner.watchHost -or
       $task.Actions[0].Arguments -cne $owner.watchArguments){throw 'Watchdog task action ownership changed'}
    Unregister-ScheduledTask -TaskPath '\' -TaskName $owner.task -Confirm:$false
  } catch {$errors+=$_.ToString()}
  try {Write-State 'finished'} catch {$errors+=$_.ToString()}
  $record=@{token=$owner.token;reason=$reason;restored=$restored;errors=$errors;samples=$samples;removals=$script:removals;completedAt=[DateTime]::UtcNow.ToString('o')}
  [IO.File]::WriteAllText("$($owner.log).tmp",($record | ConvertTo-Json -Depth 12))
  [IO.File]::Move("$($owner.log).tmp",$owner.log,$true)
}
'@
  $diagnosticFunctions = @('ConvertTo-TypedIsolationValue', 'ConvertTo-IsolationText', 'Test-IsolationMember', 'Assert-IsolationPackageIntent',
    'Get-IsolationExpected', 'Get-IsolationDifferences', 'Get-TypedIsolationRow', 'Write-IsolationDiagnostic',
    'Read-IsolationRule', 'Assert-ScopedRule', 'Read-IsolationPresence', 'Remove-OwnedIsolationRule')
  $definitions = @($diagnosticFunctions | ForEach-Object {
    "function $_ {`n$((Get-Item "Function:\$_").Definition)`n}"
  }) -join "`n"
  $watchdog = $watchdog.Replace('__ISOLATION_DIAGNOSTICS__', $definitions)
  $jsonDefinitions = @('Assert-ReleaseJsonParser', 'ConvertFrom-ReleaseJson' | ForEach-Object {
    "function $_ {`n$((Get-Item "Function:\$_").Definition)`n}"
  }) -join "`n"
  $watchdog = $watchdog.Replace('__RELEASE_JSON__', $jsonDefinitions)
  $watchdog | Set-Content -LiteralPath $isolation.watcher
  $isolation.watcherSha256 = (Get-FileHash $isolation.watcher).Hash.ToLowerInvariant()
  $isolation.watchHost = (Get-Process -Id $PID).Path
  $isolation.watchArguments = "-NoLogo -NoProfile -NonInteractive -File `"$($isolation.watcher)`" -Receipt `"$($isolation.receipt)`""
  $isolation | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $isolation.receipt
  $action = New-ScheduledTaskAction -Execute $isolation.watchHost -Argument $isolation.watchArguments
  $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 35) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskPath '\' -TaskName $isolation.task -Action $action -Settings $settings -User 'SYSTEM' -RunLevel Highest | Out-Null
  $isolation.taskCreated = $true
  Start-ScheduledTask -TaskPath '\' -TaskName $isolation.task
  $deadline = [DateTime]::UtcNow.AddSeconds(30)
  while (!(Test-Path -LiteralPath $isolation.state) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
  if (!(Test-Path -LiteralPath $isolation.state)) { throw 'Separate watchdog did not arm; no firewall mutation allowed.' }
  $watch = Get-Content -LiteralPath $isolation.state -Raw | ConvertFrom-ReleaseJson
  if ($watch.token -cne $isolation.token -or $watch.status -cne 'armed' -or !$watch.pid -or $watch.pid -eq $PID) { throw 'Independent watchdog readiness failed.' }
  if (!$ObserveOnly) { Measure-PackageScopeContract }
  foreach ($original in $isolation.profiles) {
    if ($original.enabled -cne 'True') { Set-NetFirewallProfile -Profile $original.name -Enabled True }
  }
  $null = Assert-Isolation
  return $isolation
}
function Stop-Isolation {
  if (!$script:isolation -or !$isolation.taskCreated) { return }
  @{ token = $isolation.token } | ConvertTo-Json -Compress | Set-Content -LiteralPath $isolation.request
  $deadline = [DateTime]::UtcNow.AddSeconds(45)
  while (!(Test-Path -LiteralPath $isolation.log) -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 250 }
  if (!(Test-Path -LiteralPath $isolation.log)) { throw 'Independent firewall restoration receipt missing.' }
  $record = Get-Content -LiteralPath $isolation.log -Raw | ConvertFrom-ReleaseJson
  if ($evidence.observations.offline) { $evidence.observations.offline.watchdog = $record }
  if ($record.token -cne $isolation.token -or $record.restored -isnot [bool] -or !$record.restored -or
      $record.reason -cne 'requested' -or $record.errors -isnot [array] -or $record.errors.Count -or
      $record.samples -isnot [array] -or !$record.samples.Count -or
      @($record.samples | Where-Object { $_.status -ne 200 -or $_.runStatus -cne 'in_progress' -or !$_.runnerTransports.Count }).Count) {
    throw 'Isolation watchdog failed/timed out or restoration incomplete.'
  }
  foreach ($target in $isolation.targets) {
    foreach ($store in @('PersistentStore', 'ActiveStore')) {
      $presence = Read-IsolationPresence $target $isolation.group $store $isolation.diagnostics $isolation.token 'parent-final-absence'
      if ($presence.count -ne 0) { throw 'Owned isolation rule remains.' }
    }
  }
  foreach ($original in $isolation.profiles) {
    if ((Get-NetFirewallProfile -PolicyStore PersistentStore -Name $original.name).Enabled.ToString() -cne $original.enabled) {
      throw 'Original firewall profile setting differs.'
    }
  }
  if (Get-ScheduledTask -TaskPath '\' -TaskName $isolation.task -ErrorAction SilentlyContinue) { throw 'Owned watchdog task remains.' }
  if ($evidence.observations.offline) {
    $evidence.observations.offline.watchdog = $record
    $evidence.observations.offline.endedAt = [DateTime]::UtcNow.ToString('o')
  }
}
function Import-DiagnosticCertificate {
  if (!$diagnosticOnly -or !$diagnosticBinding) { throw 'Public trust import requires authorized diagnostic-only mode.' }
  $receipt = Join-Path $pwd 'qa\msix-development-certificate.json'
  Assert-QaPath $receipt
  if (Test-Path -LiteralPath $receipt) { throw 'Certificate ownership receipt collision.' }
  $zip = [IO.Compression.ZipFile]::OpenRead($msix)
  try {
    $entry = $zip.GetEntry('AppxSignature.p7x')
    if (!$entry -or $entry.Length -lt 5 -or $entry.Length -gt 1048576) { throw 'Bounded MSIX public signature missing.' }
    $memory = [IO.MemoryStream]::new()
    try { $stream = $entry.Open(); try { $stream.CopyTo($memory) } finally { $stream.Dispose() }; $raw = $memory.ToArray() }
    finally { $memory.Dispose() }
    if ([Text.Encoding]::ASCII.GetString($raw, 0, 4) -cne 'PKCX') { throw 'MSIX signature header differs.' }
    Add-Type -AssemblyName System.Security.Cryptography.Pkcs
    $cms = [Security.Cryptography.Pkcs.SignedCms]::new()
    $cms.Decode([byte[]]$raw[4..($raw.Length - 1)])
    $cms.CheckSignature($true)
    if ($cms.SignerInfos.Count -ne 1) { throw 'Expected one exact original MSIX signer.' }
    $certificate = $cms.SignerInfos[0].Certificate
    $signing = $provenance.verification.msixSigning
    $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($certificate.RawData)).ToLowerInvariant()
    if ($certificate.HasPrivateKey -or $certificate.Subject -cne $pkg.build.appx.publisher -or
        $actual -cne $signing.certificateSha256 -or $certificate.Thumbprint.ToLowerInvariant() -cne $signing.certificateThumbprint -or
        $certificate.NotAfter.ToUniversalTime() -le [DateTime]::UtcNow -or
        $certificate.NotBefore.ToUniversalTime() -gt [DateTime]::UtcNow) { throw 'Original public development certificate binding/validity differs.' }
    $location = "Cert:\LocalMachine\TrustedPeople\$($certificate.Thumbprint)"
    if (Test-Path -LiteralPath $location) { throw 'Pre-existing development trust; ownership ambiguous.' }
    @{kind='karaoke-disposable-msix-public-certificate'; thumbprint=$certificate.Thumbprint
      subject=$certificate.Subject; certificateSha256=$actual; runId=$env:GITHUB_RUN_ID
      runAttempt=$env:GITHUB_RUN_ATTEMPT; originalCandidate=$diagnosticBinding.originalCandidate} |
      ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $receipt
    $store = [Security.Cryptography.X509Certificates.X509Store]::new('TrustedPeople', 'LocalMachine')
    try { $store.Open('ReadWrite'); $store.Add($certificate) } finally { $store.Dispose() }
    $evidence.observations.publicCertificate = @{thumbprint=$certificate.Thumbprint; sha256=$actual; privateKey=$false}
  } finally { $zip.Dispose() }
}
$isolation = $null; $installed = $null; $app = $null; $appScope = $null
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
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Id {
    public uint reserved, architecture; public ulong version;
    [MarshalAs(UnmanagedType.LPWStr)] public string name, publisher, resourceId, publisherId;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern int PackageFamilyNameFromId(ref Id id, ref uint length, StringBuilder family);
  [DllImport("userenv.dll", CharSet=CharSet.Unicode)] static extern int DeriveAppContainerSidFromAppContainerName(string name, out IntPtr sid);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr text);
  [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
  [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
  public static string Family(string name, string publisher) {
    Id id = new Id {reserved=0, name=name, publisher=publisher, architecture=9, version=0, resourceId="", publisherId=null}; uint length=0;
    if (PackageFamilyNameFromId(ref id, ref length, null)!=122 || length==0) throw new Exception("Package family length unavailable");
    var result=new StringBuilder((int)length);
    if (PackageFamilyNameFromId(ref id, ref length, result)!=0) throw new Exception("Package family derivation failed");
    return result.ToString();
  }
  public static string Sid(string family) {
    IntPtr sid=IntPtr.Zero, text=IntPtr.Zero;
    try {
      Marshal.ThrowExceptionForHR(DeriveAppContainerSidFromAppContainerName(family, out sid));
      if (!ConvertSidToStringSid(sid, out text)) throw new System.ComponentModel.Win32Exception();
      return Marshal.PtrToStringUni(text);
    } finally { if(text!=IntPtr.Zero) LocalFree(text); if(sid!=IntPtr.Zero) FreeSid(sid); }
  }
  public static Process Activate(string id, string args) {
    object manager = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("45ba127d-10a8-46ea-8ab7-56ea9078943c")));
    try { uint pid; int hr = ((IActivation)manager).ActivateApplication(id, args, 0, out pid);
      Marshal.ThrowExceptionForHR(hr); return Process.GetProcessById((int)pid);
    } finally { Marshal.ReleaseComObject(manager); }
  }
}
'@
  if ($diagnosticOnly) {
    $null = Start-Isolation -ObserveOnly
    $evidence.observations.offline = @{mode='diagnostic-online-no-firewall-mutations'; owner=$isolation.receipt; controlPlane=@()}
    Import-DiagnosticCertificate
  }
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
  if (!$diagnosticOnly) {
    $exeState = Automation $exePipe 'status'
    $exeDiagnostics = Automation $exePipe 'diagnostics'
    if ($exeState.version -cne $pkg.version -or !$exeState.window.visible -or $exeDiagnostics.path -ine "$ExeProfile\logs") { throw 'EXE counterpart is not running in its isolated profile.' }
    $evidence.observations.exeStatusBefore = $exeState
  }
  $probe = [IO.Pipes.NamedPipeClientStream]::new('.', 'karaoke-studio-control', [IO.Pipes.PipeDirection]::InOut)
  try {
    try { $probe.Connect(100) } catch [TimeoutException] { }
    if ($probe.IsConnected) { throw 'Pre-existing default MSIX automation pipe; ownership is ambiguous.' }
  } finally { $probe.Dispose() }
  if (!$diagnosticOnly) {
  $evidence.checks.msixOffline = 'failed'
  $address = @(Resolve-DnsName api.github.com -Type A -ErrorAction Stop | Where-Object { $_.IPAddress })[0].IPAddress
  $hostPositive = Probe-InstallHost $address
  if (!$hostPositive.connected -or $hostPositive.socketError) { throw 'Exact native install-host positive control failed.' }
  $null = Start-Isolation
  $evidence.observations.offline = @{ mode = 'exact-target-firewall'; startedAt = [DateTime]::UtcNow.ToString('o')
    installHostPositive = $hostPositive; serviceProbeMode = 'effective executable-and-service filters, not injected service traffic'
    runnerProofMode = 'active GitHub API request plus owned established runner TLS transports; not heartbeat packet capture'
    owner = $isolation.receipt; packageSid = $isolation.packageSid; targets = $isolation.targets; controlPlane = @() }
  Add-IsolationRules 'install'
  Add-IsolationRules 'app'
  $hostNegative = Probe-InstallHost $address
  if ($hostNegative.connected -or $hostNegative.socketError -cne 'AccessDenied' -or
      $hostNegative.programSha256 -cne $hostPositive.programSha256) { throw 'Exact native install-host firewall denial not measured.' }
  $evidence.observations.offline.installHostNegative = $hostNegative
  $evidence.observations.offline.installFilters = @(Assert-Isolation)
  $evidence.observations.offline.controlPlane += Measure-ControlPlane
  }
  Measure-Case 'msixInstall' {
    Invoke-NativeAppx -Operation Install -Value $msix
    $null = Assert-Isolation
    $evidence.observations.offline.installCompletedAt = [DateTime]::UtcNow.ToString('o')
    $evidence.observations.offline.controlPlane += Measure-ControlPlane
    $rows = @(Invoke-NativeAppx -Operation Query -Value $pkg.build.appx.identityName)
    if ($rows.Count -ne 1) { throw 'Expected exactly one installed MSIX.' }
    $script:installed = $rows[0]
    if ($installed.Publisher -cne $pkg.build.appx.publisher -or $installed.Version.ToString() -cne "$($pkg.version).0" -or
        $installed.Architecture.ToString() -cne 'X64') { throw 'Installed identity/version/publisher/architecture differs.' }
    if ($installed.PackageFamilyName -cne $isolation.expectedFamily -or $installed.PackageFullName -cne $isolation.expectedFullName -or
        $installed.InstallLocation -ine $isolation.installLocation) { throw 'Installed package differs from precomputed exact isolation targets.' }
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
  if (!$diagnosticOnly) { Remove-AppProbeRules }
  $evidence.observations.offline.appPositiveWindowStartedAt = [DateTime]::UtcNow.ToString('o')
  $offlineProfile = $profile
  try {
    $profile = $positiveProfile
    New-Item -ItemType Directory -Path $positiveProfile | Out-Null
    $null = Start-App
    $positive = Probe-PackagedApp
    if ($positive.result.resource.success -cne $true -or $positive.result.resource.httpStatusCode -ne 200) {
      throw 'Actual installed packaged-app online positive control failed.'
    }
    $evidence.observations.offline.appPositive = $positive
    $evidence.observations.offline.appPositiveProfile = $positiveProfile
    Stop-App
  } finally { $profile = $offlineProfile }
  if ($diagnosticOnly) {
    $evidence.checks.namespaceDiagnostic = 'measured'
    $evidence.ownershipAcceptance = 'refused-incomplete'
    $evidence.observations.profileDisposition = 'owned root-qa evidence retained; app/known children and temporary census checked by Stop-App'
  }
  if (!$diagnosticOnly) {
  if (@(Get-ChildItem -LiteralPath $profile -Force).Count) { throw 'Online positive control primed the offline runtime profile.' }
  Add-IsolationRules 'app'
  $evidence.observations.offline.appIsolationStartedAt = [DateTime]::UtcNow.ToString('o')
  Measure-Case 'msixRenderedUi' {
    $evidence.observations.appStatus = Start-App
    $negative = Probe-PackagedApp
    if ($negative.result.resource.success -cne $false -or $negative.result.resource.netError -ne -138) {
      throw 'Actual installed packaged-app ERR_NETWORK_ACCESS_DENIED not measured.'
    }
    $evidence.observations.offline.appNegative = $negative
    $evidence.observations.offline.appFilters = @(Assert-Isolation)
    $evidence.observations.offline.controlPlane += Measure-ControlPlane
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
    $null = Assert-Isolation
    Stop-App
    $settingsHash = (Get-FileHash "$profile\settings.json").Hash
    Remove-Item -LiteralPath "$profile\DevToolsActivePort" -ErrorAction SilentlyContinue
    $evidence.observations.restartStatus = Start-App -Restart
    $evidence.observations.restartRendered = Capture-Ui $restartCapture
    if ((Get-FileHash "$profile\settings.json").Hash -cne $settingsHash -or
        (Get-Content -LiteralPath $sentinel -Raw) -cne $token) { throw 'MSIX persisted state did not survive restart.' }
    if ((Automation $msixPipe 'diagnostics').rendererErrorCount -ne 0) { throw 'MSIX restart renderer error.' }
    Measure-FinalIsolation $address
  }
  $evidence.checks.msixOffline = 'measured'
  }
} catch { $evidence.errors += $_.ToString() }
finally {
  try { Stop-OwnedTempCollector } catch { $evidence.errors += $_.ToString() }
  try { Stop-App } catch { $evidence.errors += $_.ToString() }
  if ($diagnosticOnly) { $evidence.cleanupProcessOwnersCleared = !$script:app -and !$script:ownedTempCollector }
  try {
    if ($installed) {
      Measure-Case 'msixUninstall' {
        if ($script:app -or $script:ownedTempCollector) { throw 'Unresolved exact process owner; package removal refused.' }
        Invoke-NativeAppx -Operation Remove -Value $installed.PackageFullName
        if (@(Invoke-NativeAppx -Operation Query -Value $pkg.build.appx.identityName).Count) { throw 'MSIX registration remains after uninstall.' }
        if (!$diagnosticOnly) {
          if (!(Automation $exePipe 'status').window.visible) { throw 'MSIX uninstall disturbed EXE counterpart.' }
          if ((Get-Content -LiteralPath $sentinel -Raw) -cne $token) { throw 'Isolated MSIX user data was not retained.' }
        }
      }
    }
  } catch { $evidence.errors += $_.ToString() }
  try {
    Measure-Case 'msixIsolationCleanup' { Stop-Isolation }
  } catch { $evidence.errors += $_.ToString() }
  try {
    if ((Get-FileHash $msix).Hash.ToLowerInvariant() -cne $evidence.binding.msixSha256 -or (Get-Item $msix).Length -ne $evidence.binding.msixBytes) { throw 'Candidate MSIX mutated during runtime acceptance.' }
    if ($diagnosticOnly -and !$evidence.cleanupProcessOwnersCleared) { throw 'Unresolved exact diagnostic owner; certificate mutation refused.' }
    Measure-Case 'developmentCertificateCleanup' { Clear-DevelopmentCertificate -RequireReceipt }
  } catch { $evidence.errors += $_.ToString() }
  $env:KARAOKE_AUTOMATION_PIPE = $exePipe
  foreach ($path in $paths + @(Get-ChildItem $RuntimeRoot -Recurse -Force | ForEach-Object FullName)) {
    try { Assert-QaPath $path } catch { $evidence.errors += $_.ToString() }
  }
  $required = @('binding', 'msixInstall', 'msixRenderedUi', 'msixOffline', 'msixRestartPersistence',
    'msixUninstall', 'exeMsixCoexistence', 'separateDataLocations', 'developmentCertificateCleanup', 'msixIsolationCleanup')
  if ($diagnosticOnly) {
    $required = @('binding', 'msixInstall', 'namespaceDiagnostic', 'msixUninstall', 'developmentCertificateCleanup', 'msixIsolationCleanup')
    if (!$evidence.errors.Count -and $evidence.cleanupProcessOwnersCleared -and
        !@($required | Where-Object { $evidence.checks[$_] -cne 'measured' }).Count) { $evidence.status = 'diagnostic-collected-unresolved' }
  } elseif (!$evidence.errors.Count -and !@($required | Where-Object { $evidence.checks[$_] -cne 'measured' }).Count) { $evidence.status = 'observations-complete' }
  $evidence.completedAt = [DateTime]::UtcNow.ToString('o')
  $evidence | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $reportPath
}
if ($diagnosticOnly) {
  if ($evidence.status -cne 'diagnostic-collected-unresolved') { throw 'Diagnostic incomplete; no ownership/product/installed acceptance.' }
} elseif ($evidence.status -cne 'observations-complete') { throw 'Full MSIX runtime observations failed/incomplete; no paired acceptance.' }
