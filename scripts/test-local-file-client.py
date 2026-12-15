"""Exercise a built Win32 client through Chrome's stdin/stdout protocol on Windows."""
import ctypes
from ctypes import wintypes
from datetime import datetime, timedelta, timezone
import hashlib
import json
import os
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep
from uuid import uuid4
from zipfile import ZipFile

EXTENSION = "chrome-extension://kelllbjpaknklfkgdloohkcohdceiknm/"
ORIGIN = "http://127.0.0.1:37120"


def check_desktop(executable, workspace):
    user = ctypes.windll.user32
    user.FindWindowW.restype = wintypes.HWND
    assert not user.FindWindowW("TeamAgentLocalFileGrants", None), "Close the existing client window before the GUI test"
    payload = json.dumps(workspace).encode().hex()
    with subprocess.Popen([str(executable), "--settings", payload]) as process:
        window = None
        try:
            deadline = monotonic() + 8
            while monotonic() < deadline:
                window = user.FindWindowW("TeamAgentLocalFileGrants", None)
                if window:
                    owner = wintypes.DWORD()
                    user.GetWindowThreadProcessId(window, ctypes.byref(owner))
                    if owner.value == process.pid and user.IsWindowVisible(window):
                        break
                assert process.poll() is None, "The desktop client exited before its window opened"
                sleep(0.1)
            else:
                raise AssertionError("The desktop client did not show the settings window")
        finally:
            if window and process.poll() is None:
                owner = wintypes.DWORD()
                user.GetWindowThreadProcessId(window, ctypes.byref(owner))
                if owner.value == process.pid:
                    user.PostMessageW(window, 0x10, 0, 0)
            try:
                assert process.wait(timeout=3) == 0
            except subprocess.TimeoutExpired:
                process.terminate()
                raise


def smoke(executable: Path, expected_version: str, desktop: bool):
    account = ["fixture", uuid4().hex]
    scope = hashlib.sha256("\n".join([ORIGIN, *account]).encode()).hexdigest().upper()
    directory = Path(os.environ["LOCALAPPDATA"]) / "TeamAgent/LocalFiles/grants"
    directory.mkdir(parents=True, exist_ok=True)
    grants = directory / (scope + ".json")
    workspace_file = directory.parent / "workspaces" / (scope + ".json")
    try:
        with TemporaryDirectory(prefix="team-agent-native-test-") as temporary:
            writable = Path(temporary) / "writable"
            readonly = Path(temporary) / "readonly"
            writable.mkdir()
            readonly.mkdir()
            (readonly / "test.txt").write_text("read only", encoding="utf-8")
            output_id, input_id = str(uuid4()), str(uuid4())
            grants.write_text(json.dumps([
                {"Id": output_id, "Path": str(writable), "Alias": "output", "Write": True, "Delete": True},
                {"Id": input_id, "Path": str(readonly), "Alias": "input", "Write": False, "Delete": False},
            ]), encoding="utf-8")

            def request(message):
                payload = json.dumps({"account": account, "origin": ORIGIN, **message}).encode()
                process = subprocess.run([str(executable), EXTENSION], input=struct.pack("<I", len(payload)) + payload,
                                         capture_output=True, check=True, timeout=10)
                assert len(process.stdout) > 4, process.stderr
                assert struct.unpack("<I", process.stdout[:4])[0] == len(process.stdout) - 4
                return json.loads(process.stdout[4:])

            def tool(name, operation, **kwargs):
                return request({
                    "type": "execute", "action": "local_file", "tool": name,
                    "job_id": uuid4().hex, "expires_at": (datetime.now(timezone.utc) + timedelta(seconds=40)).isoformat(),
                    "arguments": {"operation": operation, "root": output_id, **kwargs},
                })

            assert request({"type": "status"}) == {"connected": True, "version": expected_version}
            assert output_id in tool("local_file_manage", "roots")["text"]
            assert tool("local_file_manage", "mkdir", path="results")["name"]
            assert tool("local_file_manage", "read", root=input_id, path="test.txt")["text"] == "read only"
            assert "error" in tool("local_file_manage", "write", root=input_id, path="test.txt", text="denied")
            assert "error" in tool("local_file_manage", "write", path="../escape.txt", text="denied")
            assert "error" in tool("local_file_manage", "write", path="alternate.txt:stream", text="denied")
            assert tool("local_file_manage", "copy", root=input_id, path="test.txt",
                        destination_root=output_id, destination="results/copied.txt")["name"]
            assert tool("local_file_manage", "write", path="results/a.txt", text="已写入")["name"]
            assert tool("local_file_manage", "read", path="results/a.txt")["text"] == "已写入"
            assert "a.txt" in tool("local_file_manage", "list", path="results")["text"]
            assert tool("local_word", "create", path="a.docx", text="Word 内容")["name"]
            assert "Word 内容" in tool("local_word", "read", path="a.docx")["text"]
            assert tool("local_excel", "create", path="a.xlsx", sheet="数据", range="B2",
                        values=[["Excel 内容", 42, True]])["name"]
            assert "C2: 42" in tool("local_excel", "read", path="a.xlsx", sheet="数据", range="B2:D2")["text"]
            assert tool("local_powerpoint", "create", path="a.pptx", text="PPT 标题\n正文")["name"]
            assert "PPT 标题" in tool("local_powerpoint", "read", path="a.pptx", slide=1)["text"]
            for extension in ("docx", "xlsx", "pptx"):
                with ZipFile(writable / f"a.{extension}") as archive:
                    assert archive.testzip() is None
            if desktop:
                check_desktop(executable, {"account": account, "origin": ORIGIN})
            print("Native message, directory permissions, copy, text and three Office formats passed.")
    finally:
        grants.unlink(missing_ok=True)
        workspace_file.unlink(missing_ok=True)


if __name__ == "__main__":
    smoke(Path(sys.argv[1]).resolve(), sys.argv[2], "--gui" in sys.argv[3:])
