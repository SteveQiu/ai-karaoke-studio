import { spawn } from 'node:child_process'
import path from 'node:path'

export const MSIX_ARTIFACT_NAME = '${productName}-Setup-${version}.msix'
export const MSIX_TOOLSET = '1.1.0'
export const MSIX_KITS_SHA256 = '284f18a2fde66e6ecfbefc3065926c9bfdf641761a9e6cd2bd26e18d1e328bf7'
export const MSIX_MAKEAPPX_PATH = /^electron-builder\/win-codesign@1\.1\.0\/windows-kits-bundle-10_0_26100_0-[a-z0-9]+\/x64\/makeappx\.exe$/
export const MSIX_KITS_ARCHIVE = 'electron-builder/win-codesign@1.1.0/windows-kits-bundle-10_0_26100_0.zip'

// electron-builder's appx target passes this literal output name to MakeAppx pack /p.
export function storeBuilderArguments() {
  return ['--config.toolsets.winCodeSign', MSIX_TOOLSET]
}

export function assertMsixConfiguration(pkg) {
  const options = pkg.build?.appx
  if (![undefined, 'none', 'disposable-development-self-signed'].includes(pkg.karaokeRelease?.msixSigning)) {
    throw new Error('Unsupported approved MSIX signing policy.')
  }
  if (pkg.devDependencies?.['electron-builder'] !== '26.15.3'
    || options?.artifactName !== MSIX_ARTIFACT_NAME
    || options.minVersion !== '10.0.17763.0'
    || options.makeappxArgs !== undefined || options.customManifestPath !== undefined
    || options.customExtensionsPath !== undefined || pkg.build.appxManifestCreated !== undefined
    || options.setBuildNumber === true) {
    throw new Error('MSIX requires the reviewed builder, literal .msix output, standard manifest and validated MakeAppx arguments.')
  }
  if (typeof options.identityName !== 'string' || options.identityName === 'KaraokeStudio'
    || !/^[A-Za-z0-9.-]{3,50}$/.test(options.identityName)
    || typeof options.publisher !== 'string' || !options.publisher.startsWith('CN=')
    || options.publisher === 'CN=ms' || options.publisher !== options.publisher.trim()
    || /[<>&"'\r\n]/.test(options.publisher)
    || !/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(options.applicationId ?? '')
    || options.applicationId.length > 64
    || typeof options.displayName !== 'string' || !options.displayName.length
    || options.displayName !== options.displayName.trim()
    || options.displayName.length > 256 || /[<>&"'\r\n]/.test(options.displayName)
    || typeof options.publisherDisplayName !== 'string' || !options.publisherDisplayName.length
    || options.publisherDisplayName !== options.publisherDisplayName.trim()
    || options.publisherDisplayName.length > 256 || /[<>&"'\r\n]/.test(options.publisherDisplayName)
    || JSON.stringify(options.capabilities) !== '["runFullTrust","microphone"]') {
    throw new Error('Full MSIX packaging is blocked: configure exact reserved Partner Center build.appx.identityName and publisher, and approved application/display/capability metadata; do not invent identity.')
  }
  const parts = pkg.version.split('.').map(Number)
  if (parts.length !== 3 || parts.some(value => !Number.isInteger(value) || value < 0 || value > 65535)
    || parts[0] === 0) {
    throw new Error('MSIX Store version requires a nonzero major and three 16-bit components; revision is reserved as zero.')
  }
}

export function msixProducer(cacheSnapshot) {
  const files = cacheSnapshot.files.filter(entry => MSIX_MAKEAPPX_PATH.test(entry.path))
  const archive = cacheSnapshot.files.find(entry => entry.path === MSIX_KITS_ARCHIVE)
  if (files.length !== 1 || archive?.sha256 !== MSIX_KITS_SHA256) {
    throw new Error('Expected exactly one isolated modern x64 MakeAppx producer and its checksum-pinned SDK archive.')
  }
  return {
    tool: 'MakeAppx.exe', builderTarget: 'appx', toolset: MSIX_TOOLSET,
    kitsArchiveSha256: MSIX_KITS_SHA256, ...files[0],
  }
}

export function assertMsixIdentity(actual, pkg, version) {
  assertMsixConfiguration(pkg)
  if (actual.name !== pkg.build.appx.identityName || actual.publisher !== pkg.build.appx.publisher
    || actual.version !== `${version}.0` || actual.processorArchitecture !== 'x64'
    || actual.applicationId !== pkg.build.appx.applicationId
    || actual.displayName !== pkg.build.appx.displayName
    || actual.publisherDisplayName !== pkg.build.appx.publisherDisplayName
    || actual.minVersion !== pkg.build.appx.minVersion
    || actual.executable !== `app\\${pkg.build.productName}.exe`
    || actual.entryPoint !== 'Windows.FullTrustApplication'
    || actual.microphoneCapability !== true || actual.fullTrustCapability !== true
    || actual.desktopTarget !== true || actual.requiredAssets !== true
    || actual.blockMapVerified !== true || actual.contentTypesVerified !== true) {
    throw new Error('Actual MSIX manifest, identity, assets or block map does not match approved package metadata.')
  }
}

// Read-only inspection: never registers, installs, signs or executes package payloads.
export async function verifyActualMsix(file, pkg, version, env = process.env) {
  if (process.platform !== 'win32' || path.extname(file) !== '.msix') {
    throw new Error('Actual MSIX verification requires Windows and a .msix package.')
  }
  assertMsixConfiguration(pkg)
  const literal = file.replaceAll("'", "''")
  const script = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
function ReadXml($entry) {
  $s=[Xml.XmlReaderSettings]::new();$s.DtdProcessing='Prohibit';$s.XmlResolver=$null
  $stream=$entry.Open();$r=[Xml.XmlReader]::Create($stream,$s)
  try {$x=[Xml.XmlDocument]::new();$x.XmlResolver=$null;$x.Load($r);return ,$x}
  finally {$r.Dispose();$stream.Dispose()}
}
$z=[IO.Compression.ZipFile]::OpenRead('${literal}')
try {
  $entries=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach($e in $z.Entries) {
    $n=[Uri]::UnescapeDataString($e.FullName).Replace('\\','/')
    if($n -match '(^/|:|(^|/)\\.{1,2}(/|$)|[\\x00-\\x1f])' -or
       ($n.Split('/') | Where-Object { !$_ -or $_ -match '[. ]$' })) {throw 'Unsafe MSIX member'}
    if($entries.ContainsKey($n)){throw 'Duplicate MSIX member'};$entries.Add($n,$e)
  }
  foreach($n in @('AppxManifest.xml','AppxBlockMap.xml','[Content_Types].xml')) {
    if(!$entries.ContainsKey($n)){throw 'Missing MSIX metadata'}
  }
  $manifest=ReadXml $entries['AppxManifest.xml']
  if($manifest.DocumentElement.NamespaceURI -cne 'http://schemas.microsoft.com/appx/manifest/foundation/windows10') {
    throw 'Unexpected MSIX manifest namespace'
  }
  $ns=[Xml.XmlNamespaceManager]::new($manifest.NameTable)
  $ns.AddNamespace('f','http://schemas.microsoft.com/appx/manifest/foundation/windows10')
  $ns.AddNamespace('r','http://schemas.microsoft.com/appx/manifest/foundation/windows10/restrictedcapabilities')
  $i=@($manifest.SelectNodes('/f:Package/f:Identity',$ns))
  $a=@($manifest.SelectNodes('/f:Package/f:Applications/f:Application',$ns))
  $display=@($manifest.SelectNodes('/f:Package/f:Properties/f:DisplayName',$ns))
  $publisherDisplay=@($manifest.SelectNodes('/f:Package/f:Properties/f:PublisherDisplayName',$ns))
  $device=@($manifest.SelectNodes('/f:Package/f:Dependencies/f:TargetDeviceFamily',$ns))
  $caps=@($manifest.SelectNodes('/f:Package/f:Capabilities/*',$ns))
  if($i.Count -ne 1 -or $a.Count -ne 1 -or $display.Count -ne 1 -or $publisherDisplay.Count -ne 1 -or
     $device.Count -ne 1 -or $caps.Count -ne 2){throw 'Ambiguous MSIX manifest'}
  $executable=([string]$a[0].Executable).Replace('\\','/')
  if(!$entries.ContainsKey($executable) -or $entries[$executable].Length -le 0){throw 'Missing MSIX executable'}
  $b=ReadXml $entries['AppxBlockMap.xml']
  if($b.BlockMap.HashMethod -cne 'http://www.w3.org/2001/04/xmlenc#sha256' -or
     $b.DocumentElement.NamespaceURI -cne 'http://schemas.microsoft.com/appx/2010/blockmap'){throw 'Unsupported block map'}
  $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  foreach($f in $b.BlockMap.File) {
    $n=([string]$f.Name).Replace('\\','/')
    if(!$entries.ContainsKey($n) -or !$seen.Add($n) -or [long]$f.Size -ne $entries[$n].Length){throw 'Invalid block-map file'}
    $stream=$entries[$n].Open();$hash=[Security.Cryptography.SHA256]::Create()
    try {
      $left=$entries[$n].Length
      foreach($block in $f.Block) {
        if($left -le 0){throw 'Excess block-map block'}
        $count=[int][Math]::Min(65536,$left);$bytes=[byte[]]::new($count);$offset=0
        while($offset -lt $count){$read=$stream.Read($bytes,$offset,$count-$offset);if(!$read){throw 'Truncated MSIX'};$offset+=$read}
        if([Convert]::ToBase64String($hash.ComputeHash($bytes)) -cne [string]$block.Hash){throw 'MSIX block hash mismatch'}
        $left-=$count
      }
      if($left -ne 0){throw 'Missing block-map blocks'}
    } finally {$stream.Dispose();$hash.Dispose()}
  }
  foreach($n in $entries.Keys) {
    if($n -notin @('AppxBlockMap.xml','[Content_Types].xml','AppxSignature.p7x','AppxMetadata/CodeIntegrity.cat') -and !$seen.Contains($n)) {
      throw 'MSIX member missing from block map'
    }
  }
  $types=$null
  try {
    if($entries['[Content_Types].xml'].Length -gt 1048576){throw 'Oversized MSIX content types'}
    $types=ReadXml $entries['[Content_Types].xml']
    $root=$types.DocumentElement
    $typeNamespace='http://schemas.openxmlformats.org/package/2006/content-types'
    if($root.LocalName -cne 'Types' -or $root.NamespaceURI -cne $typeNamespace){throw 'Invalid content-types root'}
    foreach($attr in $root.Attributes) {
      if($attr.NamespaceURI -cne 'http://www.w3.org/2000/xmlns/'){throw 'Invalid content-types root attribute'}
    }
    $defaults=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
    $overrides=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($node in $root.ChildNodes) {
      if($node.NodeType -in @('Whitespace','SignificantWhitespace','Comment')){continue}
      if($node.NodeType -ne 'Element' -or $node.NamespaceURI -cne $typeNamespace -or
         $node.LocalName -cnotin @('Default','Override')){throw 'Invalid content-types declaration'}
      $keyName=if($node.LocalName -ceq 'Default'){'Extension'}else{'PartName'}
      $attributes=@($node.Attributes | Where-Object {$_.NamespaceURI -cne 'http://www.w3.org/2000/xmlns/'})
      if($attributes.Count -ne 2 -or !$node.HasAttribute($keyName) -or !$node.HasAttribute('ContentType') -or
         @($attributes | Where-Object {$_.NamespaceURI -ne '' -or $_.Name -cnotin @($keyName,'ContentType')}).Count -or
         @($node.ChildNodes | Where-Object {$_.NodeType -notin @('Whitespace','SignificantWhitespace','Comment')}).Count) {
        throw 'Malformed content-types declaration'
      }
      $key=$node.GetAttribute($keyName);$mime=$node.GetAttribute('ContentType')
      if($mime -cnotmatch '^[A-Za-z0-9!#$%&''*+.^_\\x60|~-]+/[A-Za-z0-9!#$%&''*+.^_\\x60|~-]+$') {
        throw 'Malformed content-type MIME'
      }
      if($keyName -ceq 'Extension') {
        if(!$key -or $key -match '[./\\\\%:?#\\s\\x00-\\x1f]'){throw 'Malformed content-type extension'}
        if($defaults.ContainsKey($key)){throw 'Duplicate content-type Default'}
        $defaults.Add($key,$mime)
      } else {
        if(!$key.StartsWith('/') -or $key -match '[\\\\:?#\\s\\x00-\\x1f]' -or
           $key -match '%(?![0-9A-Fa-f]{2})|%2f|%5c'){throw 'Malformed content-type part name'}
        $uri=[Uri]::new($key,[UriKind]::Relative)
        $safe=[Uri]::new($uri.GetComponents([UriComponents]::SerializationInfoString,[UriFormat]::SafeUnescaped),[UriKind]::Relative)
        $canonical=$safe.GetComponents([UriComponents]::SerializationInfoString,[UriFormat]::UriEscaped)
        if(![string]::Equals($canonical,$key,[StringComparison]::OrdinalIgnoreCase)) {
          throw 'Noncanonical content-type part name'
        }
        $part=[Uri]::UnescapeDataString($key.Substring(1))
        if($part -match '(^/|[\\\\:\\x00-\\x1f]|(^|/)\\.{1,2}(/|$))' -or
           ($part.Split('/') | Where-Object {!$_ -or $_ -match '[. ]$'})){throw 'Malformed content-type part name'}
        if($overrides.ContainsKey($part)){throw 'Duplicate content-type Override'}
        $overrides.Add($part,$mime)
      }
    }
    # OPC resolves a per-part Override first, then the case-insensitive extension Default.
    # Microsoft's MSIX ContentTypeWriter uses Default xml for the manifest and an Override for the block map.
    $requiredTypes=@{
      'AppxManifest.xml'='application/vnd.ms-appx.manifest+xml'
      'AppxBlockMap.xml'='application/vnd.ms-appx.blockmap+xml'
    }
    foreach($part in $requiredTypes.Keys) {
      $extension=[IO.Path]::GetExtension($part).Substring(1);$effective=$null
      if($overrides.ContainsKey($part)){$effective=$overrides[$part]}
      elseif($defaults.ContainsKey($extension)){$effective=$defaults[$extension]}
      if($effective -cne $requiredTypes[$part]){throw "Invalid effective content type for $part"}
    }
  } catch {
    # Only bounded XML metadata is emitted: no payload bytes, filesystem paths, XML text or extra attributes.
    function SafeTypeValue([string]$value) {
      $value=$value -replace '[^\\x20-\\x7e]','?'
      if($value.Length -gt 256){return $value.Substring(0,256)+'[truncated]'}
      return $value
    }
    $declarations=@()
    if($types) {
      $nodes=@($types.DocumentElement.ChildNodes | Where-Object {$_.NodeType -eq 'Element'})
      $declarations=@($nodes | Select-Object -First 16 | ForEach-Object {
        [ordered]@{
          element=(SafeTypeValue $_.LocalName);namespace=(SafeTypeValue $_.NamespaceURI)
          Extension=(SafeTypeValue $_.GetAttribute('Extension'))
          PartName=(SafeTypeValue $_.GetAttribute('PartName'))
          ContentType=(SafeTypeValue $_.GetAttribute('ContentType'))
        }
      })
    }
    $diagnostic=[ordered]@{
      bytes=$entries['[Content_Types].xml'].Length;parsed=[bool]$types
      root=if($types){SafeTypeValue $types.DocumentElement.LocalName}else{''}
      namespace=if($types){SafeTypeValue $types.DocumentElement.NamespaceURI}else{''}
      declarationCount=if($types){$nodes.Count}else{0};declarations=$declarations
    }
    Write-Output ('MSIX_CONTENT_TYPES_DIAGNOSTIC '+($diagnostic | ConvertTo-Json -Depth 4 -Compress))
    throw
  }
  $assets=$true
  foreach($n in @('assets/StoreLogo.png','assets/Square150x150Logo.png','assets/Square44x44Logo.png','assets/Wide310x150Logo.png')) {
    if(!$entries.ContainsKey($n) -or $entries[$n].Length -le 0){$assets=$false}
  }
  [pscustomobject]@{
    name=[string]$i[0].Name;publisher=[string]$i[0].Publisher;version=[string]$i[0].Version
    processorArchitecture=[string]$i[0].ProcessorArchitecture;applicationId=[string]$a[0].Id
    executable=[string]$a[0].Executable;entryPoint=[string]$a[0].EntryPoint
    displayName=[string]$display[0].InnerText;publisherDisplayName=[string]$publisherDisplay[0].InnerText
    minVersion=[string]$device[0].MinVersion
    microphoneCapability=[bool]$manifest.SelectSingleNode("/f:Package/f:Capabilities/f:DeviceCapability[@Name='microphone']",$ns)
    fullTrustCapability=[bool]$manifest.SelectSingleNode("/f:Package/f:Capabilities/r:Capability[@Name='runFullTrust']",$ns)
    desktopTarget=([string]$device[0].Name -ceq 'Windows.Desktop')
    requiredAssets=$assets;blockMapVerified=$true;contentTypesVerified=$true
    signaturePresent=$entries.ContainsKey('AppxSignature.p7x')
  } | ConvertTo-Json -Compress
} finally {$z.Dispose()}
`
  const output = await new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', code => {
      if (code === 0) return resolve(stdout)
      for (const line of stdout.split(/\r?\n/)) {
        if (line.startsWith('MSIX_CONTENT_TYPES_DIAGNOSTIC ')) console.error(line)
      }
      reject(new Error(`MSIX inspection failed: ${stderr.trim()}`))
    })
  })
  const actual = JSON.parse(output.trim())
  assertMsixIdentity(actual, pkg, version)
  return actual
}
