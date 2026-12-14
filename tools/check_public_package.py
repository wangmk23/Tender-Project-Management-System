"""Check the finished public ZIP before making it available for distribution."""
import argparse
import codecs
from pathlib import Path
import re
import shutil
import tempfile
from urllib.parse import unquote
import zipfile


BINARY_SUFFIXES = frozenset("""
    .exe .dll .pyd .so .pyc .wasm .zip .gz .tgz .bz2 .xz .7z .tar .pdf .docx .xlsx
    .png .jpg .jpeg .gif .bmp .ico .webp .woff .woff2 .ttf .otf .mp3 .mp4 .avi .wav
""".split())
LOCAL_PATH = re.compile(
    r"""(?ix)(?<![a-z0-9_])[a-z]:[\\/]+(?:
        users[\\/]+[^\\/:*?"<>|\r\n]+
        |系统[\\/]+(?:源码|项目系统|授权工具)(?=$|[\\/\s"'`<>|?\#)\]},;，。；：、！？（）【】《》“”‘’]|\.(?=\s|$))
    )"""
)
UNICODE_ESCAPE = re.compile(r"\\u([0-9a-fA-F]{4})")
FILE_URI = re.compile(r"""(?i)\bfile:/[^\s"'<>]+""")
WIDE_PATH_MARKERS = {
    encoding: re.compile(b"|".join(re.escape(text.encode(encoding)) for text in (":/", ":\\")))
    for encoding in ("utf-32-le", "utf-32-be", "utf-16-le", "utf-16-be")
}


def read_text(archive, info):
    if info.is_dir() or Path(info.filename).suffix.lower() in BINARY_SUFFIXES:
        return None
    data = archive.read(info)
    if data.startswith((codecs.BOM_UTF32_LE, codecs.BOM_UTF32_BE)):
        return data.decode("utf-32", errors="replace")
    if data.startswith((codecs.BOM_UTF16_LE, codecs.BOM_UTF16_BE)):
        return data.decode("utf-16", errors="replace")
    if b"\0" in data:
        # A Chinese first line gives no reliable byte-order hint. Locate a drive
        # separator aligned to a code unit, even when it appears late in the file.
        for encoding, marker in WIDE_PATH_MARKERS.items():
            width = len(":".encode(encoding))
            if any(match.start() % width == 0 for match in marker.finditer(data)):
                return data.decode(encoding, errors="replace")
        return None
    if any(byte < 9 for byte in data[:4096]):
        return None
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030", errors="replace")


def scan_archive(archive, prefix, findings):
    checked = 0
    corrupt = archive.testzip()
    if corrupt is not None:
        raise ValueError(f"Public ZIP CRC check failed: {prefix}{corrupt}")
    for info in archive.infolist():
        member = prefix + info.filename
        if not info.is_dir() and info.filename.lower().endswith(".zip"):
            with archive.open(info) as source, tempfile.TemporaryFile() as copy:
                shutil.copyfileobj(source, copy)
                copy.seek(0)
                try:
                    with zipfile.ZipFile(copy) as embedded:
                        checked += scan_archive(embedded, member + "!", findings)
                except zipfile.BadZipFile as exc:
                    raise ValueError(f"无法读取内嵌 ZIP：{member}") from exc
            continue
        content = read_text(archive, info)
        if content is None:
            continue
        checked += 1
        locations = []
        for number, line in enumerate(content.splitlines(), 1):
            if "\\u" in line:
                line = UNICODE_ESCAPE.sub(lambda match: chr(int(match[1], 16)), line)
            if r"\/" in line:
                line = line.replace(r"\/", "/")
            if "%" in line and "file:" in line.lower():
                line = FILE_URI.sub(lambda match: unquote(match[0]), line)
            if LOCAL_PATH.search(line):
                locations.append(str(number))
        if locations:
            findings.append(f"{member}:{','.join(locations)}")
    return checked


def verify_public_package(path):
    findings = []
    with zipfile.ZipFile(path) as archive:
        checked = scan_archive(archive, "", findings)
    if findings:
        raise ValueError("公开包文本含本机绝对路径，请修正后重新打包\n" + "\n".join(findings))
    return checked


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("zip", type=Path)
    try:
        count = verify_public_package(parser.parse_args().zip)
    except (OSError, ValueError, zipfile.BadZipFile) as error:
        parser.exit(1, f"{error}\n")
    print(f"ZIP CRC 通过，已核对 {count} 个文本条目。")
