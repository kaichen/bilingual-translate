"""核对 Chrome 打包的 CRX3 签名、扩展 ID、版本与 ZIP 文件内容。只读取公开的发布产物。"""

import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile


def require(ok, message):
    if not ok:
        raise ValueError(message)


def fields(data):
    # Chrome --pack-extension 生成的 CRX3 头只用 protobuf 的长度分隔字段。
    offset = 0

    def number():
        nonlocal offset
        value = 0
        for shift in range(0, 35, 7):
            require(offset < len(data), "CRX 头被截断")
            byte = data[offset]
            offset += 1
            value |= (byte & 127) << shift
            if byte < 128:
                return value
        raise ValueError("CRX 字段长度无效")

    result = {}
    while offset < len(data):
        tag = number()
        size = number()
        require(tag & 7 == 2 and offset + size <= len(data), "CRX 字段无效")
        result[tag >> 3] = data[offset:offset + size]
        offset += size
    return result


def verify_crx(data):
    require(data[:8] == b"Cr24\x03\0\0\0", "需要 CRX3 文件")
    end = 12 + int.from_bytes(data[8:12], "little")
    require(12 < end < len(data), "CRX 头长度无效")
    header = fields(data[12:end])
    proof = fields(header[2])
    signed = header[10000]
    public_key, signature = proof[1], proof[2]
    digest = hashlib.sha256(public_key).digest()[:16]
    require(fields(signed)[1] == digest, "公钥和 CRX 声明的 ID 不一致")
    extension_id = "".join(chr(ord("a") + int(n, 16)) for n in digest.hex())
    with tempfile.TemporaryDirectory() as tmp:
        key, sig = Path(tmp) / "public.der", Path(tmp) / "signature"
        key.write_bytes(public_key)
        sig.write_bytes(signature)
        subprocess.run([
            "openssl", "dgst", "-sha256", "-verify", str(key), "-keyform", "DER", "-signature", str(sig)
        ], input=b"CRX3 SignedData\0" + len(signed).to_bytes(4, "little") + signed + data[end:], check=True)
    return extension_id, data[end:]


def contents(data):
    files = {}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for item in archive.infolist():
            if item.is_dir():
                continue
            name = item.filename
            require(name not in files and not name.lower().endswith((".pem", ".key")), "包内存在重复文件或密钥")
            files[name] = archive.read(item)
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag")
    parser.add_argument("zip", type=Path)
    parser.add_argument("crx", type=Path)
    parser.add_argument("--directory", type=Path)
    parser.add_argument("--expected-id")
    args = parser.parse_args()
    extension_id, payload = verify_crx(args.crx.read_bytes())
    if args.expected_id:
        require(extension_id == args.expected_id, f"签名扩展 ID 发生变化，实际为 {extension_id}")
    files = contents(args.zip.read_bytes())
    require(files == contents(payload), "ZIP 和 CRX 的内容不一致")
    if args.directory:
        built = {p.relative_to(args.directory).as_posix(): p.read_bytes()
                 for p in args.directory.rglob("*") if p.is_file()}
        require(files == built, "发布包与浏览器实测的构建目录不一致")
    manifest = json.loads(files["manifest.json"])
    version = ".".join(str(int(n)) for n in args.tag.split("."))
    require(manifest["manifest_version"] == 3 and manifest["version"] == version
            and manifest.get("version_name", version) == args.tag, "版本号与 tag 不一致")
    print(f"CRX3 验签通过，ID {extension_id}，版本 {args.tag}，{len(files)} 个文件一致")


if __name__ == "__main__":
    main()
