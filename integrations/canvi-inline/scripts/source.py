"""Read a pinned Canvi source as inert text for a conversation widget."""

import argparse
import json
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit


def read(*args, env=None):
    result = subprocess.run(args, check=False, capture_output=True, env=env, timeout=30)
    if result.returncode:
        raise ValueError(
            "Canvi could not open that page or version. Check the ID and your access."
        )
    return result.stdout


def source(page, version=None, configured=False):
    origin = None
    ident = page
    if "://" in page:
        link = urlsplit(page)
        match = re.fullmatch(r"/[ap]/([^/]+)", link.path)
        if not match or link.fragment or link.username is not None:
            raise ValueError("Expected a Canvi page or preview link")
        ident = match[1]
        origin = (link.scheme, link.netloc)
        if link.query:
            pin = re.fullmatch(r"v=([1-9][0-9]*)", link.query)
            if not pin or (version is not None and version != int(pin[1])):
                raise ValueError("Expected a single matching revision")
            version = int(pin[1])
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_.:@-]{0,127}", ident):
        raise ValueError("Expected a Canvi ID")
    if version is not None and version <= 0:
        raise ValueError("The version must be positive")
    cli = shutil.which("canvi")
    if not cli:
        raise ValueError("Put the Canvi CLI on PATH")
    shared = None if configured else shutil.which("canvi-preview")
    command = [shared] if shared else [cli, "preview"]
    pin = ["--v", str(version)] if version is not None else []
    url = urlsplit(read(*command, ident, *pin).decode().strip())
    if (
        url.path != "/p/" + ident
        or url.query != (f"v={version}" if pin else "")
        or url.fragment
        or url.username is not None
        or not url.hostname
        or not (
            url.scheme == "https"
            or url.scheme == "http"
            and url.hostname in ("localhost", "127.0.0.1", "::1")
        )
    ):
        raise ValueError("The configured Canvi preview address is invalid")
    # The shortcut or the configured CLI chooses the server. A pasted link
    # can only narrow the selection, never direct a request to another host.
    if origin is not None and origin != (url.scheme, url.netloc):
        raise ValueError("This link belongs to a different Canvi server")
    base = url._replace(path="", query="").geturl()

    # A regular, unpinned 'get' advances the agent's edit base. Isolate that
    # history, then ask the CLI to verify the file against the pinned manifest.
    with tempfile.TemporaryDirectory(prefix="canvi-read-") as scratch:
        env = dict(os.environ, HOME=scratch, CANVI_URL=base)
        if shared:
            env.pop("CANVI_USER", None)
        meta = read(cli, "get", ident, *pin, env=env).decode().split("\n")
        fields = {}
        files = set()
        for line in meta:
            name, _, value = line.partition(": ")
            if name == "file":
                files.add(value.rsplit(" (", 1)[0])
            elif name in {"id", "version", "type", "caps"}:
                fields[name] = value
        n = int(fields.get("version", "0"))
        if (
            fields.get("id") != ident
            or "type" not in fields
            or "caps" not in fields
            or n < 1
            or (version is not None and version != n)
        ):
            raise ValueError("Canvi did not return the requested revision")
        kind = fields["type"] or "page"
        info = {"preview": url.geturl(), "version": n, "type": kind}
        path = {"page": "index.html", "doc": "project/doc.html"}.get(kind)
        if path not in files:
            return dict(info, needs_rendered_view=True)
        data = read(cli, "get", ident, path, "--v", str(n), env=env)
        data.decode("utf-8")
        with tempfile.NamedTemporaryFile(
            prefix="canvi-inline-", suffix=".txt", delete=False
        ) as f:
            f.write(data)
        return dict(
            info, source=f.name, capabilities=bool(fields["caps"]), files=len(files)
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("page", help="Canvi ID, page URL or preview URL")
    parser.add_argument("--v", type=int)
    parser.add_argument(
        "--configured",
        action="store_true",
        help="Use the configured Canvi CLI even when the shared preview shortcut exists",
    )
    args = parser.parse_args()
    try:
        print(json.dumps(source(args.page, args.v, args.configured)))
    except (OSError, ValueError, subprocess.TimeoutExpired) as error:
        parser.exit(1, f"Cannot prepare inline source. {error}\n")
