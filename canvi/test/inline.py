"""Check the conversation skill with a real CLI and a disposable Canvi store."""

import json
import os
import socket
import stat
import subprocess
import sys
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

module = Path(__file__).resolve().parents[1]
binary = module / "canvi"

helper = module.parent / "integrations/canvi-inline/scripts/source.py"


def cli(env, *args):
    return subprocess.run(
        [binary, *args], env=env, check=True, capture_output=True, timeout=15
    ).stdout


@contextmanager
def serve(env, store):
    # No node, real T3 command, external address or production profile.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        addr = "127.0.0.1:" + str(sock.getsockname()[1])
    local = dict(env, CANVI_URL="http://" + addr, CANVI_T3="/bin/false")
    process = subprocess.Popen(
        [binary, "serve", "--addr", addr, "--data", store, "--dev-user", "owner@test"],
        env=local,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError("temporary server failed")
            if (
                subprocess.run(
                    [binary, "ls"], check=False, env=local, capture_output=True
                ).returncode
                == 0
            ):
                break
            time.sleep(0.05)
        else:
            raise TimeoutError("temporary server start")
        yield local
    finally:
        process.terminate()
        process.wait(timeout=5)


def prepare(env, *args, fails=False):
    result = subprocess.run(
        [sys.executable, "-B", helper, *args],
        env=env,
        check=False,
        capture_output=True,
        text=True,
        timeout=15,
    )
    if fails:
        assert (
            result.returncode != 0
            and not result.stdout
            and "Traceback" not in result.stderr
        )
        return
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def check(root, env):
    first = root / "first.html"
    first.write_text("<h1>First</h1>")
    second = root / "second.html"
    second.write_text("<h1>Saved ✓</h1><script>throw Error('never executed')</script>")
    published = dict(
        line.split(": ", 1) for line in cli(env, "publish", first).decode().splitlines()
    )
    item = published["id"]
    user = dict(env, T3CODE_THREAD_ID="widget-reader")
    cli(user, "get", item)
    history = root / ".cache/canvi/seen.json"
    before = history.read_bytes()
    publisher = dict(env, HOME=str(root / "publisher"))
    cli(publisher, "get", item)
    cli(
        publisher,
        "publish",
        second,
        "--id",
        item,
        "--caps",
        "user",
    )
    current = prepare(user, item, "--configured")
    source = Path(current.pop("source"))
    assert current == {
        "version": 2,
        "preview": env["CANVI_URL"] + "/p/" + item,
        "type": "page",
        "capabilities": True,
        "files": 1,
    }
    assert stat.S_IMODE(source.stat().st_mode) == 0o600 and source.suffix == ".txt"
    assert source.read_bytes() == second.read_bytes()
    pinned = prepare(user, current["preview"] + "?v=1")
    assert pinned["version"] == 1 and pinned["preview"].endswith("/p/" + item + "?v=1")
    assert Path(pinned["source"]).read_bytes() == first.read_bytes()
    # Use the actual publish result even after another writer saves a newer
    # revision. An optional shortcut must not override a configured publish.
    (root / "canvi-preview").symlink_to("/bin/false")
    laptop = dict(user, PATH=str(root) + os.pathsep + user["PATH"])
    viewer = prepare(
        laptop, published["url"], "--configured", "--v", published["version"]
    )
    assert viewer["preview"] == pinned["preview"]
    assert Path(viewer["source"]).read_bytes() == first.read_bytes()
    assert history.read_bytes() == before
    refused = subprocess.run(
        ["canvi", "publish", first, "--id", item],
        env=user,
        capture_output=True,
        timeout=8,
        check=False,
    )
    assert refused.returncode and b"last saw v1" in refused.stderr
    for args in [
        (item, "--v", "3"),
        (item, "--v", "0"),
        ("../" + item,),
        ("--t3",),
        ("https://other.invalid/p/" + item,),
        (current["preview"] + "?v=1", "--v", "2"),
        (current["preview"] + "?v=1&v=2",),
        (current["preview"] + "?token=example",),
        (current["preview"] + "#fragment",),
    ]:
        prepare(user, *args, fails=True)
    prepare(dict(user, CANVI_USER="other@test"), item, "--configured", fails=True)
    demo = helper.parents[1] / "examples/strix-lake.html"
    lake = cli(env, "publish", demo).split()[1].decode()
    assert Path(prepare(user, lake)["source"]).read_bytes() == demo.read_bytes()
    doc = cli(env, "new", "doc", "--title", "Demo").split()[1].decode()
    cli(
        env,
        "publish",
        root / "empty",
        "--file",
        "project/doc.html=" + str(first),
        "--id",
        doc,
    )
    part = prepare(user, doc)
    assert (
        part["type"] == "doc"
        and Path(part["source"]).read_bytes() == first.read_bytes()
    )
    board = cli(env, "new", "whiteboard", "--title", "Board").split()[1].decode()
    view = prepare(user, board)
    assert (
        view["needs_rendered_view"]
        and view["type"] == "whiteboard"
        and "source" not in view
    )


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        (root / "empty").mkdir()
        env = {
            "PATH": str(module) + os.pathsep + os.defpath,
            "HOME": tmp,
            "TMPDIR": tmp,
        }
        with serve(env, root / "store") as local:
            check(root, local)
    print(
        "PASS inline source, file pins, access, unchanged edit base, document and live view fallback"
    )
