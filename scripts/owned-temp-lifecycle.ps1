param([Parameter(Mandatory=$true)][string]$BindingJson,
  [Parameter(Mandatory=$true)][string]$DiagnosticNonce)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or
    $env:RUNNER_OS -cne 'Windows' -or $env:ImageOS -cne 'win22' -or !$env:ImageVersion) {
  throw 'Native packaged ownership census requires the authorized disposable Windows image.'
}
# This collector is observational. An open handle establishes a contemporaneous
# user of a file, not its creator or its association with a Chromium IO stream.
$binding = $BindingJson | ConvertFrom-Json
$storeFunctional = $false
if ($binding.PSObject.Properties['acceptanceProfile']) {
  if ($binding.acceptanceProfile -cne 'store-functional-v1' -or
      $binding.schemaVersion -cne 2 -or $binding.runId -cnotmatch '\A[1-9][0-9]*\z' -or
      $binding.runAttempt -cnotmatch '\A[1-9][0-9]*\z') { throw 'Native acceptance contract binding refused.' }
  $storeFunctional = $true
} elseif ($binding.PSObject.Properties['schemaVersion']) { throw 'Mixed native contract generation refused.' }
if ([guid]::ParseExact($DiagnosticNonce, 'D').ToString('D') -cne $DiagnosticNonce) {
  throw 'Native file-query diagnostic nonce refused.'
}
$mode = 'live-owned-handles'
if ($binding.PSObject.Properties['mode']) { $mode = $binding.mode }
if ($mode -cnotin @('live-owned-handles', 'post-stop-files') -or
    ($mode -ceq 'post-stop-files' -and
      (!$binding.PSObject.Properties['rootExitConfirmed'] -or
        $binding.rootExitConfirmed -isnot [bool] -or $binding.rootExitConfirmed -cne $true))) {
  throw 'Native census mode/exit receipt refused.'
}
$root = [IO.Path]::GetFullPath($binding.outputRoot)
$temp = Join-Path $root 'temp'
$scratch = Join-Path $root 'native-collector'
if ($PSVersionTable.PSEdition -ne 'Desktop' -or $PSVersionTable.PSVersion.Major -ne 5 -or
    ![Environment]::Is64BitProcess -or $binding.pid -le 0 -or !$binding.packageFullName -or
    $root -cne (Join-Path $binding.profile 'owned-network-output') -or
    [IO.Path]::GetFileName($binding.qaRoot) -cne 'qa' -or
    !$binding.profile.StartsWith("$($binding.qaRoot)\", [StringComparison]::Ordinal) -or
    !$root.StartsWith("$($binding.qaRoot)\", [StringComparison]::Ordinal)) { throw 'Native census binding refused.' }
foreach ($value in @($binding.qaRoot, $binding.profile, $root, $binding.program)) {
  if ($value -cnotmatch '\A[A-Za-z]:\\' -or $value.Substring(2).Contains(':') -or
      $value.Length -gt 1024 -or [IO.Path]::GetFullPath($value) -cne $value) { throw 'Native census canonical path refused.' }
}
if ($binding.packageFullName.Length -gt 256) { throw 'Native package name bound exceeded.' }
foreach ($directory in @($binding.qaRoot, $binding.profile, $root, $temp)) {
  $current = $directory
  while ([IO.Path]::GetPathRoot($current) -cne $current) {
    $item = Get-Item -LiteralPath $current -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'Native census ancestor refused.'
    }
    $current = [IO.Path]::GetDirectoryName($current)
  }
}
if (Test-Path -LiteralPath $scratch) {
  $item = Get-Item -LiteralPath $scratch -Force
  if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Native compiler scratch refused.' }
} else { $null = New-Item -ItemType Directory -Path $scratch }
$env:TMP = $scratch
$env:TEMP = $scratch
$source = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class OwnedTempCensus {
  const int MaxFiles = 256, MaxProcesses = 64, MaxHandles = 8192, MaxHandleRows = 1024,
    MaxBuffer = 64 * 1024 * 1024;
  static readonly Stopwatch Clock = new Stopwatch();
  static void Bound() { if (Clock.ElapsedMilliseconds > 8000) throw new Exception("Native census deadline exceeded."); }
  [StructLayout(LayoutKind.Sequential)] struct FileInfo {
    public uint Attributes, CreationLow, CreationHigh, AccessLow, AccessHigh, WriteLow, WriteHigh;
    public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct ProcessEntry {
    public uint Size, Usage, Pid; public IntPtr Heap; public uint Module, Threads, Parent;
    public int Priority; public uint Flags;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string Exe;
  }
  [StructLayout(LayoutKind.Sequential)] struct HandleEntry {
    public IntPtr Object, Pid, Value; public uint Access;
    public ushort CreatorIndex, Type; public uint Attributes, Reserved;
  }
  [StructLayout(LayoutKind.Sequential)] struct ProcessBasicInfo {
    public IntPtr ExitStatus, Peb, Affinity, Priority, Pid, ParentPid;
  }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint creation, uint flags, IntPtr template);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandle(IntPtr handle, out FileInfo info);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetFileInformationByHandleEx(IntPtr handle, int kind, byte[] info, uint size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern uint GetFileType(IntPtr handle);
  [DllImport("kernel32.dll", EntryPoint="SetLastError")] static extern void ClearLastError(uint error);
  [DllImport("ntdll.dll")] static extern int NtQueryVolumeInformationFile(IntPtr handle,
    IntPtr ioStatus, IntPtr info, uint size, int kind);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationFile(IntPtr handle,
    IntPtr ioStatus, IntPtr info, uint size, int kind);
  [DllImport("ntdll.dll")] static extern int NtQueryObject(IntPtr handle, int kind,
    IntPtr info, uint size, IntPtr returned);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern uint GetProcessId(IntPtr process);
  [DllImport("kernel32.dll")] static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int kind,
    out ProcessBasicInfo info, int size, out int returned);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr process, out long creation, out long exit, out long kernel, out long user);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] bytes, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsWow64Process2(IntPtr process, out ushort machine, out ushort nativeMachine);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr process, uint flags, StringBuilder name, ref uint length);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern int GetPackageFullName(IntPtr process, ref uint length, StringBuilder name);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr source, IntPtr handle, IntPtr target, out IntPtr duplicate, uint access, bool inherit, uint options);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int kind, IntPtr buffer, int size, out int needed);
  public sealed class ProcessRow {
    public uint pid, parentPid; public string startTicks, program, packageFullName;
    public string environmentTemp, environmentTmp;
    public bool tempEnvironmentVerified;
    public int environmentPageReadFallbacks;
    public List<int> environmentPageReadErrorCodes = new List<int>();
    internal IntPtr handle;
    internal ProcessRow parent;
    public uint observedParentPid;
  }
  public sealed class FileRow {
    public string path, fileId, creationTicks, writeTicks, accessTicks;
    public long bytes; public uint links;
    public List<OwnerRow> handleOwners = new List<OwnerRow>();
  }
  public sealed class OwnerRow {
    public uint pid; public string startTicks, handleValue, observedAt;
  }
  public sealed class HandleRow {
    public uint pid, parentPid, observedParentPid, grantedAccess, attributes;
    public ushort objectTypeIndex;
    public string startTicks, parentStartTicks, handleValue, operation = "DuplicateHandle",
      beforeChainValidatedAt, afterChainValidatedAt, outcome, error, fileId;
    public int? win32Error, getFileTypeWin32Error, identityWin32Error;
    public uint? fileType, deviceType, deviceCharacteristics;
    public bool? identityQuerySucceeded;
    public bool deviceRequestRetained;
    public string identityRaw, identityError, classificationChainValidatedAt,
      deviceCallStatus, deviceIoStatus, deviceReturnedBytes;
    public FileQuery alternateIdentity, standardFile;
    public List<ObjectNameQuery> objectName;
  }
  public sealed class ObjectNameQuery {
    public int attempt, informationClass=1, bufferBytes;
    public uint? returnLength;
    public string startedAt, completedAt, callStatus, bufferAddress, raw, name, error;
    public bool requestRetained;
  }
  public sealed class FileQuery {
    public int informationClass;
    public string startedAt, completedAt, callStatus, ioStatus, returnedBytes, raw;
    public bool requestRetained;
  }
  public sealed class Result {
    public string kind = "owned-temp-native-observation", ownership = "unproven-stream-association";
    public string fileIdKind = "FILE_ID_INFO-volume64-file128-le", fileTimeEpoch = "1601-01-01";
    public string startedAt, completedAt, root, error, requestNonce, phase = "root-process";
    public int? nativeErrorCode;
    public List<ProcessRow> processes = new List<ProcessRow>();
    public List<FileRow> files = new List<FileRow>();
    public List<HandleRow> handles = new List<HandleRow>();
    public int inspectedOwnedHandles, unreadableOwnedDiskHandles, duplicateFailures, duplicateSuccesses, unknownFileTypes;
    public int skippedNonFileHandles, otherDiskFiles, nonDiskFiles;
    public int resolvedUnknownFileTypes, unresolvedUnknownFileTypes,
      unknownTypeIdentityMatches, unknownTypeOtherFiles, unknownTypeNonFilesystemDevices, unknownTypeDirectories;
    public ushort fileObjectTypeIndex;
    public bool fileObjectTypeVerified;
    public string handleRows = "exact-failures-matching-files-and-all-unknown-types;other-handles-counted";
    public string classificationPolicy = "file-id-device-or-directory-namespace-measurement-v3";
    public bool complete, handleTableScanComplete, fileCensusRechecked, processLifetimesRechecked;
    public string coverage = "incomplete", duplicateOperation = "same-access/options=2/desired-access=0/inherit=false";
    public uint stoppedPid; public string stoppedStartTicks;
    public string lifecycleStatus = "failed";
    public List<string> lifecycleErrors = new List<string>(), failureReasons = new List<string>();
  }
  static string Identity(IntPtr handle) {
    byte[] id = new byte[24];
    if (!GetFileInformationByHandleEx(handle, 18, id, 24)) {
      int code=Marshal.GetLastWin32Error();
      throw new System.ComponentModel.Win32Exception(code,"Native FILE_ID_INFO unavailable.");
    }
    bool nonzero=false; for(int i=8;i<24;i++) if(id[i]!=0) nonzero=true;
    if(!nonzero) throw new Exception("Native zero file identity refused.");
    return BitConverter.ToString(id).Replace("-", "").ToLowerInvariant();
  }
  static bool UnknownIdentity(IntPtr handle, HandleRow row) {
    Bound();
    row.operation="GetFileInformationByHandleEx(FileIdInfo=18)";
    byte[] id=new byte[24];
    ClearLastError(0);
    bool success=GetFileInformationByHandleEx(handle,18,id,24);
    int code=Marshal.GetLastWin32Error();
    // Preserve raw LastError, but a successful BOOL does not define it as an error.
    row.identityQuerySucceeded=success; row.identityWin32Error=code;
    if(!success) {
      row.identityError=new System.ComponentModel.Win32Exception(code,"Native FILE_ID_INFO unavailable.").Message;
      return false;
    }
    row.identityRaw=BitConverter.ToString(id).Replace("-","").ToLowerInvariant();
    bool nonzero=false; for(int i=8;i<24;i++) if(id[i]!=0) nonzero=true;
    if(!nonzero) { row.identityError="Native zero file identity refused."; return false; }
    row.fileId=row.identityRaw;
    return true;
  }
  static bool NonFilesystemDevice(IntPtr handle, HandleRow row) {
    Bound();
    row.operation="NtQueryVolumeInformationFile(FileFsDeviceInformation=4)";
    // Handle-bound fixed-size data only: never query an object name or reopen a path.
    // Microsoft FILE_FS_DEVICE_INFORMATION / Specifying Device Types distinguish
    // NETWORK/KSEC/CRYPT_PROVIDER are not filesystem/disk device classes.
    // UNKNOWN (0x22), characteristics and error codes are never exclusion rules.
    IntPtr io=Marshal.AllocHGlobal(16), info=IntPtr.Zero;
    try {
      info=Marshal.AllocHGlobal(8);
      Marshal.WriteInt64(io,0,0x103); Marshal.WriteInt64(io,8,0);
      Marshal.WriteInt64(info,0,0);
      // A stalled native call is still bounded by the outer exact-owner 20s deadline.
      int status=NtQueryVolumeInformationFile(handle,io,info,8,4);
      // Transfer ownership BEFORE any allocating/throwing managed diagnostics.
      if(status==0x103) row.deviceRequestRetained=true;
      row.deviceCallStatus=unchecked((uint)status).ToString("x8");
      int completion;
      while(true) {
        System.Threading.Thread.MemoryBarrier();
        completion=Marshal.ReadInt32(io);
        System.Threading.Thread.MemoryBarrier();
        if(status!=0x103 || completion!=0x103) row.deviceRequestRetained=false;
        row.deviceIoStatus=unchecked((uint)completion).ToString("x8");
        row.deviceReturnedBytes=unchecked((ulong)Marshal.ReadInt64(io,8)).ToString();
        if(status!=0x103 || completion!=0x103) break;
        if(Clock.ElapsedMilliseconds>8000) {
          // A pending IRP still owns BOTH heap buffers and this duplicate.
          // Keep them alive until collector process teardown; never cancel app I/O,
          // free pending buffers, or close the duplicate underneath the request.
          row.outcome="device-query-pending-unresolved";
          throw new Exception("Native device query pending at deadline; duplicate/buffers retained until collector exit.");
        }
        System.Threading.Thread.Sleep(2);
      }
      if((status!=0 && status!=0x103) || completion!=0 || row.deviceReturnedBytes!="8") return false;
      row.deviceType=unchecked((uint)Marshal.ReadInt32(info));
      row.deviceCharacteristics=unchecked((uint)Marshal.ReadInt32(info,4));
      return row.deviceType==0x12 || row.deviceType==0x39 || row.deviceType==0x3f;
    } finally {
      if(!row.deviceRequestRetained) {
        if(info!=IntPtr.Zero) Marshal.FreeHGlobal(info);
        Marshal.FreeHGlobal(io);
      }
    }
  }
  static FileStream QueryLog;
  static string QueryLogPath, QueryNonce, QueryCollector;
  static int QueryLogBytes;
  static int ObjectNameRows;
  static void WriteQueryLog(string line) {
    byte[] bytes=Encoding.UTF8.GetBytes(line);
    if(QueryLogBytes+bytes.Length>1048576) throw new Exception("Native query diagnostic bound exceeded.");
    if(QueryLog==null) QueryLog=new FileStream(QueryLogPath,FileMode.CreateNew,FileAccess.Write,FileShare.Read);
    QueryLog.Write(bytes,0,bytes.Length); QueryLog.Flush(true);
    QueryLogBytes+=bytes.Length;
  }
  static void LogFileQuery(HandleRow row, FileQuery query, string phase) {
    string line="owned-temp-file-query-v2\t"+phase+"\t"+DateTime.UtcNow.ToString("o")+"\t"+
      QueryNonce+"\t"+QueryCollector+"\t"+row.pid+"\t"+row.startTicks+"\t"+
      row.parentPid+"\t"+row.parentStartTicks+"\t"+row.objectTypeIndex+"\t"+row.handleValue+"\t"+
      query.informationClass+"\t"+row.beforeChainValidatedAt+"\t"+row.afterChainValidatedAt+"\t"+
      row.classificationChainValidatedAt+"\t"+
      query.callStatus+"\t"+query.ioStatus+"\t"+query.returnedBytes+"\t"+query.raw+"\n";
    WriteQueryLog(line);
  }
  static void LogObjectName(HandleRow row, ObjectNameQuery query, string phase) {
    WriteQueryLog("owned-temp-object-name-v3\t"+phase+"\t"+DateTime.UtcNow.ToString("o")+"\t"+
      QueryNonce+"\t"+QueryCollector+"\t"+row.pid+"\t"+row.startTicks+"\t"+
      row.parentPid+"\t"+row.parentStartTicks+"\t"+row.objectTypeIndex+"\t"+row.handleValue+"\t"+
      "NtQueryObject\t1\t"+query.attempt+"\t"+query.bufferBytes+"\t"+query.bufferAddress+"\t"+
      row.beforeChainValidatedAt+"\t"+row.afterChainValidatedAt+"\t"+row.classificationChainValidatedAt+"\t"+
      query.callStatus+"\t"+query.returnLength+"\t"+query.requestRetained+"\t"+query.raw+"\n");
  }
  static void DecodeObjectName(ObjectNameQuery query, byte[] raw) {
    if(!query.returnLength.HasValue || query.returnLength.Value<16 || query.returnLength.Value>query.bufferBytes)
      throw new Exception("Object name returned length outside allocation.");
    int length=BitConverter.ToUInt16(raw,0), maximum=BitConverter.ToUInt16(raw,2);
    ulong pointer=BitConverter.ToUInt64(raw,8), address=Convert.ToUInt64(query.bufferAddress,16);
    if(length==0 && maximum==0 && pointer==0) { query.name=""; return; }
    if((length&1)!=0 || (maximum&1)!=0 || length>maximum || address>UInt64.MaxValue-(ulong)query.bufferBytes ||
        pointer<address+16 || (pointer&1)!=0 || pointer-address>(ulong)query.bufferBytes ||
        (ulong)maximum>(ulong)query.bufferBytes-(pointer-address) ||
        pointer-address+(ulong)length>query.returnLength.Value)
      throw new Exception("Object name UNICODE_STRING pointer/length outside returned allocation.");
    query.name=new UnicodeEncoding(false,false,true).GetString(raw,(int)(pointer-address),length);
    if(query.name.IndexOf('\0')>=0) throw new Exception("Object name contains embedded NUL.");
  }
  static void MeasureObjectName(IntPtr handle, ProcessRow owner, HandleRow row) {
    if(++ObjectNameRows>16) throw new Exception("Native object-name row bound exceeded.");
    row.operation="NtQueryObject(ObjectNameInformation=1)";
    row.objectName=new List<ObjectNameQuery>();
    int capacity=1024;
    for(int attempt=1;attempt<=2;attempt++) {
      Bound(); ValidateClassificationChain(owner,row);
      var query=new ObjectNameQuery { attempt=attempt,bufferBytes=capacity };
      row.objectName.Add(query);
      IntPtr info=IntPtr.Zero, returned=IntPtr.Zero;
      try {
        info=Marshal.AllocHGlobal(capacity); returned=Marshal.AllocHGlobal(4);
        Marshal.Copy(new byte[capacity],0,info,capacity); Marshal.WriteInt32(returned,0);
        query.bufferAddress=unchecked((ulong)info.ToInt64()).ToString("x16");
        query.startedAt=DateTime.UtcNow.ToString("o");
        // Class1 is a measurement proposal, not an endpoint exclusion contract.
        // No names, status codes, aliases or object-pointer differences prove absence.
        LogObjectName(row,query,"before"); Bound();
        int status=NtQueryObject(handle,1,info,(uint)capacity,returned);
        if(status==0x103) query.requestRetained=true;
        query.callStatus=unchecked((uint)status).ToString("x8");
        query.completedAt=DateTime.UtcNow.ToString("o");
        if(query.requestRetained) {
          LogObjectName(row,query,"after");
          throw new Exception("Unexpected pending object query; both buffers/duplicate retained until collector exit.");
        }
        query.returnLength=unchecked((uint)Marshal.ReadInt32(returned));
        byte[] raw=new byte[capacity]; Marshal.Copy(info,raw,0,capacity);
        query.raw=BitConverter.ToString(raw).Replace("-","").ToLowerInvariant();
        if(status==0) {
          try { DecodeObjectName(query,raw); }
          catch(Exception error) { query.name=null; query.error=error.Message; }
        } else query.error="Object namespace query failed; no positive namespace proof.";
        LogObjectName(row,query,"after");
        ValidateClassificationChain(owner,row);
        if(status==0) return;
        if(attempt==1 && (status==unchecked((int)0xc0000004) ||
            status==unchecked((int)0xc0000023) || status==unchecked((int)0x80000005)) &&
            query.returnLength.Value>capacity && query.returnLength.Value<=8192) {
          capacity=(int)query.returnLength.Value; continue;
        }
        return;
      } finally {
        if(!query.requestRetained) {
          if(returned!=IntPtr.Zero) Marshal.FreeHGlobal(returned);
          if(info!=IntPtr.Zero) Marshal.FreeHGlobal(info);
        }
      }
    }
  }
  static bool QueryFixedFile(IntPtr handle, HandleRow row, FileQuery query) {
    Bound();
    row.operation="NtQueryInformationFile("+(query.informationClass==59 ? "FileIdInformation=59" : "FileStandardInformation=5")+")";
    IntPtr io=Marshal.AllocHGlobal(16), info=IntPtr.Zero;
    try {
      info=Marshal.AllocHGlobal(24);
      Marshal.WriteInt64(io,0,0x103); Marshal.WriteInt64(io,8,0);
      for(int i=0;i<24;i+=8) Marshal.WriteInt64(info,i,0);
      query.startedAt=DateTime.UtcNow.ToString("o");
      // Flush the exact descriptor/class before a potentially blocking syscall.
      // The isolated collector's unchanged outer 20s owner deadline bounds stalls.
      LogFileQuery(row,query,"before"); Bound();
      int status=NtQueryInformationFile(handle,io,info,24,query.informationClass);
      if(status==0x103) query.requestRetained=true;
      query.callStatus=unchecked((uint)status).ToString("x8");
      int completion;
      while(true) {
        System.Threading.Thread.MemoryBarrier();
        completion=Marshal.ReadInt32(io);
        System.Threading.Thread.MemoryBarrier();
        if(status!=0x103 || completion!=0x103) query.requestRetained=false;
        query.ioStatus=unchecked((uint)completion).ToString("x8");
        query.returnedBytes=unchecked((ulong)Marshal.ReadInt64(io,8)).ToString();
        if(status!=0x103 || completion!=0x103) break;
        if(Clock.ElapsedMilliseconds>8000)
          throw new Exception("Native file query pending at deadline; duplicate/buffers retained until collector exit.");
        System.Threading.Thread.Sleep(2);
      }
      byte[] raw=new byte[24]; Marshal.Copy(info,raw,0,24);
      query.raw=BitConverter.ToString(raw).Replace("-","").ToLowerInvariant();
      query.completedAt=DateTime.UtcNow.ToString("o");
      LogFileQuery(row,query,"after");
      return (status==0 || status==0x103) && completion==0 && query.returnedBytes=="24";
    } finally {
      if(!query.requestRetained) {
        if(info!=IntPtr.Zero) Marshal.FreeHGlobal(info);
        Marshal.FreeHGlobal(io);
      }
    }
  }
  static bool PositiveDirectory(FileQuery query) {
    byte[] raw=new byte[24];
    for(int i=0;i<24;i++) raw[i]=Convert.ToByte(query.raw.Substring(i*2,2),16);
    // Unsupported fields can be zero. Only positive directory/type data excludes
    // the regular single-link root files, never a zero field, size or query error.
    return BitConverter.ToInt64(raw,0)>=0 && BitConverter.ToInt64(raw,8)>=0 &&
      BitConverter.ToUInt32(raw,16)>0 && raw[20]<=1 && raw[21]==1;
  }
  static bool PendingFileQuery(HandleRow row) {
    return (row.alternateIdentity!=null && row.alternateIdentity.requestRetained) ||
      (row.standardFile!=null && row.standardFile.requestRetained) ||
      (row.objectName!=null && row.objectName.Exists(q=>q.requestRetained));
  }
  static void ValidateClassificationChain(ProcessRow owner, HandleRow row) {
    try {
      ValidateChain(owner);
      row.classificationChainValidatedAt=DateTime.UtcNow.ToString("o");
    } catch(Exception error) {
      row.error=error.Message; row.outcome="classification-chain-failed";
      throw;
    }
  }
  static string Ticks(uint low, uint high) { return (((ulong)high << 32) | low).ToString(); }
  static FileRow ReadFile(string path) {
    Bound();
    if(path.Length>1024) throw new Exception("Native file path bound exceeded.");
    IntPtr h = CreateFile(path, 0x80, 7, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
    if (h == new IntPtr(-1)) throw new Exception("Native file open failed: " + Marshal.GetLastWin32Error());
    try {
      FileInfo f;
      if (GetFileType(h) != 1 || !GetFileInformationByHandle(h, out f) || (f.Attributes & 0x410) != 0 || f.Links != 1)
        throw new Exception("Native regular non-reparse single-link file required.");
      return new FileRow { path=path, fileId=Identity(h), bytes=((long)f.SizeHigh << 32) | f.SizeLow,
        links=f.Links, creationTicks=Ticks(f.CreationLow,f.CreationHigh),
        writeTicks=Ticks(f.WriteLow,f.WriteHigh), accessTicks=Ticks(f.AccessLow,f.AccessHigh) };
    } finally { CloseHandle(h); }
  }
  static long ValidateProcess(ProcessRow process) {
    Bound();
    long start, exit, kernel, user; ProcessBasicInfo info; int returned;
    int size=Marshal.SizeOf(typeof(ProcessBasicInfo));
    if (GetProcessId(process.handle)!=process.pid || WaitForSingleObject(process.handle,0)!=258 ||
        !GetProcessTimes(process.handle,out start,out exit,out kernel,out user) || exit!=0 ||
        (start+504911232000000000L).ToString()!=process.startTicks ||
        NtQueryInformationProcess(process.handle,0,out info,size,out returned)!=0 || returned!=size ||
        info.Pid.ToInt64()!=process.pid || info.ParentPid.ToInt64()!=process.observedParentPid)
      throw new Exception("Owned process lifetime/live parent relation changed or unavailable.");
    return start;
  }
  static void ValidateChain(ProcessRow process) {
    long childStart=ValidateProcess(process);
    for (int depth=0;process.parent!=null;depth++) {
      Bound();
      if (depth>=MaxProcesses || process.parent.pid!=process.parentPid)
        throw new Exception("Owned parent chain missing/overflow.");
      long parentStart=ValidateProcess(process.parent);
      // A replacement parent (or ambiguous equal creation time) cannot own this child.
      if (parentStart>=childStart) throw new Exception("Owned parent lifetime does not precede child.");
      ValidateProcess(process);
      process=process.parent; childStart=parentStart;
    }
  }
  static byte[] ReadMemory(ProcessRow process, IntPtr address, int size) {
    Bound();
    if(address.ToInt64()<65536 || size<1 || size>262144) throw new Exception("Environment memory bounds refused.");
    byte[] bytes=new byte[size]; IntPtr read;
    if(!ReadProcessMemory(process.handle,address,bytes,new IntPtr(size),out read) || read.ToInt64()!=size)
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"Held process environment read failed.");
    return bytes;
  }
  static IntPtr Pointer(ProcessRow process, IntPtr address) {
    return new IntPtr(BitConverter.ToInt64(ReadMemory(process,address,8),0));
  }
  static string EnvironmentBlock(ProcessRow process, IntPtr address) {
    var bytes=new List<byte>(); bool zero=false;
    for(int offset=0;offset<262144;) {
      Bound(); byte[] chunk;
      try { chunk=ReadMemory(process,new IntPtr(address.ToInt64()+offset),512); }
      catch(System.ComponentModel.Win32Exception error) {
        process.environmentPageReadFallbacks++;
        if(!process.environmentPageReadErrorCodes.Contains(error.NativeErrorCode))
          process.environmentPageReadErrorCodes.Add(error.NativeErrorCode);
        // A final readable UTF-16 pair can precede an unreadable page.
        chunk=ReadMemory(process,new IntPtr(address.ToInt64()+offset),2);
      }
      for(int i=0;i<chunk.Length;i+=2) {
        bool next=chunk[i]==0 && chunk[i+1]==0;
        bytes.Add(chunk[i]); bytes.Add(chunk[i+1]); offset+=2;
        if(zero && next) return Encoding.Unicode.GetString(bytes.ToArray());
        zero=next;
      }
    }
    throw new Exception("Held process environment terminator/bound exceeded.");
  }
  static void ReadTempEnvironment(ProcessRow process, string root) {
    ValidateChain(process);
    ushort machine,nativeMachine;
    if(!IsWow64Process2(process.handle,out machine,out nativeMachine))
      throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"Held process architecture query failed.");
    if(machine!=0 || nativeMachine!=0x8664)
      throw new Exception("Environment layout requires verified native x64 process.");
    ProcessBasicInfo info; int returned, size=Marshal.SizeOf(typeof(ProcessBasicInfo));
    if(NtQueryInformationProcess(process.handle,0,out info,size,out returned)!=0 || returned!=size)
      throw new Exception("Held environment PEB unavailable.");
    // Native x64 PEB.ProcessParameters and RTL_USER_PROCESS_PARAMETERS.Environment.
    // Reject unsupported architecture/layout, null pointers, changes and missing/duplicate keys.
    IntPtr parameters=Pointer(process,new IntPtr(info.Peb.ToInt64()+0x20));
    IntPtr environment=Pointer(process,new IntPtr(parameters.ToInt64()+0x80));
    string block=EnvironmentBlock(process,environment);
    foreach(string row in block.Split('\0')) {
      int split=row.IndexOf('=');
      if(split<=0) continue;
      string key=row.Substring(0,split), value=row.Substring(split+1);
      if(String.Equals(key,"TEMP",StringComparison.OrdinalIgnoreCase)) {
        if(process.environmentTemp!=null) throw new Exception("Duplicate TEMP key.");
        process.environmentTemp=value;
      }
      if(String.Equals(key,"TMP",StringComparison.OrdinalIgnoreCase)) {
        if(process.environmentTmp!=null) throw new Exception("Duplicate TMP key.");
        process.environmentTmp=value;
      }
    }
    if(Pointer(process,new IntPtr(info.Peb.ToInt64()+0x20))!=parameters ||
        Pointer(process,new IntPtr(parameters.ToInt64()+0x80))!=environment ||
        EnvironmentBlock(process,environment)!=block || process.environmentTemp!=root || process.environmentTmp!=root)
      throw new Exception("Effective held-process TEMP/TMP differs or changed.");
    ValidateChain(process); process.tempEnvironmentVerified=true;
  }
  static ProcessRow ReadProcess(uint pid, ProcessRow parent, string program, string package, long minimumTicks) {
    Bound();
    IntPtr h = OpenProcess(0x100450, false, pid);
    if (h == IntPtr.Zero) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error(),"Owned process read/duplicate access unavailable.");
    try {
      long start, exit, kernel, user; uint size=32768;
      var name = new StringBuilder((int)size);
      if (!GetProcessTimes(h,out start,out exit,out kernel,out user) || exit != 0 || start < minimumTicks ||
          !QueryFullProcessImageName(h,0,name,ref size) || !String.Equals(name.ToString(),program,StringComparison.OrdinalIgnoreCase))
        throw new Exception("Owned process lifetime/program changed.");
      size=0;
      if (GetPackageFullName(h,ref size,null) != 122 || size == 0 || size > 4096) throw new Exception("Owned package identity unavailable.");
      var pkg = new StringBuilder((int)size);
      if (GetPackageFullName(h,ref size,pkg) != 0 || pkg.ToString() != package) throw new Exception("Owned package differs.");
      ProcessBasicInfo info; int returned; int infoSize=Marshal.SizeOf(typeof(ProcessBasicInfo));
      if (NtQueryInformationProcess(h,0,out info,infoSize,out returned)!=0 || returned!=infoSize ||
          info.Pid.ToInt64()!=pid || info.ParentPid.ToInt64()<0 || info.ParentPid.ToInt64()>UInt32.MaxValue)
        throw new Exception("Native identity-bound parent observation unavailable.");
      var process=new ProcessRow { pid=pid,parentPid=parent==null ? 0u : (uint)info.ParentPid.ToInt64(),
        observedParentPid=(uint)info.ParentPid.ToInt64(),
        startTicks=(start+504911232000000000L).ToString(),
        program=name.ToString(),packageFullName=pkg.ToString(),handle=h,parent=parent };
      if (parent!=null && process.parentPid!=parent.pid) throw new Exception("Snapshot parent differs from live child parent.");
      ValidateChain(process);
      return process;
    } catch { CloseHandle(h); throw; }
  }
  static Dictionary<string,FileRow> CensusFiles(string root, Result result) {
    var byId=new Dictionary<string,FileRow>();
    result.phase="file-census";
    foreach (string path in Directory.EnumerateFileSystemEntries(root)) {
      Bound();
      if (result.files.Count>=MaxFiles) throw new Exception("Native file census overflow.");
      var file=ReadFile(path);
      if (byId.ContainsKey(file.fileId)) throw new Exception("Native identity alias refused.");
      byId.Add(file.fileId,file); result.files.Add(file);
    }
    return byId;
  }
  static void RecheckFiles(Result result) {
    result.phase="file-recheck";
    int count=0;
    foreach(string path in Directory.EnumerateFileSystemEntries(result.root)) {
      Bound(); count++;
      if(!result.files.Exists(file=>file.path==path)) throw new Exception("Native census membership changed.");
    }
    if(count!=result.files.Count) throw new Exception("Native census membership changed.");
    foreach (var file in result.files) {
      var after=ReadFile(file.path);
      if (after.fileId!=file.fileId || after.bytes!=file.bytes ||
          after.creationTicks!=file.creationTicks || after.writeTicks!=file.writeTicks)
        throw new Exception("Native file changed during census.");
    }
    result.fileCensusRechecked=true;
  }
  public static Result CollectStoppedFiles(string root, uint pid, string startTicks) {
    Clock.Restart();
    var result=new Result { kind="owned-temp-native-post-stop-files", root=root,
      stoppedPid=pid, stoppedStartTicks=startTicks, startedAt=DateTime.UtcNow.ToString("o") };
    try {
      long absolute;
      if (pid==0 || !Int64.TryParse(startTicks,System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture,out absolute) || absolute<=504911232000000000L ||
          absolute.ToString(System.Globalization.CultureInfo.InvariantCulture)!=startTicks)
        throw new Exception("Exact stopped root identity unavailable.");
      CensusFiles(root,result); RecheckFiles(result);
      result.complete=true; result.coverage="file-census-only-no-handle-or-tree-proof"; result.phase="complete";
    } catch (Exception error) { result.complete=false; result.error=error.Message; }
    result.completedAt=DateTime.UtcNow.ToString("o");
    return result;
  }
  public static Result Collect(string root, uint pid, string expectedTicks, string program, string package,
      string nonce, string diagnosticNonce) {
    Clock.Restart();
    var result = new Result { root=root,startedAt=DateTime.UtcNow.ToString("o") };
    IntPtr buffer=IntPtr.Zero, snapshot=IntPtr.Zero;
    FileStream probe=null;
    try {
      if(Guid.ParseExact(nonce,"D").ToString("D")!=nonce) throw new Exception("Native query nonce refused.");
      if(Guid.ParseExact(diagnosticNonce,"D").ToString("D")!=diagnosticNonce) throw new Exception("Native diagnostic nonce refused.");
      QueryNonce=nonce;
      using(var collector=Process.GetCurrentProcess()) {
        QueryCollector=collector.Id+"\t"+collector.StartTime.ToUniversalTime().Ticks;
        QueryLogPath=Path.Combine(Path.GetDirectoryName(root),"native-collector",
          "classification-"+diagnosticNonce+".jsonl");
      }
      long absolute;
      if (!Int64.TryParse(expectedTicks,System.Globalization.NumberStyles.None,
            System.Globalization.CultureInfo.InvariantCulture,out absolute) || absolute<=504911232000000000L ||
          absolute.ToString(System.Globalization.CultureInfo.InvariantCulture)!=expectedTicks)
        throw new Exception("Exact root start ticks unavailable.");
      long minimum=absolute-504911232000000000L;
      var main=ReadProcess(pid,null,program,package,minimum);
      result.processes.Add(main);
      if (main.startTicks!=expectedTicks) throw new Exception("Root start ticks differ.");
      result.phase="owned-tree";
      snapshot=CreateToolhelp32Snapshot(2,0);
      if (snapshot == new IntPtr(-1)) throw new Exception("Owned child snapshot unavailable.");
      var entries=new List<ProcessEntry>(); var entry=new ProcessEntry { Size=(uint)Marshal.SizeOf(typeof(ProcessEntry)) };
      if (!Process32First(snapshot,ref entry)) throw new Exception("Process snapshot read failed.");
      do { Bound(); if (entries.Count>=32768) throw new Exception("Process snapshot overflow."); entries.Add(entry); }
      while (Process32Next(snapshot,ref entry));
      if (Marshal.GetLastWin32Error()!=18) throw new Exception("Process snapshot incomplete.");
      bool added;
      do {
        added=false;
        foreach (var e in entries) {
          Bound();
          if (result.processes.Exists(p=>p.pid==e.Pid) || !result.processes.Exists(p=>p.pid==e.Parent)) continue;
          if (result.processes.Count>=MaxProcesses) throw new Exception("Owned process tree overflow.");
          var parent=result.processes.Find(p=>p.pid==e.Parent);
          long parentStart=Int64.Parse(parent.startTicks)-504911232000000000L;
          // Toolhelp is discovery only; ReadProcess must prove the live held-handle chain.
          result.processes.Add(ReadProcess(e.Pid,parent,program,package,parentStart)); added=true;
        }
      } while (added);
      var byId=CensusFiles(root,result);
      result.phase="effective-child-environment";
      foreach(var process in result.processes) ReadTempEnvironment(process,root);
      // The held known disk file and target handles must occur in the SAME snapshot.
      // This owned CREATE_NEW/DeleteOnClose probe never enters or deletes baseline storage.
      string probePath=Path.Combine(Path.GetDirectoryName(root),"native-collector",Guid.NewGuid().ToString("N")+".probe");
      probe=new FileStream(probePath,FileMode.CreateNew,FileAccess.ReadWrite,FileShare.ReadWrite|FileShare.Delete,
        1,FileOptions.DeleteOnClose);
      IntPtr probeHandle=probe.SafeFileHandle.DangerousGetHandle();
      string probeId=Identity(probeHandle);
      if(GetFileType(probeHandle)!=1) throw new Exception("Known-file type probe is not a disk file.");
      int capacity=1024*1024, needed, status;
      result.phase="owned-handles";
      while (true) {
        Bound(); buffer=Marshal.AllocHGlobal(capacity);
        status=NtQuerySystemInformation(64,buffer,capacity,out needed);
        if (status==0) break;
        Marshal.FreeHGlobal(buffer); buffer=IntPtr.Zero;
        if (status!=unchecked((int)0xc0000004) || capacity>=MaxBuffer || needed>MaxBuffer) throw new Exception("Native handle table unavailable/overflow.");
        capacity=Math.Min(MaxBuffer,Math.Max(capacity*2,needed));
      }
      long count=Marshal.ReadInt64(buffer); int stride=Marshal.SizeOf(typeof(HandleEntry));
      if (count<0 || count>(capacity-16)/stride) throw new Exception("Native handle table bounds differ.");
      uint collectorPid=(uint)Process.GetCurrentProcess().Id;
      for(long index=0;index<count;index++) {
        Bound();
        var e=(HandleEntry)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64()+16+index*stride),typeof(HandleEntry));
        if(e.Pid.ToInt64()==collectorPid && e.Value==probeHandle) {
          if(result.fileObjectTypeVerified || e.Type==0) throw new Exception("Ambiguous known-file object type.");
          result.fileObjectTypeIndex=e.Type; result.fileObjectTypeVerified=true;
        }
      }
      if(!result.fileObjectTypeVerified || Identity(probeHandle)!=probeId || GetFileType(probeHandle)!=1)
        throw new Exception("Same-snapshot known-file object type unavailable/changed.");
      for (long index=0;index<count;index++) {
        Bound();
        var e=(HandleEntry)Marshal.PtrToStructure(new IntPtr(buffer.ToInt64()+16+index*stride),typeof(HandleEntry));
        var owner=result.processes.Find(p=>(long)p.pid==e.Pid.ToInt64());
        if (owner==null) continue;
        if (++result.inspectedOwnedHandles>MaxHandles) throw new Exception("Owned handle bound exceeded.");
        if(e.Type==0) {
          if(result.handles.Count>=MaxHandleRows) throw new Exception("Native per-handle observation bound exceeded.");
          result.unknownFileTypes++; result.unresolvedUnknownFileTypes++;
          result.handles.Add(new HandleRow { pid=owner.pid,parentPid=owner.parentPid,startTicks=owner.startTicks,
            handleValue=e.Value.ToInt64().ToString("x"),objectTypeIndex=e.Type,grantedAccess=e.Access,
            attributes=e.Attributes,operation="same-snapshot-object-type-classification",
            outcome="unclassified-object-type",error="Zero object type cannot be classified as a non-file." });
          continue;
        }
        if(e.Type!=result.fileObjectTypeIndex) { result.skippedNonFileHandles++; continue; }
        if (result.handles.Count>=MaxHandleRows) throw new Exception("Native per-handle observation bound exceeded.");
        var row=new HandleRow { pid=owner.pid, parentPid=owner.parentPid, observedParentPid=owner.observedParentPid,
          startTicks=owner.startTicks, parentStartTicks=owner.parent==null ? null : owner.parent.startTicks,
          handleValue=e.Value.ToInt64().ToString("x"), objectTypeIndex=e.Type, grantedAccess=e.Access,
          attributes=e.Attributes, outcome="chain-before-pending" };
        result.handles.Add(row);
        try { ValidateChain(owner); row.beforeChainValidatedAt=DateTime.UtcNow.ToString("o"); }
        catch(Exception error) { row.error=error.Message; row.outcome="chain-before-failed"; throw; }
        IntPtr duplicate;
        if (!DuplicateHandle(owner.handle,e.Value,GetCurrentProcess(),out duplicate,0,false,2)) {
          int code=Marshal.GetLastWin32Error();
          row.win32Error=code; row.outcome="duplicate-failed"; result.duplicateFailures++;
          try { ValidateChain(owner); row.afterChainValidatedAt=DateTime.UtcNow.ToString("o"); }
          catch(Exception error) { row.error=error.Message; throw; }
          continue; // One attempt per table entry; no inferred race/protection cause or absence claim.
        }
        result.duplicateSuccesses++;
        try {
          try { ValidateChain(owner); row.afterChainValidatedAt=DateTime.UtcNow.ToString("o"); }
          catch(Exception error) { row.error=error.Message; row.outcome="chain-after-failed"; throw; }
          ClearLastError(0);
          uint fileType=GetFileType(duplicate);
          int typeError=Marshal.GetLastWin32Error();
          row.fileType=fileType;
          row.getFileTypeWin32Error=typeError;
          if(fileType==0) {
            result.unknownFileTypes++; result.unresolvedUnknownFileTypes++;
            row.win32Error=typeError; row.outcome="unknown-file-type";
            if(typeError!=0) continue;
            ValidateClassificationChain(owner,row);
            bool identified=UnknownIdentity(duplicate,row);
            ValidateClassificationChain(owner,row);
            if(!identified) {
              // A successful but zero identity is malformed, not a device proof.
              if(row.identityQuerySucceeded!=false) continue;
              ValidateClassificationChain(owner,row);
              bool device=NonFilesystemDevice(duplicate,row);
              ValidateClassificationChain(owner,row);
              if(device) {
                row.outcome="non-filesystem-device"; result.unknownTypeNonFilesystemDevices++;
              } else {
                if(row.deviceType!=0x22) continue;
                // Run17 demonstrated both file-information classes unsupported.
                // Gather new positive namespace data; keep unresolved until its
                // actual endpoint semantics have independent justification.
                MeasureObjectName(duplicate,owner,row);
                continue;
              }
            }
            if(identified) {
              FileRow match;
              row.outcome=byId.TryGetValue(row.fileId,out match) ? "matched-file" : "other-identity-file";
              if(match!=null) {
                result.unknownTypeIdentityMatches++;
                if(!match.handleOwners.Exists(p=>p.pid==owner.pid))
                  match.handleOwners.Add(new OwnerRow { pid=owner.pid,startTicks=owner.startTicks,
                    handleValue=row.handleValue,observedAt=DateTime.UtcNow.ToString("o") });
              } else result.unknownTypeOtherFiles++;
            }
            result.resolvedUnknownFileTypes++; result.unresolvedUnknownFileTypes--;
            continue; // Retain every UNKNOWN row, including exact identity/query failures.
          }
          if (fileType!=1) {
            if(fileType!=2 && fileType!=3) {
              row.outcome="unrecognized-file-type"; result.unknownFileTypes++; result.unresolvedUnknownFileTypes++;
              continue;
            }
            row.outcome="non-disk";
            result.nonDiskFiles++; result.handles.Remove(row);
            continue; // Never query pipe/object names.
          }
          string id;
          row.operation="GetFileInformationByHandleEx(FileIdInfo=18)";
          try { id=Identity(duplicate); } catch(Exception error) {
            var nativeError=error as System.ComponentModel.Win32Exception;
            if(nativeError!=null) row.win32Error=nativeError.NativeErrorCode;
            row.error=error.Message; row.outcome="disk-identity-failed"; result.unreadableOwnedDiskHandles++; continue;
          }
          FileRow f;
          row.fileId=id;
          row.outcome=byId.TryGetValue(id,out f) ? "matched-file" : "other-disk-file";
          if(f==null) { result.otherDiskFiles++; result.handles.Remove(row); }
          if (f!=null && !f.handleOwners.Exists(p=>p.pid==owner.pid))
            f.handleOwners.Add(new OwnerRow { pid=owner.pid,startTicks=owner.startTicks,handleValue=row.handleValue,
              observedAt=DateTime.UtcNow.ToString("o") });
        } finally { if(!row.deviceRequestRetained && !PendingFileQuery(row)) CloseHandle(duplicate); }
      }
      result.handleTableScanComplete=true;
      RecheckFiles(result);
      result.phase="lifetime-recheck";
      foreach (var p in result.processes) ValidateChain(p);
      result.processLifetimesRechecked=true;
      if(result.duplicateFailures!=0) result.failureReasons.Add("duplicate-failure");
      if(result.unreadableOwnedDiskHandles!=0) result.failureReasons.Add("unreadable-disk-handle");
      bool safeRows=true;
      foreach(var row in result.handles) {
        if(row.error!=null || row.deviceRequestRetained || PendingFileQuery(row) ||
          (row.fileType!=0 && row.fileType!=1) ||
          (row.fileType==0 && row.outcome=="unknown-file-type" &&
            row.getFileTypeWin32Error==0 && (row.identityQuerySucceeded!=false ||
              (row.deviceType==0x22 && (row.objectName==null || row.objectName.Count==0)))))
          safeRows=false;
      }
      if(!safeRows) result.failureReasons.Add("unsafe-handle-query");
      if(result.unknownFileTypes!=result.resolvedUnknownFileTypes+result.unresolvedUnknownFileTypes ||
          result.resolvedUnknownFileTypes!=result.unknownTypeIdentityMatches+result.unknownTypeOtherFiles+
            result.unknownTypeNonFilesystemDevices+result.unknownTypeDirectories)
        result.failureReasons.Add("invalid-handle-accounting");
      if(result.failureReasons.Count==0) result.lifecycleStatus="measured";
      else result.lifecycleErrors.Add("Mandatory native lifecycle collection or safe handle scan failed.");
      if(result.unresolvedUnknownFileTypes!=0) result.failureReasons.Add("classification-unresolved");
      result.complete=result.duplicateFailures==0 && result.unreadableOwnedDiskHandles==0 &&
        result.unresolvedUnknownFileTypes==0 && result.unknownFileTypes==result.resolvedUnknownFileTypes &&
        result.resolvedUnknownFileTypes==result.unknownTypeIdentityMatches+result.unknownTypeOtherFiles+
          result.unknownTypeNonFilesystemDevices+result.unknownTypeDirectories;
      result.coverage=result.complete ? "same-snapshot-file-type-owned-handles-rechecked-not-creator-proof" : "incomplete";
      result.phase=result.complete ? "complete" : "partial-owned-handles";
      if(!result.complete) result.error="Native owned handle coverage incomplete; exact per-handle observations retained.";
      result.completedAt=DateTime.UtcNow.ToString("o");
      return result;
    } catch (Exception error) {
      result.complete=false; result.error=error.Message;
      result.lifecycleStatus="failed"; result.lifecycleErrors.Add(error.Message);
      result.failureReasons.Add("collection-failed");
      var nativeError=error as System.ComponentModel.Win32Exception;
      if(nativeError!=null) result.nativeErrorCode=nativeError.NativeErrorCode;
      result.completedAt=DateTime.UtcNow.ToString("o");
      return result;
    } finally {
      if(QueryLog!=null) QueryLog.Dispose();
      foreach(var p in result.processes) if(p.handle!=IntPtr.Zero) CloseHandle(p.handle);
      if(probe!=null) probe.Dispose();
      if(buffer!=IntPtr.Zero) Marshal.FreeHGlobal(buffer);
      if(snapshot!=IntPtr.Zero && snapshot!=new IntPtr(-1)) CloseHandle(snapshot);
    }
  }
}
'@
Add-Type -TypeDefinition $source -Language CSharp
if ($mode -ceq 'post-stop-files') {
  $result = [OwnedTempCensus]::CollectStoppedFiles($temp, [uint32]$binding.pid, [string]$binding.startTicks)
} else {
  $result = [OwnedTempCensus]::Collect($temp, [uint32]$binding.pid, [string]$binding.startTicks,
    [string]$binding.program, [string]$binding.packageFullName, [string]$binding.nonce, $DiagnosticNonce)
}
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$result.requestNonce = [string]$binding.nonce
$output = [ordered]@{}
foreach ($property in $result.PSObject.Properties) {
  if (($storeFunctional -and $mode -ceq 'live-owned-handles') -or
      $property.Name -cnotin @('lifecycleStatus','lifecycleErrors','failureReasons')) {
    $output[$property.Name] = $property.Value
  }
}
if ($storeFunctional) {
  $output.schemaVersion = 2; $output.acceptanceProfile = $binding.acceptanceProfile
  $output.runId = $binding.runId; $output.runAttempt = $binding.runAttempt
}
[Console]::Out.WriteLine(($output | ConvertTo-Json -Depth 8 -Compress))
