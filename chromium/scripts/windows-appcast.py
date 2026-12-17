#!/usr/bin/env python3
"""Writes the update feed of a Windows release, with one item, the newest release.

make-appcast.sh runs it with the output of Sparkle's sign_update. WinSparkle compares
sparkle:version with the version of the app that runs, so it is read from the installer:
Chromium's version with Flecha's build counter as its last number.
"""

import argparse
import email.utils
import pathlib
import re
import struct
import sys
from xml.sax.saxutils import escape, quoteattr


def file_version(exe):
    """The version in a Windows program's own version resource.

    Found through the PE headers: the programs packed inside the installer have theirs too.
    """
    data = exe.read_bytes()

    def u16(at):
        return struct.unpack_from("<H", data, at)[0]

    def u32(at):
        return struct.unpack_from("<I", data, at)[0]

    try:
        pe = u32(0x3C)
        optional = pe + 24
        if data[pe : pe + 4] != b"PE\0\0" or u16(optional) != 0x20B:
            raise ValueError("not a 64-bit Windows program")
        sections = optional + u16(pe + 20)

        def offset(rva):
            for at in range(sections, sections + 40 * u16(pe + 6), 40):
                if 0 <= rva - u32(at + 12) < u32(at + 16):
                    return rva - u32(at + 12) + u32(at + 20)
            raise ValueError("a resource outside the file")

        resources = offset(u32(optional + 112 + 8 * 2))

        def child(directory, kind=None):
            count = u16(directory + 12) + u16(directory + 14)
            for at in range(directory + 16, directory + 16 + 8 * count, 8):
                if kind in (None, u32(at)):
                    return resources + (u32(at + 4) & 0x7FFFFFFF)
            raise ValueError("no version resource")

        version_type = 16  # RT_VERSION
        entry = child(child(child(resources, version_type)))
        info = offset(u32(entry))
        fixed = data.index(struct.pack("<I", 0xFEEF04BD), info, info + u32(entry + 4))
        return "{1}.{0}.{3}.{2}".format(*struct.unpack_from("<4H", data, fixed + 8))
    except (ValueError, struct.error) as error:
        sys.exit(f"error: can't read the version of {exe}: {error}")


def feed(exe, signature, prefix):
    name = re.fullmatch(r"Flecha-(\d+(?:\.\d+)+)-windows-x64\.exe", exe.name)
    if not name:
        sys.exit(f"error: {exe.name} isn't named Flecha-<version>-windows-x64.exe")
    if not re.fullmatch(r'sparkle:edSignature="[A-Za-z0-9+/=]+" length="\d+"', signature):
        sys.exit(f"error: sign_update gave no signature: {signature!r}")
    short = name.group(1)
    notes = exe.with_name(f"Flecha-{short}.html")
    description = ""
    if notes.is_file():
        description = f"\n      <description>{escape(notes.read_text(encoding='utf-8'))}</description>"
    return f"""<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle">
  <channel>
    <title>Flecha</title>
    <link>https://flecha.dev</link>
    <item>
      <title>{short}</title>
      <pubDate>{email.utils.formatdate(localtime=True)}</pubDate>
      <sparkle:version>{file_version(exe)}</sparkle:version>
      <sparkle:shortVersionString>{short}</sparkle:shortVersionString>{description}
      <enclosure url={quoteattr(prefix + exe.name)} sparkle:os="windows-x64" type="application/octet-stream" {signature}/>
    </item>
  </channel>
</rss>
"""


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("exe", type=pathlib.Path)
    parser.add_argument("--signature", required=True)
    parser.add_argument("--prefix", required=True)
    parser.add_argument("--out", type=pathlib.Path, required=True)
    options = parser.parse_args()
    options.out.write_text(
        feed(options.exe, options.signature.strip(), options.prefix), encoding="utf-8"
    )
