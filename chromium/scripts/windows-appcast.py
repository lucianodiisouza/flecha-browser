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
import sys
from xml.sax.saxutils import escape, quoteattr


def product_version(exe):
    """The ProductVersion string of a Windows program's version resource."""
    found = re.search(
        "ProductVersion\0".encode("utf-16-le") + rb"(?:\0\0)*((?:[0-9.]\0)+)",
        exe.read_bytes(),
    )
    version = found.group(1).decode("utf-16-le") if found else ""
    if not re.fullmatch(r"\d+(\.\d+){3}", version):
        sys.exit(f"error: {exe} has no version of four numbers (found {version!r})")
    return version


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
      <sparkle:version>{product_version(exe)}</sparkle:version>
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
