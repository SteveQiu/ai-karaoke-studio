# Pure data reader. No process, filesystem, native helper, or JavaScript execution.
function Assert-StoreCondition($Condition, [string]$Reason) {
  if ($Condition -isnot [bool] -or !$Condition) { throw "Independent Store lifecycle reader: $Reason" }
}
function Test-StoreInteger($Value, [long]$Maximum = 4294967295) {
  return (($Value -is [int] -or $Value -is [long]) -and $Value -ge 0 -and $Value -le $Maximum)
}
function Test-StoreInt32($Value) {
  return (($Value -is [int] -or $Value -is [long]) -and $Value -ge [int]::MinValue -and $Value -le [int]::MaxValue)
}
function Test-StoreTicks($Value) {
  return ($Value -is [string] -and $Value -cmatch '\A[0-9]{1,20}\z' -and
    [decimal]$Value -gt 0 -and [decimal]$Value -le [decimal]::Parse('18446744073709551615'))
}
function Get-StoreTime($Value) {
  Assert-StoreCondition ($Value -is [string]) 'timestamp type'
  return [DateTimeOffset]::Parse($Value)
}
function Test-StoreDataEqual($Left, $Right) {
  if ($null -eq $Left -or $null -eq $Right) { return ($null -eq $Left -and $null -eq $Right) }
  if ($Left -is [array] -or $Right -is [array]) {
    if ($Left -isnot [array] -or $Right -isnot [array] -or $Left.Count -ne $Right.Count) { return $false }
    for ($i=0; $i -lt $Left.Count; $i++) { if (!(Test-StoreDataEqual $Left[$i] $Right[$i])) { return $false } }
    return $true
  }
  $leftObject = $Left -is [Collections.IDictionary] -or $Left -is [pscustomobject]
  $rightObject = $Right -is [Collections.IDictionary] -or $Right -is [pscustomobject]
  if ($leftObject -or $rightObject) {
    if (!$leftObject -or !$rightObject) { return $false }
    $keys = if ($Left -is [Collections.IDictionary]) { @($Left.Keys) } else { @($Left.PSObject.Properties.Name) }
    $other = if ($Right -is [Collections.IDictionary]) { @($Right.Keys) } else { @($Right.PSObject.Properties.Name) }
    if ((($keys | Sort-Object -CaseSensitive) -join ',') -cne (($other | Sort-Object -CaseSensitive) -join ',')) { return $false }
    foreach ($key in $keys) { if (!(Test-StoreDataEqual $Left.$key $Right.$key)) { return $false } }
    return $true
  }
  if (($Left -is [int] -or $Left -is [long]) -and ($Right -is [int] -or $Right -is [long])) { return ($Left -eq $Right) }
  return ($Left.GetType() -eq $Right.GetType() -and $Left -ceq $Right)
}
function Test-StoreFileIdentity($Value) {
  return ($Value -is [string] -and $Value -cmatch '\A[0-9a-f]{48}\z' -and $Value.Substring(16) -cne ('0'*32))
}
function Test-StoreFileQuerySuccess($Query) {
  return ($Query.callStatus -cin @('00000000','00000103') -and $Query.ioStatus -ceq '00000000' -and
    $Query.returnedBytes -ceq '24')
}
function Assert-StoreFileQuery($Query, [int]$InformationClass, $Row) {
  Assert-StoreCondition ($null -ne $Query -and (Test-StoreInteger $Query.informationClass) -and
    $Query.informationClass -eq $InformationClass -and $Query.requestRetained -is [bool] -and !$Query.requestRetained -and
    $Query.callStatus -is [string] -and $Query.callStatus -cmatch '\A[0-9a-f]{8}\z' -and
    $Query.ioStatus -is [string] -and $Query.ioStatus -cmatch '\A[0-9a-f]{8}\z' -and
    $Query.returnedBytes -is [string] -and $Query.returnedBytes -cmatch '\A(?:0|[1-9][0-9]?)\z' -and
    [int]$Query.returnedBytes -le 24 -and $Query.raw -is [string] -and $Query.raw -cmatch '\A[0-9a-f]{48}\z' -and
    !($Query.callStatus -ceq '00000103' -and $Query.ioStatus -ceq '00000103') -and
    (Get-StoreTime $Query.startedAt) -ge (Get-StoreTime $Row.afterChainValidatedAt) -and
    (Get-StoreTime $Query.completedAt) -ge (Get-StoreTime $Query.startedAt) -and
    (Get-StoreTime $Query.completedAt) -le (Get-StoreTime $Row.classificationChainValidatedAt)) 'positive file query'
}
function Assert-StorePositiveRow($Native, $Row) {
  Assert-StoreCondition ($null -eq $Row.objectName -and $null -eq $Row.error -and
    $Row.deviceRequestRetained -is [bool] -and !$Row.deviceRequestRetained -and
    (Test-StoreInt32 $Row.getFileTypeWin32Error) -and (Test-StoreInteger $Row.fileType)) 'positive row descriptor'
  $matched = (Test-StoreFileIdentity $Row.fileId) -and @($Native.files | Where-Object fileId -CEQ $Row.fileId).Count -gt 0
  $noDevice = $true
  foreach ($key in @('deviceCallStatus','deviceIoStatus','deviceReturnedBytes','deviceType','deviceCharacteristics')) {
    if ($null -ne $Row.$key) { $noDevice = $false }
  }
  $noFileQuery = $null -eq $Row.alternateIdentity -and $null -eq $Row.standardFile
  if ($Row.fileType -eq 1) {
    Assert-StoreCondition ($Row.outcome -ceq 'matched-file' -and $null -eq $Row.win32Error -and $matched -and
      $null -eq $Row.identityQuerySucceeded -and $null -eq $Row.identityWin32Error -and $null -eq $Row.identityRaw -and
      $null -eq $Row.identityError -and $null -eq $Row.classificationChainValidatedAt -and $noDevice -and $noFileQuery) 'known disk identity'
    return
  }
  Assert-StoreCondition ($Row.fileType -eq 0 -and (Test-StoreInt32 $Row.win32Error) -and $Row.win32Error -eq 0 -and
    $Row.getFileTypeWin32Error -eq 0 -and $Row.identityQuerySucceeded -is [bool] -and
    (Get-StoreTime $Row.classificationChainValidatedAt) -ge (Get-StoreTime $Row.afterChainValidatedAt) -and
    (Get-StoreTime $Row.classificationChainValidatedAt) -le (Get-StoreTime $Native.completedAt)) 'positive UNKNOWN classification chain'
  if ($Row.identityQuerySucceeded) {
    Assert-StoreCondition ((Test-StoreInt32 $Row.identityWin32Error) -and $null -eq $Row.identityError -and
      (Test-StoreFileIdentity $Row.fileId) -and $Row.identityRaw -is [string] -and $Row.identityRaw -ceq $Row.fileId -and
      $noDevice -and $noFileQuery -and $Row.operation -ceq 'GetFileInformationByHandleEx(FileIdInfo=18)' -and
      (($Row.outcome -ceq 'matched-file' -and $matched) -or ($Row.outcome -ceq 'other-identity-file' -and !$matched))) 'positive file ID query'
    return
  }
  Assert-StoreCondition ((Test-StoreInt32 $Row.identityWin32Error) -and $Row.identityError -is [string] -and
    $Row.identityError.Length -gt 0 -and $null -eq $Row.identityRaw -and $Row.deviceCallStatus -is [string] -and
    $Row.deviceCallStatus -cin @('00000000','00000103') -and $Row.deviceIoStatus -is [string] -and
    $Row.deviceIoStatus -ceq '00000000' -and $Row.deviceReturnedBytes -is [string] -and $Row.deviceReturnedBytes -ceq '8' -and
    (Test-StoreInteger $Row.deviceType) -and (Test-StoreInteger $Row.deviceCharacteristics)) 'positive device query'
  if ($Row.deviceType -in @(0x12,0x39,0x3f)) {
    Assert-StoreCondition ($Row.outcome -ceq 'non-filesystem-device' -and $null -eq $Row.fileId -and $noFileQuery -and
      $Row.operation -ceq 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)') 'positive nonfilesystem device'
    return
  }
  Assert-StoreCondition ($Row.deviceType -eq 0x22) 'positive filesystem device'
  Assert-StoreFileQuery $Row.alternateIdentity 59 $Row
  if (Test-StoreFileQuerySuccess $Row.alternateIdentity) {
    Assert-StoreCondition ((Test-StoreFileIdentity $Row.fileId) -and $Row.fileId -ceq $Row.alternateIdentity.raw -and
      $null -eq $Row.standardFile -and $Row.operation -ceq 'NtQueryInformationFile(FileIdInformation=59)' -and
      (($Row.outcome -ceq 'matched-file' -and $matched) -or ($Row.outcome -ceq 'other-identity-file' -and !$matched))) 'positive alternate identity'
    return
  }
  Assert-StoreCondition ($Row.alternateIdentity.callStatus -cne '00000000' -and
    !($Row.alternateIdentity.callStatus -ceq '00000103' -and $Row.alternateIdentity.ioStatus -ceq '00000000') -and
    $Row.outcome -ceq 'other-directory' -and $null -eq $Row.fileId -and
    $Row.operation -ceq 'NtQueryInformationFile(FileStandardInformation=5)') 'positive directory classification'
  Assert-StoreFileQuery $Row.standardFile 5 $Row
  Assert-StoreCondition ((Test-StoreFileQuerySuccess $Row.standardFile) -and
    (Get-StoreTime $Row.standardFile.startedAt) -ge (Get-StoreTime $Row.alternateIdentity.completedAt)) 'positive directory query'
  $bytes = [byte[]]::new(24)
  for ($i=0; $i -lt 24; $i++) { $bytes[$i] = [Convert]::ToByte($Row.standardFile.raw.Substring($i*2,2),16) }
  Assert-StoreCondition ([BitConverter]::ToInt64($bytes,0) -ge 0 -and [BitConverter]::ToInt64($bytes,8) -ge 0 -and
    [BitConverter]::ToUInt32($bytes,16) -gt 0 -and $bytes[20] -le 1 -and $bytes[21] -eq 1) 'positive directory raw DTO'
}
function Assert-StoreUnresolvedRow($Native, $Row) {
  foreach ($key in @('fileType','error','fileId','deviceRequestRetained','getFileTypeWin32Error','win32Error',
      'alternateIdentity','standardFile','identityQuerySucceeded','identityWin32Error','identityRaw','identityError',
      'classificationChainValidatedAt','deviceCallStatus','deviceIoStatus','deviceReturnedBytes','deviceType','deviceCharacteristics','objectName')) {
    Assert-StoreCondition ($null -ne $Row.PSObject.Properties[$key]) "omitted UNKNOWN field $key"
  }
  Assert-StoreCondition ((Test-StoreInteger $Row.fileType) -and $Row.fileType -eq 0 -and
    $null -eq $Row.error -and $null -eq $Row.fileId -and $Row.deviceRequestRetained -is [bool] -and
    !$Row.deviceRequestRetained -and (Test-StoreInt32 $Row.getFileTypeWin32Error) -and
    (Test-StoreInt32 $Row.win32Error) -and $Row.win32Error -eq $Row.getFileTypeWin32Error -and
    $null -eq $Row.alternateIdentity -and $null -eq $Row.standardFile) 'unsafe UNKNOWN row'
  if ($Row.getFileTypeWin32Error -ne 0) {
    Assert-StoreCondition ($Row.operation -ceq 'DuplicateHandle') 'UNKNOWN error operation'
    foreach ($key in @('identityQuerySucceeded','identityWin32Error','identityRaw','identityError','classificationChainValidatedAt',
        'deviceCallStatus','deviceIoStatus','deviceReturnedBytes','deviceType','deviceCharacteristics','objectName')) {
      Assert-StoreCondition ($null -eq $Row.$key) "UNKNOWN GetFileType failure invents $key"
    }
    return
  }
  Assert-StoreCondition ($Row.identityQuerySucceeded -is [bool] -and !$Row.identityQuerySucceeded -and
    (Test-StoreInt32 $Row.identityWin32Error) -and $null -eq $Row.identityRaw -and
    $Row.identityError -is [string] -and $Row.identityError.Length -gt 0 -and
    (Get-StoreTime $Row.classificationChainValidatedAt) -ge (Get-StoreTime $Row.afterChainValidatedAt) -and
    (Get-StoreTime $Row.classificationChainValidatedAt) -le (Get-StoreTime $Native.completedAt) -and
    $Row.deviceCallStatus -is [string] -and $Row.deviceCallStatus -cmatch '\A[0-9a-f]{8}\z' -and
    $Row.deviceIoStatus -is [string] -and $Row.deviceIoStatus -cmatch '\A[0-9a-f]{8}\z' -and
    $Row.deviceReturnedBytes -is [string] -and $Row.deviceReturnedBytes -cmatch '\A[0-8]\z' -and
    !($Row.deviceCallStatus -cin @('00000000','00000103') -and $Row.deviceIoStatus -ceq '00000103')) 'unsafe UNKNOWN query chain'
  $deviceMeasured = $Row.deviceCallStatus -cin @('00000000','00000103') -and
    $Row.deviceIoStatus -ceq '00000000' -and $Row.deviceReturnedBytes -ceq '8'
  if (!$deviceMeasured) {
    Assert-StoreCondition (!($Row.deviceCallStatus -cin @('00000000','00000103') -and $Row.deviceIoStatus -ceq '00000000') -and
      $null -eq $Row.deviceType -and $null -eq $Row.deviceCharacteristics -and $null -eq $Row.objectName -and
      $Row.operation -ceq 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)') 'malformed UNKNOWN device result'
    return
  }
  Assert-StoreCondition ((Test-StoreInteger $Row.deviceType) -and (Test-StoreInteger $Row.deviceCharacteristics) -and
    $Row.deviceType -notin @(0x12,0x39,0x3f)) 'UNKNOWN falsely excludes device'
  if ($Row.deviceType -eq 0x22) { $null = Read-OwnedTempObjectNameMeasurement $Native $Row }
  else {
    Assert-StoreCondition ($null -eq $Row.objectName -and
      $Row.operation -ceq 'NtQueryVolumeInformationFile(FileFsDeviceInformation=4)') 'unexpected UNKNOWN namespace query'
  }
}
function Assert-StoreLifecycleObservation($Observation, $Expected) {
  $o = $Observation
  Assert-StoreCondition ($o.schemaVersion -is [int] -or $o.schemaVersion -is [long]) 'outer schema type'
  Assert-StoreCondition ($o.schemaVersion -eq 2 -and (Test-StoreInteger $Expected.schemaVersion) -and $Expected.schemaVersion -eq 2 -and
    $o.acceptanceProfile -ceq 'store-functional-v1' -and $Expected.acceptanceProfile -ceq 'store-functional-v1' -and
    (Test-StoreDataEqual $o.expected $Expected)) 'source-selected request binding'
  foreach ($key in @('runId','runAttempt')) {
    Assert-StoreCondition ($Expected.$key -is [string] -and $Expected.$key -cmatch '\A[1-9][0-9]*\z' -and
      $o.$key -ceq $Expected.$key) 'run binding'
  }
  foreach ($key in @('error','cleanupError','exitError','fileQueryDiagnosticError')) {
    Assert-StoreCondition (!$o.$key) "transport failure $key"
  }
  Assert-StoreCondition (!$o.fileQueryDiagnostic.truncated -and $o.exitConfirmed -is [bool] -and $o.exitConfirmed -and
    (Test-StoreInteger $o.exitCode) -and $o.exitCode -eq 0 -and $o.stderr -is [string] -and $o.stderr -ceq '' -and
    $o.acceptedOwnership -is [bool] -and !$o.acceptedOwnership) 'transport/ownership state'
  foreach ($key in @('stdout','stderr')) {
    $capture = $o."${key}Capture"; $limit = if ($key -ceq 'stdout') { 2097152 } else { 65536 }
    Assert-StoreCondition ($o.$key -is [string] -and $capture.eof -is [bool] -and $capture.eof -and
      $capture.truncated -is [bool] -and !$capture.truncated -and $null -eq $capture.error -and
      (Test-StoreInteger $capture.limit) -and $capture.limit -eq $limit -and (Test-StoreInteger $capture.bytes) -and
      $capture.bytes -eq [Text.Encoding]::UTF8.GetByteCount($o.$key) -and $capture.bytes -le $limit) 'raw EOF/byte caps'
  }
  $n = ConvertFrom-ReleaseJson $o.stdout
  Assert-StoreCondition ((Test-StoreDataEqual $n $o.lifecycleResult) -and (Test-StoreInteger $n.schemaVersion) -and $n.schemaVersion -eq 2 -and
    $n.acceptanceProfile -ceq 'store-functional-v1' -and $n.runId -ceq $Expected.runId -and
    $n.runAttempt -ceq $Expected.runAttempt -and $n.runId -is [string] -and $n.runAttempt -is [string]) 'lossless DTO/lifecycle equality'
  $start = Get-StoreTime $o.startedAt; $end = Get-StoreTime $o.completedAt
  $ns = Get-StoreTime $n.startedAt; $ne = Get-StoreTime $n.completedAt
  Assert-StoreCondition ($end -ge $start -and ($end-$start).TotalMilliseconds -le 25000 -and
    $ns -ge $start -and $ne -le $end -and $ne -ge $ns -and ($ne-$ns).TotalMilliseconds -le 10000) 'collection deadline'
  $c = $o.collector; $term = $o.termination
  Assert-StoreCondition ((Test-StoreInteger $c.pid) -and $c.pid -gt 0 -and $c.startTicks -is [string] -and
    $c.startTicks -cmatch '\A[1-9][0-9]{17}\z' -and [decimal]$c.startTicks -ge ($start.UtcTicks-10000) -and
    [decimal]$c.startTicks -le ($ns.UtcTicks+10000) -and $c.programSha256 -is [string] -and
    $c.programSha256 -cmatch '\A[0-9a-f]{64}\z' -and
    (Test-StoreDataEqual $o.expectedCollector @{program=$c.program;programSha256=$c.programSha256}) -and
    $term.exitConfirmed -is [bool] -and $term.exitConfirmed -and $term.ownerRetained -is [bool] -and !$term.ownerRetained -and
    (Test-StoreInteger $term.killRequests) -and $term.killRequests -eq 0 -and
    $term.wholeTreeExitVerified -is [bool] -and !$term.wholeTreeExitVerified -and
    $term.errors -is [array] -and $term.errors.Count -eq 0 -and $o.terminationAttempts -is [array] -and
    $o.terminationAttempts.Count -eq 1 -and (Test-StoreDataEqual $o.terminationAttempts[0] $term) -and
    (Get-StoreTime $term.startedAt) -ge $start -and (Get-StoreTime $term.completedAt) -le $end -and
    (Get-StoreTime $term.completedAt) -ge (Get-StoreTime $term.startedAt)) 'collector exact lifetime/exit'
  Assert-StoreCondition ($n.kind -ceq 'owned-temp-native-observation' -and $n.requestNonce -ceq $Expected.nonce -and
    $n.ownership -ceq 'unproven-stream-association' -and $n.fileIdKind -ceq 'FILE_ID_INFO-volume64-file128-le' -and
    $n.fileTimeEpoch -ceq '1601-01-01' -and $n.root -ceq [IO.Path]::Combine($Expected.outputRoot,'temp') -and
    $n.lifecycleStatus -ceq 'measured' -and $n.lifecycleErrors -is [array] -and $n.lifecycleErrors.Count -eq 0 -and
    $n.classificationPolicy -ceq 'file-id-device-or-directory-namespace-measurement-v3') 'native identity/lifecycle'
  foreach ($key in @('fileObjectTypeVerified','handleTableScanComplete','fileCensusRechecked','processLifetimesRechecked')) {
    Assert-StoreCondition ($n.$key -is [bool] -and $n.$key) "required native recheck $key"
  }
  foreach ($key in @('unknownFileTypes','resolvedUnknownFileTypes','unresolvedUnknownFileTypes','unknownTypeIdentityMatches',
      'unknownTypeOtherFiles','unknownTypeNonFilesystemDevices','unknownTypeDirectories','inspectedOwnedHandles',
      'skippedNonFileHandles','duplicateSuccesses','duplicateFailures','otherDiskFiles','nonDiskFiles','unreadableOwnedDiskHandles')) {
    Assert-StoreCondition ((Test-StoreInteger $n.$key 8192)) "counter type/bound $key"
  }
  Assert-StoreCondition ((Test-StoreInteger $n.fileObjectTypeIndex 65535) -and $n.fileObjectTypeIndex -gt 0 -and
    $n.duplicateFailures -eq 0 -and $n.unreadableOwnedDiskHandles -eq 0 -and
    $n.unknownFileTypes -eq ($n.resolvedUnknownFileTypes+$n.unresolvedUnknownFileTypes) -and
    $n.resolvedUnknownFileTypes -eq ($n.unknownTypeIdentityMatches+$n.unknownTypeOtherFiles+$n.unknownTypeNonFilesystemDevices+$n.unknownTypeDirectories) -and
    $n.inspectedOwnedHandles -eq ($n.skippedNonFileHandles+$n.duplicateSuccesses) -and
    $n.processes -is [array] -and $n.processes.Count -gt 0 -and $n.processes.Count -le 64 -and
    $n.handles -is [array] -and $n.handles.Count -le 1024 -and $n.files -is [array] -and $n.files.Count -le 256 -and
    $n.duplicateSuccesses -eq ($n.otherDiskFiles+$n.nonDiskFiles+$n.handles.Count)) 'scan/accounting'
  $unresolved = $n.unresolvedUnknownFileTypes -gt 0
  Assert-StoreCondition ($n.complete -is [bool] -and $n.complete -eq !$unresolved -and
    (Test-StoreDataEqual $n.failureReasons $(if($unresolved){,@('classification-unresolved')}else{,@()})) -and
    $o.classificationStatus -ceq $(if($unresolved){'NOT VERIFIED'}else{'verified'})) 'classification truth/accounting'
  if ($unresolved) {
    Assert-StoreCondition ($n.phase -ceq 'partial-owned-handles' -and $n.coverage -ceq 'incomplete' -and
      $n.error -is [string] -and $n.error.Length -gt 0 -and
      !$(if($o -is [Collections.IDictionary]){$o.Contains('result')}else{$null -ne $o.PSObject.Properties['result']})) 'unresolved is not complete ownership'
  } else {
    Assert-StoreCondition ($n.phase -ceq 'complete' -and $null -eq $n.error -and
      $n.coverage -ceq 'same-snapshot-file-type-owned-handles-rechecked-not-creator-proof') 'complete coverage'
  }
  $pids = @{}
  for ($i=0; $i -lt $n.processes.Count; $i++) {
    $p = $n.processes[$i]
    Assert-StoreCondition ((Test-StoreInteger $p.pid) -and $p.pid -gt 0 -and !$pids.ContainsKey($p.pid) -and
      (Test-StoreTicks $p.startTicks) -and [decimal]$p.startTicks -ge [decimal]$Expected.startTicks -and
      (Test-StoreInteger $p.parentPid) -and (Test-StoreInteger $p.observedParentPid) -and
      ($p.parentPid -eq 0 -or $p.observedParentPid -eq $p.parentPid) -and $p.program -is [string] -and
      $p.program -ieq $Expected.program -and $p.packageFullName -ceq $Expected.packageFullName -and
      $p.tempEnvironmentVerified -is [bool] -and $p.tempEnvironmentVerified -and
      $p.environmentTemp -ceq $n.root -and $p.environmentTmp -ceq $n.root) 'held process/TEMP/environment'
    if ($i -eq 0) {
      Assert-StoreCondition ($p.pid -eq $Expected.pid -and $p.parentPid -eq 0 -and $p.startTicks -ceq $Expected.startTicks) 'root lifetime'
    } else {
      Assert-StoreCondition ($pids.ContainsKey($p.parentPid) -and
        [decimal]$p.startTicks -gt [decimal]$pids[$p.parentPid].startTicks) 'parent chain'
    }
    $pids[$p.pid] = $p
  }
  $handleKeys = @{}; $unknown = @(); $unresolvedRows = @()
  foreach ($r in $n.handles) {
    foreach ($field in @('fileType','error','fileId','deviceRequestRetained','getFileTypeWin32Error','win32Error',
        'alternateIdentity','standardFile','identityQuerySucceeded','identityWin32Error','identityRaw','identityError',
        'classificationChainValidatedAt','deviceCallStatus','deviceIoStatus','deviceReturnedBytes','deviceType','deviceCharacteristics',
        'objectName','parentStartTicks')) {
      Assert-StoreCondition ($null -ne $r.PSObject.Properties[$field]) "omitted handle field $field"
    }
    $key = "$($r.pid):$($r.handleValue)"
    Assert-StoreCondition ($null -ne $r -and !$handleKeys.ContainsKey($key) -and $r.handleValue -is [string] -and
      $r.handleValue -cmatch '\A[1-9a-f][0-9a-f]{0,15}\z' -and (Test-StoreInteger $r.objectTypeIndex) -and
      $r.objectTypeIndex -eq $n.fileObjectTypeIndex -and (Test-StoreInteger $r.grantedAccess) -and
      (Test-StoreInteger $r.attributes) -and (Test-StoreInteger $r.pid) -and $pids.ContainsKey($r.pid)) 'handle identity/types'
    $p = $pids[$r.pid]
    Assert-StoreCondition ($r.startTicks -is [string] -and (Test-StoreInteger $r.parentPid) -and
      (Test-StoreInteger $r.observedParentPid) -and $r.startTicks -ceq $p.startTicks -and $r.parentPid -ceq $p.parentPid -and
      $r.observedParentPid -ceq $p.observedParentPid -and
      (($r.parentPid -eq 0 -and $null -eq $r.parentStartTicks) -or
        ($r.parentPid -ne 0 -and $pids.ContainsKey($r.parentPid) -and $r.parentStartTicks -ceq $pids[$r.parentPid].startTicks)) -and
      (Get-StoreTime $r.beforeChainValidatedAt) -ge $ns -and
      (Get-StoreTime $r.afterChainValidatedAt) -le $ne -and
      (Get-StoreTime $r.afterChainValidatedAt) -ge (Get-StoreTime $r.beforeChainValidatedAt)) 'handle held ownership/window'
    $handleKeys[$key] = $true
    if ($r.fileType -ceq 0) { $unknown += $r }
    if ($r.outcome -ceq 'unknown-file-type') {
      Assert-StoreUnresolvedRow $n $r
      $unresolvedRows += $r
    } else {
      Assert-StorePositiveRow $n $r
    }
  }
  Assert-StoreCondition ($unknown.Count -eq $n.unknownFileTypes -and $unresolvedRows.Count -eq $n.unresolvedUnknownFileTypes -and
    @($unresolvedRows | Where-Object {$null -ne $_.objectName}).Count -le 16) 'UNKNOWN row counts'
  foreach ($pair in @(@('unknownTypeIdentityMatches','matched-file'),@('unknownTypeOtherFiles','other-identity-file'),
      @('unknownTypeNonFilesystemDevices','non-filesystem-device'),@('unknownTypeDirectories','other-directory'))) {
    Assert-StoreCondition (@($unknown | Where-Object outcome -CEQ $pair[1]).Count -eq $n.($pair[0])) 'UNKNOWN subtype accounting'
  }
  $fileIds = @{}; $paths = @{}
  foreach ($f in $n.files) {
    Assert-StoreCondition ($f.path -is [string] -and [IO.Path]::GetDirectoryName($f.path) -ceq $n.root -and
      $f.fileId -is [string] -and $f.fileId -cmatch '\A[0-9a-f]{48}\z' -and $f.fileId.Substring(16) -cne ('0'*32) -and
      !$fileIds.ContainsKey($f.fileId) -and !$paths.ContainsKey($f.path.ToLowerInvariant()) -and
      (Test-StoreInteger $f.links) -and $f.links -eq 1 -and (Test-StoreInteger $f.bytes 9007199254740991) -and
      (Test-StoreTicks $f.creationTicks) -and (Test-StoreTicks $f.writeTicks) -and (Test-StoreTicks $f.accessTicks) -and
      $f.handleOwners -is [array] -and $f.handleOwners.Count -le 64) 'filesystem census identity/metadata'
    $fileIds[$f.fileId] = $true; $paths[$f.path.ToLowerInvariant()] = $true; $owners = @{}
    foreach ($owner in $f.handleOwners) {
      Assert-StoreCondition ((($owner.PSObject.Properties.Name | Sort-Object) -join ',') -ceq 'handleValue,observedAt,pid,startTicks') 'owner fields'
      Assert-StoreCondition ((Test-StoreInteger $owner.pid) -and !$owners.ContainsKey($owner.pid) -and
        $pids.ContainsKey($owner.pid) -and $owner.startTicks -ceq $pids[$owner.pid].startTicks -and
        $owner.handleValue -is [string] -and $owner.handleValue -cmatch '\A[1-9a-f][0-9a-f]{0,15}\z' -and
        (Get-StoreTime $owner.observedAt) -ge $ns -and (Get-StoreTime $owner.observedAt) -le $ne -and
        @($n.handles | Where-Object {$_.pid -ceq $owner.pid -and $_.startTicks -ceq $owner.startTicks -and
          $_.handleValue -ceq $owner.handleValue -and $_.fileId -ceq $f.fileId}).Count -gt 0) 'file owner cross-binding'
      $owners[$owner.pid] = $true
    }
  }
  return $n
}
