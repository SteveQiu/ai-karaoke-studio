function Assert-ReleaseJsonParser {
  $parser = Get-Command Microsoft.PowerShell.Utility\ConvertFrom-Json -CommandType Cmdlet -ErrorAction Stop
  if ($PSVersionTable.PSVersion -lt [version]'7.5' -or
      !$parser.Parameters.ContainsKey('DateKind') -or
      !$parser.Parameters.ContainsKey('NoEnumerate') -or
      !$parser.Parameters['DateKind'].ParameterType.IsEnum -or
      'String' -cnotin [Enum]::GetNames($parser.Parameters['DateKind'].ParameterType)) {
    throw 'Release JSON requires PowerShell 7.5+ ConvertFrom-Json with DateKind String; no coercing fallback is permitted.'
  }
}
function ConvertFrom-ReleaseJson {
  [CmdletBinding()]
  param([Parameter(Mandatory, ValueFromPipeline)][AllowEmptyString()][string]$InputObject)
  process {
    Assert-ReleaseJsonParser
    if ([string]::IsNullOrWhiteSpace($InputObject)) { throw 'Release JSON input is empty.' }
    # Receipts bind exact raw JSON strings, including ISO-looking non-date fields.
    Microsoft.PowerShell.Utility\ConvertFrom-Json -InputObject $InputObject -DateKind String -NoEnumerate -Depth 100 -ErrorAction Stop
  }
}
Assert-ReleaseJsonParser
