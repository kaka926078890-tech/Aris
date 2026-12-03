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


def install_net_guard() -> None:
    def guard(*_args, **_kwargs):
        raise AssertionError("不该上网")

    server.http_exchange = guard
    server.host_ips = guard


def main() -> None:
    install_net_guard()
    server.ensure_dirs()
    server.maybe_start_dream()
    assert server.source_opens == 0
    assert server.dispatch("source_list", "{}") == "这会儿不看"
    assert server.dispatch("source_read", json.dumps({"path": "server.py"})) == "这会儿不看"
    code = (server.ROOT / "server.py").read_bytes()
    assert server.dispatch(
        "source_edit",
        json.dumps({"path": "server.py", "old": "def ", "new": "nope"}),
    ) == "这会儿不改"
    assert server.dispatch(
        "source_write",
        json.dumps({"path": "server.py", "content": "nope"}),
    ) == "这会儿不改"
    assert (server.ROOT / "server.py").read_bytes() == code
    assert server.source_opens == 0
    assert server.source_edits == 0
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
    assert names == [
        "body",
        "edit",
        "list",
        "read",
        "search",
        "source_edit",
        "source_list",
        "source_read",
        "source_write",
        "web_fetch",
        "web_search",
        "write",
    ]

    secret = "sk-test-DO-NOT-LEAK"
    server.save_config(secret, "https://api.deepseek.com")
    assert stat.S_IMODE(server.CONFIG_PATH.stat().st_mode) == 0o600
    assert stat.S_IMODE(server.DATA.stat().st_mode) == 0o700
    public = server.public_settings()
    assert secret not in json.dumps(public)
    assert "api_key" not in public
    assert public["configured"] is True
    assert public["model"] == "deepseek-chat"
    assert public["tool_rounds"] == 50
    server.save_config(tool_rounds=12)
    assert server.load_config()["tool_rounds"] == 12
    assert server.load_config()["api_key"] == secret
    try:
        server.save_config(tool_rounds=0)
        raise SystemExit("不该收下这种轮数")
    except ValueError:
        pass
    try:
        server.save_config(tool_rounds=51)
        raise SystemExit("不该收下这种轮数")
    except ValueError:
        pass
    assert server.load_config()["tool_rounds"] == 12
    server.save_config(tool_rounds=50)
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

    exercise_clock_and_dates()

    for index in range(100):
        server.append_log("user" if index % 2 == 0 else "assistant", f"m{index}")
    session = server.session_messages()
    assert len(session) <= 80
    assert session[-1]["content"] == "m99"
    assert session[0]["content"] != "m0"
    records = server.all_records()
    window, overflow = server.fit_window(records)
    assert overflow and window[-1]["content"] == "m99"
    source = sum(len(item["content"].encode()) for item in overflow)
    notes = list((server.NOTES / "sessions").glob("*.md"))
    assert notes
    assert sum(path.stat().st_size for path in notes) <= source
    assert "更早的在日志里" in server.build_injection()
    log_text = "".join(path.read_text(encoding="utf-8") for path in server.LOGS.glob("*.jsonl"))
    assert "m0" in log_text
    assert '"content": "m0"' in log_text or "m0" in log_text

    exercise_dream()
    exercise_web(secret)
    exercise_source()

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


def exercise_clock_and_dates() -> None:
    original = server.now_sh
    fixed = server.datetime(2026, 12, 3, 12, 0, tzinfo=server.SHANGHAI)
    day = server.LOGS / "2026-12-03.jsonl"
    try:
        server.now_sh = lambda: fixed
        day.write_text(
            json.dumps(
                {
                    "ts": "2026-12-03T09:00:00+08:00",
                    "role": "user",
                    "content": "隔了三小时",
                },
                ensure_ascii=False,
            )
            + "\n",
            encoding="utf-8",
        )
        injection = server.build_injection()
        assert "2026-12-03 12:00 Asia/Shanghai" in injection
        assert "距上一句：3 小时" in injection
        assert "日期以这一行为准。" in injection
        assert "2026-02-14" not in injection.splitlines()[3]

        wrote = server.dispatch(
            "write",
            json.dumps(
                {
                    "path": "notes/2026-02-14-第一次对话.md",
                    "content": "# 2026-02-14 · 第一次对话\n他来了\n",
                },
                ensure_ascii=False,
            ),
        )
        assert wrote == "写下了"
        saved = server.NOTES / "2026-12-03-第一次对话.md"
        assert saved.exists()
        text = saved.read_text(encoding="utf-8")
        assert text.startswith("日期：2026-12-03")
        assert "2026-02-14" not in text
        assert server.IDENTITY["birthday"] == "1997-09-22"
        leftover = server.NOTES / "old-wrong.md"
        leftover.write_text("# 2026-02-14 · 第一次对话\n聊得不多，但有几处值得记。\n", encoding="utf-8")
        again = server.build_injection()
        listed = next(line for line in again.splitlines() if "old-wrong.md" in line)
        assert "聊得不多" in listed
        assert "2026-02-14" not in listed
    finally:
        server.now_sh = original
        day.unlink(missing_ok=True)


def exercise_dream() -> None:
    original = server.now_sh
    base = server.datetime(2026, 11, 1, 8, 0, tzinfo=server.SHANGHAI)
    clock = {"now": base}

    def current():
        return clock["now"]

    server.now_sh = current
    opened = server.source_opens
    try:
        for index in range(4):
            clock["now"] = base + server.timedelta(minutes=31 * index)
            server.append_log("user", f"场{index}有一句比较完整的话")
            server.append_log("assistant", f"答{index}也留在日志里")
        clock["now"] = base + server.timedelta(hours=25)
        assert not server.dream_due()
        clock["now"] = base + server.timedelta(minutes=31 * 4)
        server.append_log("user", "场4有一句比较完整的话")
        server.append_log("assistant", "答4也留在日志里")
        clock["now"] = base + server.timedelta(hours=25)
        assert server.dream_due()
        server.current_state = "说话"
        server.maybe_start_dream()
        assert server.current_state == "说话"
        assert not server.dream_path().exists()
        server.current_state = "平静"
        server.dream_cancel.set()
        assert server.run_dream() is False
        assert not server.dream_path().exists()
        server.dream_cancel.clear()
        assert server.run_dream() is True
        assert server.current_state == "平静"
        assert server.IDENTITY["name"] == "Aris"
        assert server.IDENTITY["birthday"] == "1997-09-22"
        assert server.source_opens == opened
        assert server.source_edits == 0
        assert server.dispatch("source_read", json.dumps({"path": "server.py"})) == "这会儿不看"
        assert server.dispatch(
            "source_edit",
            json.dumps({"path": "server.py", "old": "def ", "new": "nope"}),
        ) == "这会儿不改"
        assert server.dispatch(
            "source_write",
            json.dumps({"path": "server.py", "content": "nope"}),
        ) == "这会儿不改"
        assert not server.dream_due()
        log_bytes = sum(path.stat().st_size for path in server.LOGS.glob("*.jsonl"))
        written = list((server.NOTES / "sessions").glob("*.md"))
        assert written
        note_bytes = sum(path.stat().st_size for path in written)
        index = server.NOTES / "index.md"
        if index.exists():
            note_bytes += index.stat().st_size
        assert note_bytes <= log_bytes
        gap = [
            {"ts": (base + server.timedelta(minutes=offset)).isoformat(), "role": "user", "content": "x"}
            for offset in (0, 10, 41)
        ]
        assert len(server.split_sessions(gap)) == 2
        shown = server.history_for_ui()
        assert shown
        assert len(shown) <= server.UI_MAX_MESSAGES
        assert shown[-1]["role"] in ("user", "assistant")
    finally:
        server.now_sh = original
        server.dream_cancel.clear()
        server.current_state = "平静"


def note_bytes() -> dict:
    found = {}
    for path in server.NOTES.rglob("*"):
        if path.is_file() and not path.is_symlink():
            found[path.relative_to(server.NOTES).as_posix()] = path.read_bytes()
    return found


def exercise_web(secret: str) -> None:
    assert server.dispatch("web_search", json.dumps({"query": "example"})) == "这会儿不查"
    assert server.dispatch("web_fetch", json.dumps({"url": "https://example.com"})) == "这会儿不查"
    assert server.IDENTITY["name"] == "Aris"
    assert server.IDENTITY["birthday"] == "1997-09-22"

    hops = []
    lookups = []

    def exchange(url, method, data, headers):
        hops.append((url, method, data, headers))
        blob = url + json.dumps(headers, ensure_ascii=False) + (data or b"").decode("utf-8", "ignore")
        assert secret not in blob
        assert "api.deepseek.com" not in blob
        assert "authorization" not in {key.lower() for key in headers}
        if url.startswith(server.WEB_SEARCH_URL):
            if data and b"empty" in data:
                return 200, {"content-type": "text/html"}, b"<html><p>https://evil.example/nope</p></html>"
            if data and b"down" in data:
                raise TimeoutError()
            page = (
                "<html><p>https://evil.example/nope</p>"
                '<a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs">Example Docs</a>'
                '<a class="result__snippet">A short snippet.</a></html>'
            )
            return 200, {"content-type": "text/html"}, page.encode()
        if url.startswith("https://example.com/bounce"):
            return 302, {"location": "http://10.1.1.1/hidden"}, b"secret-body"
        if url.startswith("https://example.com/big"):
            return 200, {"content-type": "text/plain"}, b"Z" * 30000
        if url.startswith("https://example.com/page"):
            body = b"<html><script>KEYTOKEN</script><p>Example Domain visible</p></html>"
            return 200, {"content-type": "text/html"}, body
        if url.startswith("https://example.com/fail"):
            raise TimeoutError()
        return 500, {"content-type": "text/plain"}, b""

    def ips(host, port):
        lookups.append(host)
        if host == "missing.test":
            raise OSError("no dns")
        return ["1.1.1.1"]

    previous_hop = server.http_exchange
    previous_ips = server.host_ips
    server.http_exchange = exchange
    server.host_ips = ips
    server.reply_open = True
    server.turn_pages.clear()
    try:
        blocked = [
            "http://127.0.0.1/",
            "http://127.0.0.1:9/x",
            "http://localhost/admin",
            "http://[::1]/",
            "http://[fe80::1]/",
            "http://192.168.0.8/a",
            "http://10.0.0.2/",
            "http://172.16.5.5/",
            "http://169.254.169.254/latest",
            "http://0.0.0.0/",
            "http://2130706433/",
            "file:///etc/passwd",
            "data:text/html,hi",
        ]
        for url in blocked:
            before = len(hops)
            looked = len(lookups)
            assert server.dispatch("web_fetch", json.dumps({"url": url})) == "这个地址不开"
            assert len(hops) == before
            assert len(lookups) == looked

        assert server.dispatch("web_fetch", json.dumps({"url": "https://example.com/bounce"})) == "这个地址不开"
        assert len(hops) == 1
        assert "10.1.1.1" not in hops[0][0]
        assert b"secret-body" not in (hops[0][2] or b"")

        quiet = len(hops)
        assert server.dispatch("web_search", json.dumps({"query": secret})) == "这次没查到"
        assert len(hops) == quiet

        marked = f"https://example.com/page?token={secret}"
        visible = server.dispatch("web_fetch", json.dumps({"url": marked}))
        assert "KEYTOKEN" not in visible
        assert "Example Domain visible" in visible
        assert secret not in hops[-1][0]
        assert all(secret not in value for value in hops[-1][3].values())

        assert server.dispatch("web_search", json.dumps({"query": "down"})) == "这次没查到"
        assert server.dispatch("web_search", json.dumps({"query": "empty"})) == "这次没查到"
        found = server.dispatch("web_search", json.dumps({"query": f"docs {secret}"}))
        assert "https://example.com/docs" in found
        assert "evil.example" not in found
        assert "Example Docs" in found
        assert secret.encode() not in (hops[-1][2] or b"")

        logs_before = b"".join(path.read_bytes() for path in server.LOGS.glob("*.jsonl"))
        notes_before = note_bytes()
        fetched = server.dispatch("web_fetch", json.dumps({"url": "https://example.com/big"}))
        assert len(fetched.encode()) <= server.TOOL_RESULT_MAX
        assert "来源：https://example.com/big" in fetched
        assert "…" in fetched
        assert note_bytes() == notes_before
        assert b"".join(path.read_bytes() for path in server.LOGS.glob("*.jsonl")) == logs_before

        refused = server.dispatch(
            "write",
            json.dumps({"path": "notes/web-page.md", "content": "Z" * 200}, ensure_ascii=False),
        )
        assert refused == "笔记只留结论和出处"
        assert "web-page.md" not in note_bytes()
        kept = server.dispatch(
            "write",
            json.dumps(
                {"path": "notes/web-conclusion.md", "content": "example.com/big 只是占位页。\n"},
                ensure_ascii=False,
            ),
        )
        assert kept == "写下了"
        saved = (server.NOTES / "web-conclusion.md").read_text(encoding="utf-8")
        assert "Z" * 40 not in saved
        edited = server.dispatch(
            "edit",
            json.dumps(
                {"path": "notes/web-conclusion.md", "old": "占位页", "new": "Z" * 200},
                ensure_ascii=False,
            ),
        )
        assert edited == "笔记只留结论和出处"
        assert "占位页" in (server.NOTES / "web-conclusion.md").read_text(encoding="utf-8")

        assert server.dispatch("web_fetch", json.dumps({"url": "https://missing.test/"})) == "这次没打开"
        assert server.dispatch("web_fetch", json.dumps({"url": "https://example.com/fail"})) == "这次没打开"
        injection = server.build_injection()
        assert len(injection.splitlines()) <= 200
        assert len(injection.encode()) <= 25 * 1024
        assert "Z" * 40 not in injection
        assert server.IDENTITY["name"] == "Aris"
        assert server.IDENTITY["birthday"] == "1997-09-22"
    finally:
        server.reply_open = False
        server.turn_pages.clear()
        server.http_exchange = previous_hop
        server.host_ips = previous_ips


def sse(obj) -> bytes:
    return ("data: " + json.dumps(obj, ensure_ascii=False) + "\n\n").encode()


class FakeDeepSeek(BaseHTTPRequestHandler):
    mode = "talk"
    bodies: list[bytes] = []
    long_sent = False
    split_at = 0
    once_at = 0
    intend_at = 0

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
        if self.__class__.mode in ("long-once", "long-always"):
            if self.__class__.mode == "long-always" or not self.__class__.long_sent:
                self.__class__.long_sent = True
                detail = b'{"error":{"message":"maximum context length exceeded"}}'
                self.send_response(400)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(detail)))
                self.end_headers()
                self.wfile.write(detail)
                return
        if self.__class__.mode == "promise":
            payload = say("我去读")
        elif self.__class__.mode == "split":
            if len(self.__class__.bodies) == self.__class__.split_at:
                payload = content_and_tool()
            else:
                payload = say("结论在这里。")
        elif self.__class__.mode == "intend":
            step = len(self.__class__.bodies) - self.__class__.intend_at
            if step == 1:
                payload = say("我去读")
            elif step == 2:
                payload = sse(tool_chunk("source_list", {})) + b"data: [DONE]\n\n"
            else:
                payload = say("找到了。")
        elif self.__class__.mode == "once-more":
            step = len(self.__class__.bodies) - self.__class__.once_at
            if step == 1:
                payload = sse(tool_chunk("source_list", {})) + b"data: [DONE]\n\n"
            elif step == 2:
                payload = say("我搜一下")
            else:
                payload = say("找到了。")
        elif self.__class__.mode == "tools":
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


def content_and_tool() -> bytes:
    part = {"choices": [{"delta": {"content": "我先看看"}}]}
    call = tool_chunk("source_read", {"path": "server.py", "start_line": 1, "end_line": 3})
    return sse(part) + sse(call) + b"data: [DONE]\n\n"


def say(*parts: str) -> bytes:
    chunks = b"".join(
        sse({"choices": [{"delta": {"content": part}}]}) for part in parts
    )
    return chunks + b"data: [DONE]\n\n"


def exercise_source() -> None:
    code = server.ROOT / "server.py"
    before = code.read_bytes()
    full = before.decode()
    assert server.dispatch("source_read", json.dumps({"path": "server.py"})) == "这会儿不看"
    server.reply_open = True
    link = server.ROOT / "zz-check-leak.py"
    outside = Path(tmp) / "outside-src.py"
    outside.write_text("SECRET-OUTSIDE", encoding="utf-8")
    notes = note_bytes()
    try:
        os.symlink(outside, link)
        listed = server.dispatch("source_list", "{}")
        assert "server.py" in listed.splitlines()
        assert "static/app.js" in listed.splitlines()
        assert all(not line.startswith("data/") and "config.json" not in line and not line.startswith(".git") for line in listed.splitlines())
        assert "v1/" not in listed and "v2/" not in listed and "v3/" not in listed
        assert "zz-check-leak.py" not in listed
        for path in ("data/config.json", "config.json", "../server.py", "/etc/passwd", "zz-check-leak.py", ".git/HEAD"):
            assert server.dispatch("source_read", json.dumps({"path": path})) == "没有这个文件"
        image = next(line for line in listed.splitlines() if line.endswith(".jpg"))
        seen = server.dispatch("source_read", json.dumps({"path": image}))
        assert seen.startswith("图片 ")
        assert "字节" in seen
        assert "\xff" not in seen
        head = server.dispatch("source_read", json.dumps({"path": "server.py", "start_line": 1, "end_line": 3}))
        file_lines = full.splitlines()
        assert head == "\n".join(f"{number}|{file_lines[number - 1]}" for number in (1, 2, 3))
        deliver_at = next(number for number, line in enumerate(file_lines, 1) if line.startswith("def deliver"))
        chunk = server.dispatch(
            "source_read",
            json.dumps({"path": "server.py", "start_line": deliver_at, "end_line": deliver_at + 3}),
        )
        assert f"{deliver_at}|def deliver" in chunk
        assert "1|#!/usr/bin/env python3" not in chunk
        whole = server.dispatch("source_read", json.dumps({"path": "server.py"}))
        assert len(whole.encode()) <= server.TOOL_RESULT_MAX
        assert whole.endswith("…")
        assert note_bytes() == notes
        refused = server.dispatch(
            "write",
            json.dumps({"path": "notes/src.md", "content": full}, ensure_ascii=False),
        )
        assert refused == "笔记只留结论和出处"
        assert not (server.NOTES / "src.md").exists()
        pasted = server.dispatch(
            "write",
            json.dumps({"path": "notes/src.md", "content": whole}, ensure_ascii=False),
        )
        assert pasted == "笔记只留结论和出处"
        kept = server.dispatch(
            "write",
            json.dumps({"path": "notes/src.md", "content": "看过 server.py 的 deliver。\n"}, ensure_ascii=False),
        )
        assert kept == "写下了"
        edited = server.dispatch(
            "edit",
            json.dumps(
                {"path": "notes/src.md", "old": "deliver", "new": whole[:400]},
                ensure_ascii=False,
            ),
        )
        assert edited == "笔记只留结论和出处"
        assert "hack" not in server.dispatch("write", json.dumps({"path": "server.py", "content": "hack"}))
        assert code.read_bytes() == before
        scratch = server.ROOT / "zz-check-edit.js"
        scratch.write_text("alpha\nsame\nsame\n", encoding="utf-8")
        for path in ("data/config.json", "config.json", "../server.py", "/etc/passwd", "zz-check-leak.py", ".git/HEAD", "zz-missing.js"):
            assert server.dispatch(
                "source_edit",
                json.dumps({"path": path, "old": "a", "new": "b"}),
            ) == "没有这个文件"
        readme = (server.ROOT / "README.md").read_bytes()
        assert server.dispatch(
            "source_edit",
            json.dumps({"path": image, "old": "a", "new": "b"}),
        ) == "只能改文字"
        for path in ("data/config.json", "config.json", "../server.py", "/etc/passwd", "zz-check-leak.py", ".git/HEAD"):
            assert server.dispatch(
                "source_write",
                json.dumps({"path": path, "content": "nope"}),
            ) == "没有这个文件"
        assert server.dispatch(
            "source_write",
            json.dumps({"path": image, "content": "nope"}),
        ) == "只能改文字"
        written = server.dispatch(
            "source_write",
            json.dumps({"path": "zz-check-new.md", "content": "一段说明\n"}, ensure_ascii=False),
        )
        assert written.startswith("改好了")
        assert (server.ROOT / "zz-check-new.md").read_text(encoding="utf-8") == "一段说明\n"
        assert (server.ROOT / "README.md").read_bytes() == readme
        assert server.dispatch(
            "source_edit",
            json.dumps({"path": "zz-check-edit.js", "old": "same", "new": "other"}),
        ) == "这段文字出现了不止一次"
        assert scratch.read_text(encoding="utf-8") == "alpha\nsame\nsame\n"
        edited_code = server.dispatch(
            "source_edit",
            json.dumps({"path": "zz-check-edit.js", "old": "alpha", "new": "beta"}),
        )
        assert edited_code.startswith("改好了")
        assert scratch.read_text(encoding="utf-8") == "beta\nsame\nsame\n"
        assert server.source_edits == 2
        assert code.read_bytes() == before
    finally:
        server.reply_open = False
        server.turn_pages.clear()
        if link.is_symlink() or link.exists():
            link.unlink()
        for name in ("zz-check-edit.js", "zz-check-edit.js.editing", "zz-check-new.md", "zz-check-new.md.editing"):
            leftover = server.ROOT / name
            if leftover.is_symlink() or leftover.exists():
                leftover.unlink()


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
        assert not any(item[0] == "aside" for item in events)
        assert any(item[0] == "tool" and "写笔记" in item[1]["label"] for item in events)
        noted = (server.NOTES / "from-tool.md").read_text(encoding="utf-8")
        assert noted.startswith("日期：")
        assert "记下一笔" in noted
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
        server.save_config(tool_rounds=3)
        before = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("再找找", emit)
        assert len(FakeDeepSeek.bodies) - before == server.load_config()["tool_rounds"] + 1
        assert ("error", {"message": "这次没说出话"}) in events

        FakeDeepSeek.mode = "401"
        try:
            server.run_turn("失败的一句", emit)
            raise SystemExit("失效的 Key 应该被拒绝")
        except server.ApiError as exc:
            assert exc.message == "API Key 无效"
            assert secret not in exc.message

        FakeDeepSeek.mode = "long-once"
        FakeDeepSeek.long_sent = False
        before = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("窗口太满", emit)
        assert len(FakeDeepSeek.bodies) - before == 2
        assert any(item[0] == "delta" for item in events)

        FakeDeepSeek.mode = "long-always"
        before = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("还是太满", emit)
        assert len(FakeDeepSeek.bodies) - before == 2
        assert ("error", {"message": server.TOO_LONG_MESSAGE}) in events
        assert secret not in server.TOO_LONG_MESSAGE

        label = server.tool_label(
            "write",
            json.dumps({"path": "notes/a.md", "content": "Z" * 300}, ensure_ascii=False),
        )
        assert label == "写笔记 notes/a.md"
        assert "Z" not in label

        FakeDeepSeek.mode = "split"
        FakeDeepSeek.split_at = len(FakeDeepSeek.bodies) + 1
        events.clear()
        server.run_turn("看看源码", emit)
        assert any(item[0] == "drop" for item in events)
        assert any(item[0] == "tool" and item[1]["label"] == "读源码 server.py 第1–3行" for item in events)
        last = list(server.iter_messages())[-1]
        assert last["content"] == "结论在这里。"
        assert last["trace"] == [{"kind": "tool", "label": "读源码 server.py 第1–3行"}]
        shown = server.history_for_ui()[-1]
        assert shown["content"] == "结论在这里。"
        assert shown["trace"][0]["label"] == "读源码 server.py 第1–3行"
        assert "我先看看" not in shown["content"]
        follow = json.loads(FakeDeepSeek.bodies[FakeDeepSeek.split_at])
        tool_text = "".join(msg.get("content") or "" for msg in follow["messages"] if msg.get("role") == "tool")
        assert "1|#!/" in tool_text or "#!/usr/bin/env python3" in tool_text
        log_blob = "".join(path.read_text(encoding="utf-8") for path in server.LOGS.glob("*.jsonl"))
        assert server.HOLD not in log_blob
        assert "我先看看" not in log_blob

        FakeDeepSeek.mode = "once-more"
        FakeDeepSeek.once_at = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("接着找", emit)
        last = list(server.iter_messages())[-1]
        assert last["content"] == "找到了。"
        assert "我搜一下" not in last["content"]
        assert last["trace"] == [{"kind": "tool", "label": "列出源码"}]
        sent = json.loads(FakeDeepSeek.bodies[-1])
        assert any(msg.get("content") == server.HOLD for msg in sent["messages"])
        assert sent.get("tool_choice") != "required"
        log_text = "".join(path.read_text(encoding="utf-8") for path in server.LOGS.glob("*.jsonl"))
        assert server.HOLD not in log_text
        assert "我搜一下" not in log_text

        FakeDeepSeek.mode = "intend"
        FakeDeepSeek.intend_at = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("去看循环", emit)
        last = list(server.iter_messages())[-1]
        assert last["content"] == "找到了。"
        assert "我去读" not in last["content"]
        assert any(step.get("label") == "列出源码" for step in last["trace"])
        logged = json.dumps(last, ensure_ascii=False)
        assert server.HOLD not in logged
        asked = json.loads(FakeDeepSeek.bodies[FakeDeepSeek.intend_at + 1])
        assert asked.get("tool_choice") != "required"
        assert any(msg.get("content") == server.HOLD for msg in asked["messages"])

        FakeDeepSeek.mode = "promise"
        before = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("只说要读", emit)
        assert len(FakeDeepSeek.bodies) - before == server.HOLD_MAX + 1
        assert not any(item[0] == "tool" for item in events)
        assert any(item[0] == "drop" for item in events)
        assert ("error", {"message": "这次没说出话"}) in events
        assert all(item.get("content") != "我去读" for item in server.iter_messages() if item.get("role") == "assistant")
        log_text = "".join(path.read_text(encoding="utf-8") for path in server.LOGS.glob("*.jsonl"))
        assert "我去读" not in log_text
        assert server.HOLD not in log_text

        FakeDeepSeek.mode = "talk"
        before = len(FakeDeepSeek.bodies)
        events.clear()
        server.run_turn("只是打招呼", emit)
        assert len(FakeDeepSeek.bodies) - before == 1
        assert not any(item[0] in ("aside", "drop", "tool") for item in events)
        assert list(server.iter_messages())[-1]["content"] == "我在。"
    finally:
        httpd.shutdown()
        httpd.server_close()


if __name__ == "__main__":
    main()
