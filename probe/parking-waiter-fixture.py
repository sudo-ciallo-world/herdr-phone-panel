"""Run the production waiter with an owned test journal and harmless wake target."""
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, "X:/projects/research-build/herdr-session-parking")
import parking
import wake_launch

state = Path(sys.argv[1]).resolve()
assert state.is_relative_to(Path(__file__).resolve().parent.parent / "runtime")
record = json.loads(state.read_text(encoding="utf-8"))
assert record.get("phone_fixture") is True
pane = record["pane"]
original_herdr = parking.herdr
snapshot = original_herdr("api", "snapshot")
snapshot = snapshot.get("snapshot", snapshot)
workspace = next(w for w in snapshot["workspaces"] if w["workspace_id"] == pane["workspace_id"])
assert workspace["label"] == "PHONE-WORKFLOW-TEST"
live = original_herdr("pane", "get", pane["pane_id"])["pane"]
assert live["terminal_id"] == record["fixture_terminal"]


def scoped_herdr(*args):
    if args[:2] in (("pane", "report-agent"), ("pane", "report-agent-session"),
                   ("pane", "report-metadata"), ("pane", "release-agent")):
        assert args[2] == pane["pane_id"]
    if args[:2] == ("pane", "report-agent-session"):
        index = args.index("--")
        args = (*args[:index + 1], Path(sys.executable).name, str(Path(__file__).resolve()), str(state))
    return original_herdr(*args)


parking.herdr = scoped_herdr
if "--child" in sys.argv:
    assert sys.argv[2:] == ["--child"], "wake must not append a prompt"
    Path(record["receipt"]).write_text(json.dumps({"emptyPrompt": True}), encoding="utf-8")
    scoped_herdr("pane", "report-agent", pane["pane_id"], "--source", "custom:phone-workflow-test",
                 "--agent", "codex", "--state", "idle", "--seq", str(int(time.time() * 1000)))
    time.sleep(15)
else:
    wake_launch.wake_argv = lambda value: [sys.executable, str(Path(__file__).resolve()), str(state), "--child"]
    parking.restore_metadata = lambda value: None
    if record.get("legacy_kitty"):
        sys.stdout.write("\x1b[>31u")
        sys.stdout.flush()
        parking.console_line_mode = lambda: (sys.stdout.write("\x1b[?2004l\x1b[?25h"), sys.stdout.flush())
    parking.run_owned_waiter(state)
