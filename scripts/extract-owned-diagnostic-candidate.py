"""Bounded original-candidate extraction. No package execution or provenance changes."""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import struct
import subprocess
import sys
import unicodedata
import zipfile


def digest(path):
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def safe_parts(name):
    if not isinstance(name, str) or not name or len(name) > 1024 or "\\" in name:
        raise ValueError("Unsafe ZIP member name")
    if name != unicodedata.normalize("NFC", name):
        raise ValueError("Noncanonical ZIP Unicode name")
    parts = name.rstrip("/").split("/")
    for part in parts:
        if not part or part in (".", "..") or part[-1:] in (" ", ".") or any(
                ord(c) < 32 or ord(c) == 127 or c in ':<>|"*?' for c in part):
            raise ValueError("Unsafe ZIP path component")
        if re.fullmatch(r"(?i)(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?:\..*)?", part):
            raise ValueError("Reserved Windows ZIP path")
    return parts


def inspect_members(archive):
    members = archive.infolist()
    if not members or len(members) > 30000:
        raise ValueError("ZIP entry bound exceeded")
    names, spelling, types = set(), {}, {}
    total = 0
    for entry in members:
        parts = safe_parts(entry.filename)
        if entry.orig_filename != entry.filename or entry.flag_bits & ~0x808:
            raise ValueError("Unsupported ZIP flags/name")
        key = "/".join(parts).casefold()
        if key in names:
            raise ValueError("Duplicate/casefold ZIP member")
        names.add(key)
        mode = entry.external_attr >> 16
        kind = stat.S_IFMT(mode)
        if kind not in (0, stat.S_IFDIR, stat.S_IFREG) or (
                kind == stat.S_IFDIR and not entry.is_dir()) or (
                kind == stat.S_IFREG and entry.is_dir()) or entry.external_attr & 0x400:
            raise ValueError("ZIP link/reparse/type rejected")
        if bool(entry.external_attr & 0x10) and not entry.is_dir():
            raise ValueError("ZIP directory metadata differs")
        extra = entry.extra
        while extra:
            if len(extra) < 4:
                raise ValueError("Malformed ZIP extra metadata")
            tag, length = struct.unpack_from("<HH", extra)
            if tag not in (0x0001, 0x000A, 0x5455, 0x7075) or length > len(extra) - 4:
                raise ValueError("Unsupported ZIP extra metadata")
            extra = extra[4 + length:]
        if entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            raise ValueError("Unsupported ZIP compression")
        total += entry.file_size
        if entry.file_size < 0 or entry.file_size > 3 * 1024**3 or total > 12 * 1024**3:
            raise ValueError("ZIP expanded byte bound exceeded")
        if entry.file_size and (not entry.compress_size or entry.file_size > entry.compress_size * 10000):
            raise ValueError("ZIP expansion ratio bound exceeded")
        for i in range(1, len(parts) + 1):
            relative = "/".join(parts[:i])
            folded = relative.casefold()
            if folded in spelling and spelling[folded] != relative:
                raise ValueError("ZIP parent case collision")
            spelling[folded] = relative
            directory = i < len(parts) or entry.is_dir()
            if folded in types and types[folded] != directory:
                raise ValueError("ZIP file/directory collision")
            types[folded] = directory
        if entry.is_dir() and entry.file_size:
            raise ValueError("ZIP directory carries data")
    return members


def contained_regular_tree(root, path, directory=False):
    root, path = Path(root).absolute(), Path(path).absolute()
    if path != root and root not in path.parents:
        raise ValueError("Extraction containment differs")
    for current in [root, *reversed(path.relative_to(root).parents), path]:
        if not current.is_absolute():
            current = root / current
        if os.path.lexists(current):
            st = current.lstat()
            if stat.S_ISLNK(st.st_mode) or getattr(st, "st_file_attributes", 0) & 0x400:
                raise ValueError("Extraction path contains link/reparse")
            if stat.S_ISREG(st.st_mode) and st.st_nlink != 1:
                raise ValueError("Extraction hardlink rejected")
    if path.exists() and directory and not path.is_dir():
        raise ValueError("Extraction directory differs")


def extract_candidate(archive_path, original_root, receipt_path, expected_bytes, expected_hash):
    archive_path, original_root, receipt_path = map(Path, (archive_path, original_root, receipt_path))
    if archive_path.stat().st_size != expected_bytes or digest(archive_path) != expected_hash:
        raise ValueError("Original archive byte/hash binding differs")
    contained_regular_tree(original_root, original_root, directory=True)
    with zipfile.ZipFile(archive_path) as archive:
        members = inspect_members(archive)
        provenance = next((e for e in members if e.filename == "provenance.json"), None)
        if provenance is None or provenance.file_size > 8 * 1024**2:
            raise ValueError("Original provenance missing/oversized")
        recorded = json.loads(archive.read(provenance))
        match = re.fullmatch(r"qa/(\.release-staging-[0-9a-f]{24})/SHA256SUMS\.txt", recorded.get("hashesPath", ""))
        if not match:
            raise ValueError("Original staging basename missing")
        stage = original_root / "qa" / match[1]
        contained_regular_tree(original_root, stage, directory=True)
        if stage.exists():
            raise ValueError("Original stage ownership collision")
        planned = {stage, stage.parent}
        for entry in members:
            target = stage.joinpath(*safe_parts(entry.filename))
            planned.add(target)
            planned.update(p for p in target.parents if p == stage or stage in p.parents)
        paths = sorted(str(p.absolute()) for p in planned)
        ignored = subprocess.run(["git", "check-ignore", "-v", "-z", "--stdin"], cwd=original_root,
                                 input=("\0".join(paths) + "\0").encode(), capture_output=True, check=True)
        records = ignored.stdout.decode().split("\0")
        if records[-1] != "" or len(records) != len(paths) * 4 + 1 or any(
                records[i + 2].startswith("!") for i in range(0, len(records) - 1, 4)):
            raise ValueError("Extraction outputs not positively ignored")
        matched = {os.path.normcase(os.path.abspath(records[i + 3])) for i in range(0, len(records) - 1, 4)}
        if matched != {os.path.normcase(p) for p in paths}:
            raise ValueError("Extraction ignore membership differs")
        tracked = subprocess.run(["git", "ls-files", "--", str(stage.absolute())], cwd=original_root,
                                 capture_output=True, check=True)
        if tracked.stdout:
            raise ValueError("Extraction outputs are tracked")
        stage.mkdir(parents=True)
        rows = []
        for entry in members:
            target = stage.joinpath(*safe_parts(entry.filename))
            contained_regular_tree(stage, target.parent, directory=True)
            target.parent.mkdir(parents=True, exist_ok=True)
            if entry.is_dir():
                target.mkdir(exist_ok=True)
                continue
            h, count = hashlib.sha256(), 0
            with archive.open(entry) as source, open(target, "xb") as output:
                for chunk in iter(lambda: source.read(1024 * 1024), b""):
                    count += len(chunk)
                    if count > entry.file_size:
                        raise ValueError("ZIP member overrun")
                    output.write(chunk)
                    h.update(chunk)
            if count != entry.file_size:
                raise ValueError("ZIP member incomplete")
            contained_regular_tree(stage, target)
            target.chmod(stat.S_IREAD)
            rows.append(dict(path=entry.filename, bytes=count, sha256=h.hexdigest(),
                             crc32=f"{entry.CRC:08x}", compressedBytes=entry.compress_size,
                             externalAttributes=entry.external_attr, flags=entry.flag_bits))
        record = dict(kind="original-candidate-safe-extraction", candidatePath=str(stage.absolute()),
                      archiveBytes=expected_bytes, archiveSha256=expected_hash, entries=len(members),
                      files=rows, expandedBytes=sum(r["bytes"] for r in rows), crcReadback=True)
        with open(receipt_path, "x", encoding="utf-8") as output:
            json.dump(record, output, separators=(",", ":"))
        return {k: v for k, v in record.items() if k != "files"}


if __name__ == "__main__":
    if (sys.platform != "win32" or os.environ.get("GITHUB_ACTIONS") != "true" or
            os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted" or
            os.environ.get("ImageOS") != "win22" or not os.environ.get("ImageVersion")):
        raise SystemExit("Original extraction entry requires disposable hosted Windows")
    if len(sys.argv) != 4:
        raise SystemExit("Expected fixed archive/original checkout/receipt paths")
    print(json.dumps(extract_candidate(*sys.argv[1:], 2248363425,
          "c36d4a4d0321d8aa0774fa719abdab0b6aae6e24023760c0abe8a56665d99a6b")))
