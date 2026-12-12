"""Try two proposals on a disposable loopback server with synthetic users."""

import argparse
import json
import os
import socket
import subprocess as sp
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path
from urllib.request import Request, urlopen

binary = Path(__file__).resolve().parents[1] / "canvi"


def run(env, *args, fails=False):
    result = sp.run(args, check=False, env=env, capture_output=True, timeout=120)
    if bool(result.returncode) != fails:
        raise RuntimeError(
            f"unexpected exit {result.returncode} from {args[0]}: {result.stderr.decode()}"
        )
    return result.stdout


def cli(env, *args, user="owner@test", fails=False):
    return run(dict(env, CANVI_USER=user), binary, *args, fails=fails)


@contextmanager
def serve(env, store):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        addr = "127.0.0.1:" + str(sock.getsockname()[1])
    local = dict(env, CANVI_URL="http://" + addr, CANVI_T3="/bin/false")
    process = sp.Popen(
        [binary, "serve", "--addr", addr, "--data", store, "--dev-user", "owner@test"],
        env=local,
        stderr=sp.DEVNULL,
    )
    try:
        for _ in range(100):
            if process.poll() is not None:
                raise RuntimeError("temporary server failed")
            if (
                sp.run(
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


def api(env, path, payload=None, method=None):
    req = Request(
        env["CANVI_URL"] + "/api" + path,
        data=None if payload is None else json.dumps(payload).encode(),
        headers={"X-Canvi": "1", "Content-Type": "application/json"},
        method=method,
    )
    with urlopen(req, timeout=10) as response:
        return json.load(response)


def seed(env, root):
    board = (
        cli(env, "new", "whiteboard", "--title", "Release plan", "--folder", "Launch")
        .split()[1]
        .decode()
    )
    plan = {
        "kind": "note",
        "x": 80,
        "y": 80,
        "w": 220,
        "fill": "yellow",
        "text": "Hold until we can guarantee rollback.",
    }
    estimate = {
        **plan,
        "x": 360,
        "fill": "blue",
        "text": "8 min rollback from the last drill.",
    }
    for name, note in [("plan", plan), ("estimate", estimate)]:
        cli(env, "doc", "set", board, "shapes/" + name, json.dumps(note))
    cli(
        env,
        "share",
        board,
        "--grant",
        "avery@test=writer",
        "--grant",
        "blair@test=writer",
        "--grant",
        "river@test=reviewer",
    )
    api(
        env,
        "/me/context?folder=Launch",
        {
            "goals": "Review the release plan.",
            "constraints": "The rollout and rollback must fit a 30-minute window.",
            "sources": [board],
            "paused": True,
            "budget": 8192,
        },
        "PUT",
    )
    args = [
        "review",
        "open",
        board,
        "doc",
        "shapes/plan",
        "--evidence",
        "shapes/estimate",
        "--reviewer",
        "river@test",
    ]
    proposals = []
    for writer, objective, text, why in [
        (
            "avery@test",
            "Leave room for a second rollback.",
            "Start with Monday’s pilot group.",
            "The pilot takes 10 minutes. Rollback takes 8. That leaves 12 minutes in reserve.",
        ),
        (
            "blair@test",
            "Finish in one window.",
            "Roll out to everyone on Monday.",
            "A full rollout takes 20 minutes. With 8 minutes for rollback, we have 2 minutes left.",
        ),
    ]:
        against = ["--against", proposals[0]["id"]] if proposals else []
        review = json.loads(
            cli(env, *args, "--writer", writer, "--objective", objective, *against)
        )
        draft = root / "proposal.json"
        draft.write_text(json.dumps({**plan, "fill": "green", "text": text}))
        proposals.append(
            json.loads(
                cli(
                    env,
                    "review",
                    "propose",
                    board,
                    review["id"],
                    draft,
                    "--if",
                    str(review["base"]),
                    "--why",
                    why,
                    user=writer,
                )
            )
        )
    return board, proposals


def verify(env, board, proposals):
    a, b = proposals
    pair = json.loads(cli(env, "review", "compare", board, a["id"], b["id"]))
    assert [p["digest"] for p in pair] == [a["digest"], b["digest"]]
    for proposal in pair:
        scope = json.loads(
            cli(env, "inbox", "--artifact", board, user=proposal["writer"])
        )
        assert [x["review"] for x in scope["items"]] == [proposal["id"]]
    cli(
        env,
        "review",
        "ask",
        board,
        a["id"],
        "What if the drill takes longer?",
        "--at",
        a["digest"],
        user="river@test",
    )
    reply = json.loads(
        cli(
            env,
            "review",
            "wait",
            board,
            a["id"],
            "--since",
            a["updated"],
            "--seconds",
            "1",
            user=a["writer"],
        )
    )
    assert reply["changed"] and reply["review"]["messages"][-1]["kind"] == "ask"
    cli(env, "doc", "update", board, "shapes/estimate", '{"text":"15 min rollback"}')
    for proposal in pair:
        state = json.loads(cli(env, "review", "show", board, proposal["id"]))
        assert state["conflict"] and state["evidence"]["changed"]
        cli(
            env,
            "review",
            "apply",
            board,
            proposal["id"],
            "--approve",
            proposal["digest"],
            fails=True,
        )
    assert json.loads(cli(env, "doc", "get", board, "shapes/plan"))["v"] == 1
    print(
        "PASS two private proposals, writer feedback and both stale approvals refused"
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--check", action="store_true", help="run the stale evidence check and exit"
    )
    args = parser.parse_args()
    if not __debug__:
        raise SystemExit("Run with Python assertions enabled.")
    os.umask(0o077)
    with tempfile.TemporaryDirectory(prefix="canvi-demo-") as tmp:
        root = Path(tmp)
        with serve({"PATH": os.environ["PATH"], "HOME": tmp}, root / "data") as env:
            board, proposals = seed(env, root)
            if args.check:
                verify(env, board, proposals)
                return
            url = env["CANVI_URL"]
            print("Disposable demo with synthetic users. Keep this server on loopback.")
            print("Open", url + "/?inbox=1")
            print(
                "Or inspect the pilot",
                url + "/a/" + board + "?review=" + proposals[0]["id"],
            )
            print("Open Compare another proposal and select the other writer.")
            print("Try 8, 15 and 22 minutes under What if the timing changes?")
            input("Press Enter here to end the demo and remove its data. ")


if __name__ == "__main__":
    main()
