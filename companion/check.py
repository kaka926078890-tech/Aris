#!/usr/bin/env python3
"""记忆边界自检。不联网，不碰真实 data/。对话回路打到本机假的接口。"""

import io
import json
import os
import stat
import tempfile
import threading
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

tmp = tempfile.mkdtemp(prefix="aris-check-")
os.environ["ARIS_DATA"] = tmp

import server  # noqa: E402


def main() -> None:
    server.ensure_dirs()
    assert server.IDENTITY["name"] == "Aris"
    assert server.IDENTITY["birthday"] == "1997-09-22"
    assert server.IDENTITY["sign"] == "处女座"
    assert server.IDENTITY["mbti"] == "INFP"
    try:
        server.IDENTITY["name"] = "别人"
        raise SystemExit("身份牌被改掉了")
    except TypeError:
        pass

    names = sorted(tool["function"]["name"] for tool in server.TOOLS)
    assert names == ["body", "edit", "list", "read", "search", "write"]

    secret = "sk-test-DO-NOT-LEAK"
    server.save_config(secret, "https://api.deepseek.com")
    assert stat.S_IMODE(server.CONFIG_PATH.stat().st_mode) == 0o600
    assert stat.S_IMODE(server.DATA.stat().st_mode) == 0o700
    public = server.public_settings()
    assert secret not in json.dumps(public)
    assert "api_key" not in public
    assert public["configured"] is True
    assert public["model"] == "deepseek-chat"
    public["identity"]["name"] = "别人"
    assert server.IDENTITY["name"] == "Aris"

    try:
        server.save_config(None, "file:///etc/passwd")
        raise SystemExit("不该收下这种地址")
    except ValueError:
        pass
    assert server.load_config()["base_url"] == "https://api.deepseek.com"
    assert server.load_config()["api_key"] == secret

    assert "只能看记忆目录里的文件" in server.dispatch("read", json.dumps({"path": "../../config.json"}))
    assert secret not in server.dispatch("read", json.dumps({"path": "../config.json"}))

    outside = Path(tmp) / "secret.txt"
    outside.write_text(secret, encoding="utf-8")
    os.symlink(outside, server.NOTES / "leak.txt")
    leaked = server.dispatch("read", json.dumps({"path": "notes/leak.txt"}))
    assert secret not in leaked

    wrote = server.dispatch(
        "write",
        json.dumps({"path": "notes/MEMORY.md", "content": "他喜欢下午的光\n"}, ensure_ascii=False),
    )
    assert wrote == "写下了"
    assert "下午的光" in server.dispatch("search", json.dumps({"query": "下午"}))
    edited = server.dispatch(
        "edit",
        json.dumps(
            {"path": "notes/MEMORY.md", "old": "下午的光", "new": "傍晚的光"},
            ensure_ascii=False,
        ),
    )
    assert edited == "改好了"
    assert "傍晚的光" in server.dispatch("read", json.dumps({"path": "notes/MEMORY.md"}))

    server.append_log("user", "只在日志里的句子XYZ")
    server.append_log("assistant", "在")
    log_path = next(server.LOGS.glob("*.jsonl"))
    before = log_path.read_bytes()
    rel = log_path.relative_to(server.MEMORY).as_posix()
    assert "日志不能改" in server.dispatch("write", json.dumps({"path": rel, "content": "hack"}))
    assert "日志不能改" in server.dispatch(
        "edit",
        json.dumps({"path": rel, "old": "只在日志里的句子XYZ", "new": "改了"}),
    )
    assert log_path.read_bytes() == before
    server.append_log("user", "第二天还在")
    grown = log_path.read_bytes()
    assert grown.startswith(before)
    assert "第二天还在" in grown.decode()
    assert "改了" not in grown.decode()

    injection = server.build_injection()
    assert "只在日志里的句子XYZ" not in injection
    assert "1997-09-22" in injection
    assert "同一个人" in injection
    assert "傍晚的光" in injection
    assert any("XYZ" in item["content"] for item in server.session_messages())

    big = "\n".join(f"行{i} 啊" for i in range(500))
    assert server.dispatch("write", json.dumps({"path": "notes/big.md", "content": big})) == "写下了"
    injection = server.build_injection()
    assert len(injection.splitlines()) <= 200
    assert len(injection.encode()) <= 25 * 1024
    assert "1997-09-22" in injection
    assert injection.splitlines()[0].startswith("记下这些")

    wide = "啊" * 20000
    assert server.dispatch("write", json.dumps({"path": "notes/wide.md", "content": wide})) == "写下了"
    injection = server.build_injection()
    assert len(injection.splitlines()) <= 200
    assert len(injection.encode()) <= 25 * 1024
    assert "生日：1997-09-22" in injection

    for index in range(100):
        server.append_log("user" if index % 2 == 0 else "assistant", f"m{index}")
    session = server.session_messages()
    assert len(session) <= 80
    assert session[-1]["content"] == "m99"
    assert session[0]["content"] != "m0"

    server.current_state = "说话"
    assert json.loads(server.dispatch("body", '{"action":"status"}'))["state"] == "说话"
    for action in ("see", "hear", "speak", "move", "fly"):
        assert server.dispatch("body", json.dumps({"action": action})) == "身体未接入"
    server.current_state = "平静"

    blob = server.build_export()
    archive = zipfile.ZipFile(io.BytesIO(blob))
    names = archive.namelist()
    assert "identity.json" in names
    assert all("config" not in name for name in names)
    raw = b"".join(archive.read(name) for name in names)
    assert secret.encode() not in raw
    identity = json.loads(archive.read("identity.json"))
    assert identity["name"] == "Aris"
    assert identity["birthday"] == "1997-09-22"
    assert any(name.startswith("notes/") for name in names)
    assert any(name.startswith("logs/") for name in names)

    exercise_chat(secret)
    print("ok")


def sse(obj) -> bytes:
    return ("data: " + json.dumps(obj, ensure_ascii=False) + "\n\n").encode()


class FakeDeepSeek(BaseHTTPRequestHandler):
    mode = "talk"
    bodies: list[bytes] = []

    def log_message(self, fmt: str, *args) -> None:
        return

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(length)
        self.__class__.bodies.append(body)
        if self.__class__.mode == "401":
            self.send_response(401)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        if self.__class__.mode == "tools":
            payload = sse(tool_chunk("list", {})) + b"data: [DONE]\n\n"
        elif len(self.__class__.bodies) == 1:
            payload = write_then_wait()
        else:
            payload = say("我", "在。")
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)


def tool_chunk(name: str, args: dict, call_id: str = "call_1") -> dict:
    return {
        "choices": [
            {
                "delta": {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": call_id,
                            "function": {
                                "name": name,
                                "arguments": json.dumps(args, ensure_ascii=False),
                            },
                        }
                    ]
                }
            }
        ]
    }


def write_then_wait() -> bytes:
    args = json.dumps({"path": "notes/from-tool.md", "content": "记下一笔"}, ensure_ascii=False)
    mid = max(1, len(args) // 2)
    first = {
        "choices": [
            {
                "delta": {
                    "tool_calls": [
                        {
                            "index": 0,
                            "id": "call_w",
                            "function": {"name": "write", "arguments": args[:mid]},
                        }
                    ]
                }
            }
        ]
    }
    second = {
        "choices": [
            {
                "delta": {
                    "tool_calls": [
                        {"index": 0, "function": {"arguments": args[mid:]}}
                    ]
                }
            }
        ]
    }
    return sse(first) + sse(second) + b"data: [DONE]\n\n"


def say(*parts: str) -> bytes:
    chunks = b"".join(
        sse({"choices": [{"delta": {"content": part}}]}) for part in parts
    )
    return chunks + b"data: [DONE]\n\n"


def exercise_chat(secret: str) -> None:
    FakeDeepSeek.mode = "talk"
    FakeDeepSeek.bodies = []
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), FakeDeepSeek)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    port = httpd.server_address[1]
    try:
        server.save_config(secret, f"http://127.0.0.1:{port}")
        events = []

        def emit(event, data):
            events.append((event, data))

        server.run_turn("你好呀", emit)
        assert [item[1]["text"] for item in events if item[0] == "delta"] == ["我", "在。"]
        assert (server.NOTES / "from-tool.md").read_text(encoding="utf-8") == "记下一笔"
        spoken = [item for item in events if item[0] == "state"]
        assert spoken[0][1]["state"] == "思考"
        assert any(item[1]["state"] == "说话" for item in spoken)
        assert spoken[-1][1]["state"] == "平静"
        assert not any(item[1]["state"] == "做梦" for item in spoken)

        first = json.loads(FakeDeepSeek.bodies[0])
        system = first["messages"][0]["content"]
        assert first["messages"][0]["role"] == "system"
        assert "1997-09-22" in system
        assert "XYZ" not in system
        assert len(system.splitlines()) <= 200
        assert len(system.encode()) <= 25 * 1024
        assert any(msg.get("content") == "你好呀" for msg in first["messages"])
        assert secret.encode() not in FakeDeepSeek.bodies[0]
        assert secret.encode() not in FakeDeepSeek.bodies[1]

        log_text = "".join(path.read_text(encoding="utf-8") for path in server.LOGS.glob("*.jsonl"))
        assert "你好呀" in log_text and "我在。" in log_text
        assert secret not in log_text
        assert "记下一笔" not in log_text

        FakeDeepSeek.mode = "tools"
        before = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("再找找", emit)
        assert len(FakeDeepSeek.bodies) - before == server.MAX_TOOL_ROUNDS + 1
        assert ("error", {"message": "这次没说出话"}) in events

        FakeDeepSeek.mode = "401"
        try:
            server.run_turn("失败的一句", emit)
            raise SystemExit("失效的 Key 应该被拒绝")
        except server.ApiError as exc:
            assert exc.message == "API Key 无效"
            assert secret not in exc.message
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
