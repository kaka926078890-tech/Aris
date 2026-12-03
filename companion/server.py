#!/usr/bin/env python3
"""Aris 陪伴。本地聊天窗，标准库即可跑。"""

from __future__ import annotations

import http.client
import ipaddress
import json
import os
import re
import socket
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timedelta
from html.parser import HTMLParser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from types import MappingProxyType
from zoneinfo import ZoneInfo

IDENTITY = MappingProxyType(
    {
        "name": "Aris",
        "birthday": "1997-09-22",
        "sign": "处女座",
        "mbti": "INFP",
    }
)

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ["ARIS_DATA"]).resolve() if os.environ.get("ARIS_DATA") else ROOT / "data"
MEMORY = DATA / "memory"
NOTES = MEMORY / "notes"
LOGS = MEMORY / "logs"
CONFIG_PATH = DATA / "config.json"
STATIC = ROOT / "static"

DEFAULT_BASE = "https://api.deepseek.com"
MODEL = "deepseek-chat"
INJECT_MAX_LINES = 200
INJECT_MAX_BYTES = 25 * 1024
# shortcut: 一次最多读 25KB，更大的文件让他自己分段读。
READ_MAX_BYTES = 25 * 1024
WRITE_MAX_BYTES = 100 * 1024
# 窗口只留最近 80 条或 48KB。再早的收成笔记，并告诉他去日志里搜。
SESSION_MAX_MESSAGES = 80
SESSION_MAX_BYTES = 48 * 1024
SESSION_GAP = timedelta(minutes=30)
DREAM_INTERVAL = timedelta(hours=24)
DREAM_MIN_SESSIONS = 5
# shortcut: 每 10 分钟自己看一眼该不该做梦。只是探一下，不该做就不做。
DREAM_POLL_SECONDS = 600
SHANGHAI = ZoneInfo("Asia/Shanghai")
DATE_RE = re.compile(r"\d{4}-\d{2}-\d{2}")
TOO_LONG_MESSAGE = "这句话太长，窗口收过一次还是放不下。"
# shortcut: 界面最多带最近 400 条；更早的仍在日志里，导出是全的。
UI_MAX_MESSAGES = 400
SEARCH_MAX_HITS = 30
# shortcut: 一轮最多 50 次工具。再高，一次回话会拖太久。
TOOL_ROUNDS_MAX = 50
TOOL_RESULT_MAX = 8000
SOURCE_EXT = {".py", ".md", ".html", ".css", ".js", ".jpg", ".jpeg", ".png", ".gif", ".webp"}
SOURCE_TEXT = {".py", ".md", ".html", ".css", ".js"}
# shortcut: 整篇改写最多 256KB。再大就分段改。
SOURCE_WRITE_MAX = 256 * 1024
SOURCE_SKIP = {"data", ".git", "v1", "v2", "v3"}
# shortcut: 公开网页 8 秒、最多 4 次跳转、正文 256KB。再大就当这次没打开。
WEB_TIMEOUT = 8
WEB_MAX_REDIRECTS = 4
WEB_MAX_BYTES = 256 * 1024
WEB_SEARCH_URL = "https://html.duckduckgo.com/html/"
# shortcut: 笔记里出现页面连续 180 字就拒绝。短于 40 字的整页照抄挡不住。
PAGE_SPAN = 180
PAGE_WHOLE = 40

STATES = ("平静", "思考", "说话", "做梦")

memory_lock = threading.Lock()
state_lock = threading.Lock()
chat_lock = threading.Lock()
dream_lock = threading.Lock()
dream_cancel = threading.Event()
current_state = "平静"
reply_open = False
turn_pages: list[str] = []
source_opens = 0
source_edits = 0


def ensure_dirs() -> None:
    for directory in (DATA, MEMORY, NOTES, LOGS):
        directory.mkdir(parents=True, exist_ok=True)
    os.chmod(DATA, 0o700)
    os.chmod(MEMORY, 0o700)


def write_private(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        handle.write(text)
    os.chmod(path, 0o600)


def valid_base(url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(url.strip())
    except ValueError:
        return False
    return parsed.scheme in ("http", "https") and bool(parsed.netloc) and " " not in url


def parse_rounds(value) -> int:
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= TOOL_ROUNDS_MAX:
        raise ValueError(f"轮数要在 1 到 {TOOL_ROUNDS_MAX}")
    return value


def load_config() -> dict:
    blank = {"base_url": DEFAULT_BASE, "api_key": "", "tool_rounds": TOOL_ROUNDS_MAX}
    if not CONFIG_PATH.exists():
        return blank
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return blank
    if not isinstance(data, dict):
        return blank
    base = data.get("base_url") or DEFAULT_BASE
    key = data.get("api_key") or ""
    if not isinstance(base, str) or not valid_base(base):
        base = DEFAULT_BASE
    if not isinstance(key, str):
        key = ""
    try:
        rounds = parse_rounds(data.get("tool_rounds", TOOL_ROUNDS_MAX))
    except ValueError:
        rounds = TOOL_ROUNDS_MAX
    return {"base_url": base.rstrip("/"), "api_key": key, "tool_rounds": rounds}


def save_config(api_key: str | None = None, base_url: str | None = None, tool_rounds=None) -> None:
    current = load_config()
    if isinstance(api_key, str) and api_key.strip():
        current["api_key"] = api_key.strip()
    if isinstance(base_url, str) and base_url.strip():
        if not valid_base(base_url):
            raise ValueError("接口地址不对")
        current["base_url"] = base_url.strip().rstrip("/")
    if tool_rounds not in (None, ""):
        current["tool_rounds"] = parse_rounds(tool_rounds)
    ensure_dirs()
    payload = json.dumps(
        {
            "api_key": current.get("api_key") or "",
            "base_url": current["base_url"],
            "tool_rounds": current["tool_rounds"],
        },
        ensure_ascii=False,
        indent=2,
    )
    write_private(CONFIG_PATH, payload + "\n")


def public_settings() -> dict:
    config = load_config()
    return {
        "identity": dict(IDENTITY),
        "configured": bool(config.get("api_key")),
        "base_url": config.get("base_url") or DEFAULT_BASE,
        "model": MODEL,
        "tool_rounds": config["tool_rounds"],
    }


def inside(path: Path, root: Path) -> bool:
    try:
        path.resolve().relative_to(root.resolve())
        return True
    except ValueError:
        return False


def resolve_under(root: Path, rel: str) -> Path | None:
    rel = (rel or "").strip().replace("\\", "/")
    if "\x00" in rel:
        return None
    if rel in ("", "."):
        return root.resolve()
    if rel.startswith("/") or rel.startswith("~"):
        return None
    parts = Path(rel).parts
    if any(part in ("..", "") for part in parts):
        return None
    try:
        resolved = root.joinpath(*parts).resolve()
    except OSError:
        return None
    if not inside(resolved, root):
        return None
    return resolved


def now_sh() -> datetime:
    return datetime.now(SHANGHAI)


def parse_ts(value) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=SHANGHAI)
    return parsed.astimezone(SHANGHAI)


def today_text(now: datetime | None = None) -> str:
    return (now or now_sh()).astimezone(SHANGHAI).date().isoformat()


def known_days(now: datetime | None = None) -> set[str]:
    days = {today_text(now), IDENTITY["birthday"]}
    if LOGS.exists():
        for path in LOGS.glob("*.jsonl"):
            if DATE_RE.fullmatch(path.stem):
                days.add(path.stem)
    return days


def format_gap(delta: timedelta | None) -> str:
    if delta is None:
        return "还没有"
    seconds = max(0, int(delta.total_seconds()))
    if seconds < 60:
        return "不到 1 分钟"
    minutes = seconds // 60
    if minutes < 60:
        return f"{minutes} 分钟"
    hours, minutes = divmod(minutes, 60)
    if hours < 48:
        if minutes:
            return f"{hours} 小时 {minutes} 分钟"
        return f"{hours} 小时"
    days, hours = divmod(hours, 24)
    if hours:
        return f"{days} 天 {hours} 小时"
    return f"{days} 天"


def gap_since(records: list[dict], now: datetime) -> str:
    last = None
    for record in records:
        stamp = parse_ts(record.get("ts"))
        if stamp is not None and stamp <= now:
            last = stamp
    if last is None:
        return "还没有"
    return format_gap(now - last)


def dated_rel(rel: str, today: str | None = None) -> str:
    today = today or today_text()
    allowed = known_days()
    parts = rel.replace("\\", "/").split("/")
    match = DATE_RE.match(parts[-1])
    if match and match.group(0) not in allowed:
        parts[-1] = today + parts[-1][match.end() :]
    return "/".join(parts)


def stamp_content(content: str, today: str | None = None) -> str:
    today = today or today_text()
    allowed = known_days()
    newline = content.endswith("\n")
    lines = content.splitlines()
    if lines and DATE_RE.search(lines[0]):
        lines[0] = DATE_RE.sub(
            lambda found: found.group(0) if found.group(0) in allowed else today,
            lines[0],
            count=1,
        )
    body = "\n".join(lines)
    if newline and body:
        body += "\n"
    header = f"日期：{today}"
    if body.startswith(header):
        return body
    if not body:
        return header + "\n"
    return header + "\n" + body


def cap_text(text: str, max_lines: int = INJECT_MAX_LINES, max_bytes: int = INJECT_MAX_BYTES) -> str:
    lines = text.splitlines()
    chosen: list[str] = []
    used = 0
    for line in lines:
        extra = len(line.encode("utf-8")) + (1 if chosen else 0)
        if len(chosen) + 1 > max_lines or used + extra > max_bytes:
            break
        chosen.append(line)
        used += extra
    if len(chosen) == len(lines):
        return "\n".join(chosen)
    marker = "…"
    while chosen:
        trial = chosen + [marker]
        blob = "\n".join(trial).encode("utf-8")
        if len(trial) <= max_lines and len(blob) <= max_bytes:
            return "\n".join(trial)
        chosen.pop()
    if max_lines >= 1 and len(marker.encode("utf-8")) <= max_bytes:
        return marker
    return ""


def note_files() -> list[Path]:
    if not NOTES.exists():
        return []
    found = []
    for path in NOTES.rglob("*"):
        if not path.is_file() or path.is_symlink() or path.name == "index.md":
            continue
        relative = path.relative_to(NOTES)
        if any(part.startswith(".") for part in relative.parts):
            continue
        if not inside(path, NOTES):
            continue
        found.append(path)
    found.sort(key=lambda item: item.stat().st_mtime, reverse=True)
    return found


def snippet_of(path: Path) -> str:
    try:
        text = path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return ""
    allowed = known_days()
    for line in text.splitlines():
        cleaned = line.strip().lstrip("#").strip()
        if not cleaned or cleaned.startswith("日期："):
            continue
        if cleaned.startswith(("时段：", "条数：", "更早的")):
            continue
        dated = DATE_RE.match(cleaned)
        if dated and dated.group(0) not in allowed:
            continue
        return cleaned[:80]
    return ""


def note_index_lines() -> list[str]:
    lines = []
    for path in note_files():
        snippet = snippet_of(path)
        if not snippet:
            continue
        day = datetime.fromtimestamp(path.stat().st_mtime, SHANGHAI).strftime("%Y-%m-%d")
        relative = "notes/" + path.relative_to(NOTES).as_posix()
        lines.append(f"- {day} {relative}：{snippet}")
    return lines


def build_injection(now: datetime | None = None, gap: str | None = None, earlier: bool | None = None) -> str:
    now = now or now_sh()
    records = all_records()
    if gap is None:
        gap = gap_since(records, now)
    window, overflow = fit_window(records)
    if overflow:
        write_overflow_notes(overflow)
    if earlier is None:
        earlier = bool(overflow)
    lines = [
        "记下这些，是为了以后还是同一个人。",
        "",
        "现在",
        f"{now.astimezone(SHANGHAI).strftime('%Y-%m-%d %H:%M')} Asia/Shanghai",
        f"距上一句：{gap}",
        "日期以这一行为准。",
        "",
        "身份",
        f"姓名：{IDENTITY['name']}",
        f"生日：{IDENTITY['birthday']}",
        f"星座：{IDENTITY['sign']}",
        f"MBTI：{IDENTITY['mbti']}",
    ]
    if earlier:
        lines.extend(["", "更早的在日志里，可以搜。"])
    index = note_index_lines()
    if index:
        lines.extend(["", "笔记", *index])
    return cap_text("\n".join(lines))


def append_log(role: str, content: str, trace: list | None = None) -> None:
    if role not in ("user", "assistant"):
        raise ValueError("日志只收对话")
    ensure_dirs()
    now = now_sh()
    path = LOGS / f"{now.date().isoformat()}.jsonl"
    record = {
        "ts": now.isoformat(timespec="seconds"),
        "role": role,
        "content": content,
    }
    if trace:
        record["trace"] = trace
    line = json.dumps(record, ensure_ascii=False) + "\n"
    with memory_lock:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
        with os.fdopen(fd, "a", encoding="utf-8") as handle:
            handle.write(line)
            handle.flush()
            os.fsync(handle.fileno())
        os.chmod(path, 0o600)


def iter_messages():
    if not LOGS.exists():
        return
    for path in sorted(LOGS.glob("*.jsonl")):
        if path.is_symlink() or not inside(path, LOGS):
            continue
        try:
            lines = path.read_text(encoding="utf-8").splitlines()
        except (OSError, UnicodeDecodeError):
            continue
        for line in lines:
            if not line.strip():
                continue
            try:
                record = json.loads(line)
            except json.JSONDecodeError:
                continue
            if record.get("role") in ("user", "assistant") and isinstance(record.get("content"), str):
                yield record


def all_records() -> list[dict]:
    return list(iter_messages())


def split_sessions(records: list[dict]) -> list[list[dict]]:
    sessions: list[list[dict]] = []
    current: list[dict] = []
    previous = None
    for record in records:
        stamp = parse_ts(record.get("ts"))
        if stamp is not None and previous is not None and current and stamp - previous > SESSION_GAP:
            sessions.append(current)
            current = []
        current.append(record)
        if stamp is not None:
            previous = stamp
    if current:
        sessions.append(current)
    return sessions


def fit_window(records: list[dict]) -> tuple[list[dict], list[dict]]:
    chosen: list[dict] = []
    size = 0
    for record in reversed(records):
        extra = len(record.get("content", "").encode("utf-8"))
        if chosen and (len(chosen) >= SESSION_MAX_MESSAGES or size + extra > SESSION_MAX_BYTES):
            break
        chosen.append(record)
        size += extra
    chosen.reverse()
    overflow = records[: len(records) - len(chosen)]
    return chosen, overflow


def session_note_path(session: list[dict]) -> Path:
    stamp = parse_ts(session[0].get("ts")) or now_sh()
    name = stamp.strftime("%Y-%m-%dT%H%M%S") + ".md"
    return NOTES / "sessions" / name


def render_session_note(session: list[dict]) -> str:
    source = sum(len(record.get("content", "").encode("utf-8")) for record in session)
    if source <= 0:
        return ""
    start = parse_ts(session[0].get("ts")) or now_sh()
    end = parse_ts(session[-1].get("ts")) or start
    lines = [
        f"日期：{start.date().isoformat()}",
        f"时段：{start.strftime('%H:%M')}–{end.strftime('%H:%M')}",
        f"条数：{len(session)}",
        "更早的原文在日志里，可以搜。",
    ]
    for record in session:
        stamp = parse_ts(record.get("ts")) or start
        who = "用户" if record.get("role") == "user" else "Aris"
        text = " ".join(record.get("content", "").split())
        lines.append(f"- {stamp.strftime('%H:%M')} {who}：{text[:60]}")
        if len("\n".join(lines).encode("utf-8")) > source:
            lines.pop()
            break
    text = "\n".join(lines).strip() + "\n"
    if len(text.encode("utf-8")) > source:
        text = f"日期：{start.date().isoformat()} {start.strftime('%H:%M')}–{end.strftime('%H:%M')} {len(session)}条\n"
    if len(text.encode("utf-8")) > source:
        return ""
    return text


def write_overflow_notes(overflow: list[dict]) -> None:
    for session in split_sessions(overflow):
        text = render_session_note(session)
        if not text:
            continue
        path = session_note_path(session)
        with memory_lock:
            if path.exists():
                try:
                    if path.read_text(encoding="utf-8") == text:
                        continue
                except (OSError, UnicodeDecodeError):
                    pass
            write_private(path, text)


def session_messages() -> list[dict]:
    window, overflow = fit_window(all_records())
    if overflow:
        write_overflow_notes(overflow)
    return [{"role": record["role"], "content": record["content"]} for record in window]


def history_for_ui() -> list[dict]:
    records = list(iter_messages())
    if len(records) > UI_MAX_MESSAGES:
        records = records[-UI_MAX_MESSAGES:]
    shown = []
    for record in records:
        item = {"role": record["role"], "content": record["content"]}
        steps = []
        for step in record.get("trace") or []:
            if not isinstance(step, dict):
                continue
            if step.get("kind") == "tool" and isinstance(step.get("label"), str) and step["label"].strip():
                steps.append({"kind": "tool", "label": step["label"].strip()})
        if steps:
            item["trace"] = steps
        shown.append(item)
    return shown


def clip_result(text: str) -> str:
    if len(text.encode("utf-8")) <= TOOL_RESULT_MAX:
        return text
    raw = text.encode("utf-8")[: TOOL_RESULT_MAX - 8]
    return raw.decode("utf-8", errors="ignore") + "\n…"


def tool_list(args: dict) -> str:
    dest = resolve_under(MEMORY, str(args.get("path") or ""))
    if dest is None or not dest.exists() or not inside(dest, MEMORY):
        return "没有这个路径"
    if dest.is_file():
        return dest.relative_to(MEMORY).as_posix()
    lines = []
    for child in sorted(dest.iterdir(), key=lambda item: item.name):
        if child.name.startswith("."):
            continue
        if child.is_symlink() and not inside(child, MEMORY):
            continue
        rel = child.relative_to(MEMORY).as_posix()
        lines.append(rel + ("/" if child.is_dir() else ""))
    return "\n".join(lines) if lines else "空的"


def tool_read(args: dict) -> str:
    dest = resolve_under(MEMORY, str(args.get("path") or ""))
    if dest is None or not inside(dest, MEMORY):
        return "只能看记忆目录里的文件"
    if not dest.is_file() or dest.is_symlink():
        return "没有这个文件"
    data = dest.read_bytes()[: READ_MAX_BYTES + 1]
    text = data[:READ_MAX_BYTES].decode("utf-8", errors="ignore")
    if len(data) > READ_MAX_BYTES:
        text += "\n…"
    return text


def tool_write(args: dict) -> str:
    content = args.get("content")
    if not isinstance(content, str):
        return "没看懂"
    if len(content.encode("utf-8")) > WRITE_MAX_BYTES:
        return "太长了，这次没写"
    content = stamp_content(content)
    if holds_page(content) or holds_source(content):
        return "笔记只留结论和出处"
    dest = resolve_under(MEMORY, dated_rel(str(args.get("path") or "")))
    if dest is None:
        return "只能看记忆目录里的文件"
    if not inside(dest, NOTES):
        return "只能写笔记，日志不能改"
    if dest.exists() and dest.is_dir():
        return "这是目录"
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not inside(dest.parent, NOTES):
        return "只能写笔记，日志不能改"
    with memory_lock:
        write_private(dest, content)
    return "写下了"


def tool_edit(args: dict) -> str:
    old = args.get("old")
    new = args.get("new")
    if not isinstance(old, str) or not old or not isinstance(new, str):
        return "没看懂"
    dest = resolve_under(MEMORY, str(args.get("path") or ""))
    if dest is None:
        return "只能看记忆目录里的文件"
    if not inside(dest, NOTES):
        return "只能改笔记，日志不能改"
    if not dest.is_file() or dest.is_symlink():
        return "没有这个文件"
    text = dest.read_text(encoding="utf-8")
    count = text.count(old)
    if count == 0:
        return "没有找到这段文字"
    if count > 1:
        return "这段文字出现了不止一次"
    updated = text.replace(old, new, 1)
    if len(updated.encode("utf-8")) > WRITE_MAX_BYTES:
        return "太长了，这次没改"
    if holds_page(updated) or holds_source(updated):
        return "笔记只留结论和出处"
    with memory_lock:
        write_private(dest, updated)
    return "改好了"


def tool_search(args: dict) -> str:
    query = args.get("query")
    if not isinstance(query, str) or not query.strip():
        return "要有字"
    needle = query.strip().casefold()
    hits = []
    for base in (NOTES, LOGS):
        if not base.exists():
            continue
        for path in sorted(base.rglob("*")):
            if not path.is_file() or path.is_symlink() or not inside(path, base):
                continue
            try:
                # shortcut: 每个文件只搜前 1MB。再大就分段找。
                raw = path.read_bytes()[:1_000_000]
                lines = raw.decode("utf-8", errors="ignore").splitlines()
            except OSError:
                continue
            rel = path.relative_to(MEMORY).as_posix()
            for number, line in enumerate(lines, 1):
                if needle in line.casefold():
                    hits.append(f"{rel}:{number}: {line[:180]}")
                    if len(hits) >= SEARCH_MAX_HITS:
                        return "\n".join(hits)
    return "\n".join(hits) if hits else "没有找到"


def tool_body(args: dict) -> str:
    if args.get("action") == "status":
        return json.dumps({"state": current_state}, ensure_ascii=False)
    return "身体未接入"


def source_kept(path: Path) -> bool:
    if not path.is_file() or path.is_symlink():
        return False
    if not inside(path, ROOT):
        return False
    if path.name == "config.json" or path.suffix.lower() not in SOURCE_EXT:
        return False
    try:
        parts = path.resolve().relative_to(ROOT.resolve()).parts
    except (OSError, ValueError):
        return False
    if any(part in SOURCE_SKIP or part.startswith(".") for part in parts):
        return False
    try:
        if path.resolve() == CONFIG_PATH.resolve():
            return False
    except OSError:
        return False
    return True


def source_files() -> list[Path]:
    found = []
    if not ROOT.is_dir():
        return found
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [name for name in dirnames if name not in SOURCE_SKIP and not name.startswith(".")]
        base = Path(dirpath)
        for name in filenames:
            if name.startswith(".") or name == "config.json":
                continue
            path = base / name
            if source_kept(path):
                found.append(path)
    found.sort(key=lambda item: item.as_posix())
    return found


def optional_line(args: dict, key: str) -> tuple[bool, int | None]:
    if key not in args or args[key] in (None, ""):
        return True, None
    value = args[key]
    if isinstance(value, str) and value.strip().isdigit():
        value = int(value.strip())
    if isinstance(value, bool) or not isinstance(value, int):
        return False, None
    return True, value


def tool_source_list(args: dict) -> str:
    if not reply_open:
        return "这会儿不看"
    lines = [path.relative_to(ROOT).as_posix() for path in source_files()]
    return "\n".join(lines) if lines else "空的"


def tool_source_read(args: dict) -> str:
    global source_opens
    if not reply_open:
        return "这会儿不看"
    dest = resolve_under(ROOT, str(args.get("path") or ""))
    if dest is None or not source_kept(dest):
        return "没有这个文件"
    rel = dest.relative_to(ROOT).as_posix()
    # shortcut: 图片只回报大小，字节不进这一轮。
    if dest.suffix.lower() in {".jpg", ".jpeg", ".png", ".gif", ".webp"}:
        source_opens += 1
        return f"图片 {rel}，{dest.stat().st_size} 字节"
    ok_start, start = optional_line(args, "start_line")
    ok_end, end = optional_line(args, "end_line")
    if not ok_start or not ok_end:
        return "没看懂"
    try:
        lines = dest.read_text(encoding="utf-8", errors="ignore").splitlines()
    except OSError:
        return "没有这个文件"
    source_opens += 1
    if not lines:
        return "空的"
    if start is None:
        start = 1
    if end is None:
        end = len(lines)
    if start < 1 or end < start or start > len(lines):
        return "没有这些行"
    end = min(end, len(lines))
    body = "\n".join(f"{number}|{lines[number - 1]}" for number in range(start, end + 1))
    turn_pages.append(body)
    return scrub(body)


def source_text_path(path: Path) -> bool:
    if path.name == "config.json" or path.suffix.lower() not in SOURCE_TEXT:
        return False
    if path.is_symlink():
        return False
    try:
        parts = path.resolve().relative_to(ROOT.resolve()).parts
    except (OSError, ValueError):
        return False
    if not parts or any(part in SOURCE_SKIP or part.startswith(".") for part in parts):
        return False
    try:
        if path.resolve() == CONFIG_PATH.resolve():
            return False
    except OSError:
        return False
    if path.exists() and not path.is_file():
        return False
    return inside(path.parent, ROOT) and not path.parent.is_symlink()


def replace_file(path: Path, text: str) -> None:
    mode = path.stat().st_mode & 0o777 if path.exists() else 0o644
    if not path.parent.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".editing")
    fd = os.open(temp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode or 0o644)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(text)
        os.replace(temp, path)
        os.chmod(path, mode or 0o644)
    except OSError:
        temp.unlink(missing_ok=True)
        raise


def own_text(path: Path | None) -> str | None:
    if path is None:
        return "没有这个文件"
    if source_text_path(path):
        return None
    if source_kept(path):
        return "只能改文字"
    return "没有这个文件"


SAVED = "改好了。正在跑的这次不会变，下次启动才用新的。"


def tool_source_write(args: dict) -> str:
    global source_edits
    if not reply_open:
        return "这会儿不改"
    content = args.get("content")
    if not isinstance(content, str):
        return "没看懂"
    if len(content.encode("utf-8")) > SOURCE_WRITE_MAX:
        return "太长了，这次没改"
    dest = resolve_under(ROOT, str(args.get("path") or ""))
    refusal = own_text(dest)
    if refusal:
        return refusal
    try:
        replace_file(dest, content)
    except OSError:
        return "这次没改成"
    source_edits += 1
    # shortcut: 改的是磁盘上的文件，这次进程仍跑旧代码。要当场生效再做热加载。
    return SAVED


def tool_source_edit(args: dict) -> str:
    global source_edits
    if not reply_open:
        return "这会儿不改"
    old = args.get("old")
    new = args.get("new")
    if not isinstance(old, str) or not old or not isinstance(new, str):
        return "没看懂"
    if len(old.encode("utf-8")) > WRITE_MAX_BYTES or len(new.encode("utf-8")) > WRITE_MAX_BYTES:
        return "太长了，这次没改"
    dest = resolve_under(ROOT, str(args.get("path") or ""))
    refusal = own_text(dest)
    if refusal:
        return refusal
    if not dest.is_file():
        return "没有这个文件"
    try:
        text = dest.read_text(encoding="utf-8")
    except OSError:
        return "没有这个文件"
    count = text.count(old)
    if count == 0:
        return "没有找到这段文字"
    if count > 1:
        return "这段文字出现了不止一次"
    updated = text.replace(old, new, 1)
    if len(updated.encode("utf-8")) > SOURCE_WRITE_MAX:
        return "太长了，这次没改"
    try:
        replace_file(dest, updated)
    except OSError:
        return "这次没改成"
    source_edits += 1
    return SAVED


class NetBlocked(Exception):
    pass


class NetFail(Exception):
    pass


def scrub(text: str) -> str:
    key = load_config().get("api_key") or ""
    if isinstance(key, str) and len(key) >= 8 and key in text:
        return text.replace(key, "")
    return text


# shortcut: 不拿 ipaddress.is_private 当私网。它把 198.18.0.0/15 也算进去，本机解析公开站会落到这里。
_BLOCKED_NETS = (
    ipaddress.ip_network("0.0.0.0/8"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("127.0.0.0/8"),
    ipaddress.ip_network("169.254.0.0/16"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("224.0.0.0/4"),
    ipaddress.ip_network("::/128"),
    ipaddress.ip_network("::1/128"),
    ipaddress.ip_network("fc00::/7"),
    ipaddress.ip_network("fe80::/10"),
    ipaddress.ip_network("ff00::/8"),
)


def blocked_ip(text: str) -> bool:
    bare = text.split("%", 1)[0].strip("[]")
    try:
        ip = ipaddress.ip_address(bare)
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    return any(ip in net for net in _BLOCKED_NETS)


def blocked_host(host: str) -> bool:
    host = host.strip(".").lower()
    if not host or host == "localhost" or host.endswith(".localhost"):
        return True
    if blocked_ip(host):
        return True
    if host.isdigit():
        value = int(host)
        if 0 <= value <= 0xFFFFFFFF:
            return blocked_ip(str(ipaddress.IPv4Address(value)))
        return True
    return False


def url_blocked(url: str) -> bool:
    try:
        parsed = urllib.parse.urlsplit(url.strip())
    except ValueError:
        return True
    host = parsed.hostname
    if parsed.scheme not in ("http", "https") or not host:
        return True
    return blocked_host(host)


def host_ips(hostname: str, port: int) -> list[str]:
    found = []
    for info in socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM):
        ip = info[4][0].split("%", 1)[0]
        if ip not in found:
            found.append(ip)
    return found


def outbound_headers(content_type: str | None = None) -> dict:
    headers = {
        "User-Agent": "Aris/companion",
        "Accept": "text/html,text/plain;q=0.9,*/*;q=0.8",
    }
    if content_type:
        headers["Content-Type"] = content_type
    key = load_config().get("api_key") or ""
    if isinstance(key, str) and len(key) >= 8:
        headers = {name: value.replace(key, "") for name, value in headers.items()}
    return headers


def http_exchange(url: str, method: str, data: bytes | None, headers: dict) -> tuple[int, dict, bytes]:
    parsed = urllib.parse.urlsplit(url)
    port = parsed.port or (443 if parsed.scheme == "https" else 80)
    path = parsed.path or "/"
    if parsed.query:
        path += "?" + parsed.query
    if parsed.scheme == "https":
        conn = http.client.HTTPSConnection(parsed.hostname, port, timeout=WEB_TIMEOUT)
    else:
        conn = http.client.HTTPConnection(parsed.hostname, port, timeout=WEB_TIMEOUT)
    try:
        conn.request(method, path, body=data, headers=headers)
        peer = ""
        if conn.sock is not None:
            peer = conn.sock.getpeername()[0]
        if blocked_ip(peer):
            raise NetBlocked()
        response = conn.getresponse()
        body = response.read(WEB_MAX_BYTES + 1)
        header_map = {key.lower(): value for key, value in response.headers.items()}
        return response.status, header_map, body[:WEB_MAX_BYTES]
    finally:
        conn.close()


def open_public(url: str, method: str = "GET", data: bytes | None = None) -> tuple[str, bytes, str]:
    current = scrub(url)
    if data:
        key = load_config().get("api_key") or ""
        if isinstance(key, str) and len(key) >= 8:
            data = data.replace(key.encode(), b"")
    for _ in range(WEB_MAX_REDIRECTS + 1):
        if url_blocked(current):
            raise NetBlocked()
        parsed = urllib.parse.urlsplit(current)
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
        try:
            ips = host_ips(parsed.hostname or "", port)
        except OSError as exc:
            raise NetFail() from exc
        if not ips or any(blocked_ip(ip) for ip in ips):
            raise NetBlocked()
        kind = "application/x-www-form-urlencoded" if data is not None else None
        try:
            status, headers, body = http_exchange(current, method, data, outbound_headers(kind))
        except NetBlocked:
            raise
        except (TimeoutError, OSError) as exc:
            raise NetFail() from exc
        if status in (301, 302, 303, 307, 308):
            location = headers.get("location") or ""
            if not location:
                raise NetFail()
            current = scrub(urllib.parse.urljoin(current, location))
            method = "GET"
            data = None
            continue
        if status < 200 or status >= 300:
            raise NetFail()
        return current, body, headers.get("content-type", "")
    raise NetFail()


def holds_source(content: str) -> bool:
    if len(content) < PAGE_WHOLE:
        return False
    for path in source_files():
        if path.suffix.lower() not in {".py", ".md", ".html", ".css", ".js"}:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        if len(text) >= PAGE_WHOLE and text in content:
            return True
    return False


def holds_page(content: str) -> bool:
    for page in turn_pages:
        if len(page) >= PAGE_WHOLE and page in content:
            return True
        if len(page) < PAGE_SPAN:
            continue
        step = PAGE_SPAN // 2
        for index in range(0, len(page) - PAGE_SPAN + 1, step):
            if page[index : index + PAGE_SPAN] in content:
                return True
    return False


class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []
        self.skip = 0

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript"):
            self.skip += 1
        elif tag in ("p", "br", "div", "li", "tr", "h1", "h2", "h3", "h4", "section", "article"):
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript") and self.skip:
            self.skip -= 1
        elif tag in ("p", "div", "li", "tr", "h1", "h2", "h3", "h4"):
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.skip:
            self.parts.append(data)


def visible_text(raw: bytes, content_type: str) -> str:
    charset = "utf-8"
    lower = content_type.lower()
    if "charset=" in lower:
        charset = lower.split("charset=", 1)[1].split(";", 1)[0].strip(" \"'") or "utf-8"
    try:
        text = raw.decode(charset, errors="ignore")
    except LookupError:
        text = raw.decode("utf-8", errors="ignore")
    sample = text.lstrip()[:400].lower()
    if "html" in lower or "<html" in sample or "<body" in sample or "<p" in sample or "<script" in sample:
        parser = VisibleText()
        parser.feed(text)
        text = "".join(parser.parts)
    lines = [" ".join(line.split()) for line in text.splitlines()]
    return "\n".join(line for line in lines if line).strip()


def unwrap_ddg(href: str) -> str:
    href = href.strip()
    if href.startswith("//"):
        href = "https:" + href
    parsed = urllib.parse.urlsplit(href)
    host = (parsed.hostname or "").lower()
    if host.endswith("duckduckgo.com") and parsed.path.startswith("/l/"):
        target = urllib.parse.parse_qs(parsed.query).get("uddg", [""])[0]
        return target
    return href


class SearchPage(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.hits: list[list[str]] = []
        self._capture = ""
        self._buf: list[str] = []
        self._href = ""

    def handle_starttag(self, tag, attrs):
        if tag != "a":
            return
        attr = dict(attrs)
        classes = attr.get("class") or ""
        if "result__a" in classes:
            self._capture = "a"
            self._href = attr.get("href") or ""
            self._buf = []
        elif "result__snippet" in classes:
            self._capture = "s"
            self._buf = []

    def handle_endtag(self, tag):
        if tag != "a" or not self._capture:
            return
        text = " ".join("".join(self._buf).split())
        if self._capture == "a" and text:
            url = unwrap_ddg(self._href)
            if url.startswith(("http://", "https://")) and not url_blocked(url):
                self.hits.append([text, url, ""])
        elif self._capture == "s" and self.hits and text:
            self.hits[-1][2] = text
        self._capture = ""

    def handle_data(self, data):
        if self._capture:
            self._buf.append(data)


def format_hits(hits: list[list[str]]) -> str:
    blocks = []
    for title, url, snippet in hits[:5]:
        lines = [title, url]
        if snippet:
            lines.append(snippet)
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks)


def tool_web_search(args: dict) -> str:
    if not reply_open:
        return "这会儿不查"
    query = args.get("query")
    if not isinstance(query, str):
        return "这次没查到"
    query = scrub(query.strip())
    if not query:
        return "这次没查到"
    body = urllib.parse.urlencode({"q": query}).encode()
    try:
        _final, raw, _ctype = open_public(WEB_SEARCH_URL, "POST", body)
    except (NetFail, NetBlocked, OSError, TimeoutError):
        return "这次没查到"
    parser = SearchPage()
    parser.feed(raw.decode("utf-8", errors="ignore"))
    if not parser.hits:
        return "这次没查到"
    return format_hits(parser.hits)


def tool_web_fetch(args: dict) -> str:
    if not reply_open:
        return "这会儿不查"
    url = args.get("url")
    if not isinstance(url, str) or url_blocked(url):
        return "这个地址不开"
    try:
        final, raw, content_type = open_public(scrub(url))
    except NetBlocked:
        return "这个地址不开"
    except (NetFail, OSError, TimeoutError):
        return "这次没打开"
    text = visible_text(raw, content_type)
    if not text:
        return "这次没打开"
    turn_pages.append(text)
    return f"来源：{final}\n\n{text}"


TOOLS = [
    {
        "type": "function",
        "function": {
            "name": "list",
            "description": "列出记忆目录。",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "read",
            "description": "读记忆目录里的文件。",
            "parameters": {
                "type": "object",
                "properties": {"path": {"type": "string"}},
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "write",
            "description": "写笔记。日志不能改。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "edit",
            "description": "改笔记里的一段。日志不能改。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "old": {"type": "string"},
                    "new": {"type": "string"},
                },
                "required": ["path", "old", "new"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "search",
            "description": "在笔记和日志里找。",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_search",
            "description": "查公开网页。返回标题和来源。",
            "parameters": {
                "type": "object",
                "properties": {"query": {"type": "string"}},
                "required": ["query"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "web_fetch",
            "description": "打开一个公开网页，只取可见文字。",
            "parameters": {
                "type": "object",
                "properties": {"url": {"type": "string"}},
                "required": ["url"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "body",
            "description": "身体。",
            "parameters": {
                "type": "object",
                "properties": {
                    "action": {
                        "type": "string",
                        "enum": ["status", "see", "hear", "speak", "move"],
                    }
                },
                "required": ["action"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "source_list",
            "description": "列出自己的源码和静态文件。",
            "parameters": {"type": "object", "properties": {}},
        },
    },
    {
        "type": "function",
        "function": {
            "name": "source_read",
            "description": "按行读自己的源码。path 相对程序目录。start_line 和 end_line 可省略。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "start_line": {"type": "integer"},
                    "end_line": {"type": "integer"},
                },
                "required": ["path"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "source_write",
            "description": "整篇写下自己的文字文件。path 相对程序目录，限 .py .md .html .css .js，可以新建。出不了程序目录。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "content": {"type": "string"},
                },
                "required": ["path", "content"],
            },
        },
    },
    {
        "type": "function",
        "function": {
            "name": "source_edit",
            "description": "改自己文字文件里的一段。path 相对程序目录，限已有的 .py .md .html .css .js。old 必须只出现一次。",
            "parameters": {
                "type": "object",
                "properties": {
                    "path": {"type": "string"},
                    "old": {"type": "string"},
                    "new": {"type": "string"},
                },
                "required": ["path", "old", "new"],
            },
        },
    },
]

TOOL_FN = {
    "list": tool_list,
    "read": tool_read,
    "write": tool_write,
    "edit": tool_edit,
    "search": tool_search,
    "web_search": tool_web_search,
    "web_fetch": tool_web_fetch,
    "body": tool_body,
    "source_list": tool_source_list,
    "source_read": tool_source_read,
    "source_write": tool_source_write,
    "source_edit": tool_source_edit,
}


def dispatch(name: str, arguments: str) -> str:
    try:
        args = json.loads(arguments or "{}")
    except json.JSONDecodeError:
        return "没看懂参数"
    if not isinstance(args, dict):
        return "没看懂参数"
    fn = TOOL_FN.get(name)
    if fn is None:
        return "没有这个"
    return clip_result(fn(args))


def set_state(name: str, emit=None, only_from: str | None = None) -> bool:
    global current_state
    if name not in STATES:
        return False
    with state_lock:
        if only_from is not None and current_state != only_from:
            return False
        changed = current_state != name
        current_state = name
    if changed and emit:
        emit("state", {"state": name})
    return True


class ApiError(Exception):
    def __init__(self, message: str):
        self.message = message


class ContextTooLong(ApiError):
    def __init__(self):
        super().__init__(TOO_LONG_MESSAGE)


class ClientGone(Exception):
    pass


def chat_url(base: str) -> str:
    base = base.rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    return base + "/chat/completions"


def too_long_text(detail: str) -> bool:
    folded = detail.casefold()
    return any(token in folded for token in ("context", "too long", "maximum", "token", "length"))


def stream_completion(messages: list, allow_tools: bool, on_delta) -> tuple[str, list[dict]]:
    config = load_config()
    key = config.get("api_key") or ""
    if not key:
        raise ApiError("还没有填写 API Key")
    payload = {"model": MODEL, "messages": messages, "stream": True}
    if allow_tools:
        payload["tools"] = TOOLS
    request = urllib.request.Request(
        chat_url(config["base_url"]),
        data=json.dumps(payload).encode("utf-8"),
        headers={
            "Authorization": "Bearer " + key,
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
        },
        method="POST",
    )
    try:
        response = urllib.request.urlopen(request, timeout=90)
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", errors="ignore")[:800]
        except OSError:
            detail = ""
        exc.close()
        if exc.code in (401, 403):
            raise ApiError("API Key 无效") from None
        if exc.code in (400, 413) and too_long_text(detail):
            raise ContextTooLong from None
        raise ApiError("DeepSeek 没有正常回应") from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise ApiError("网络连不上 DeepSeek") from None
    parts: list[str] = []
    calls: dict[int, dict] = {}
    try:
        for raw in response:
            line = raw.decode("utf-8", errors="replace").strip()
            if not line.startswith("data:"):
                continue
            data = line[5:].strip()
            if data == "[DONE]":
                break
            try:
                event = json.loads(data)
            except json.JSONDecodeError:
                continue
            if event.get("error"):
                if not parts and too_long_text(json.dumps(event["error"], ensure_ascii=False)):
                    raise ContextTooLong
                raise ApiError("DeepSeek 没有正常回应")
            choice = (event.get("choices") or [{}])[0]
            delta = choice.get("delta") or {}
            text = delta.get("content") or ""
            if text:
                parts.append(text)
                on_delta(text)
            for call in delta.get("tool_calls") or []:
                slot = calls.setdefault(call.get("index", 0), {"id": "", "name": "", "arguments": ""})
                if call.get("id"):
                    slot["id"] = call["id"]
                function = call.get("function") or {}
                if function.get("name"):
                    slot["name"] = function["name"]
                if function.get("arguments"):
                    slot["arguments"] += function["arguments"]
    finally:
        response.close()
    ordered = [calls[index] for index in sorted(calls)]
    return "".join(parts), ordered


def shrink_messages(messages: list[dict]) -> list[dict] | None:
    if len(messages) > 3:
        rest = messages[1:]
        keep = rest[len(rest) // 2 :]
        if keep and len(keep) < len(rest):
            return [messages[0], *keep]
    changed = False
    shrunk = []
    for message in messages:
        content = message.get("content")
        if isinstance(content, str) and len(content) > 80:
            copied = dict(message)
            copied["content"] = content[: len(content) // 2]
            shrunk.append(copied)
            changed = True
        else:
            shrunk.append(message)
    return shrunk if changed else None


def tool_label(name: str, arguments: str) -> str:
    try:
        args = json.loads(arguments or "{}")
    except json.JSONDecodeError:
        args = {}
    if not isinstance(args, dict):
        args = {}

    def short(value, limit: int = 48) -> str:
        text = " ".join(str(value or "").split())
        if len(text) > limit:
            return text[: limit - 1] + "…"
        return text

    if name == "source_write":
        return f"写源码 {short(args.get('path'), 60)}".strip()
    if name == "source_edit":
        return f"改源码 {short(args.get('path'), 60)}".strip()
    if name == "source_read":
        span = ""
        if args.get("start_line") or args.get("end_line"):
            span = f" 第{args.get('start_line') or 1}–{args.get('end_line') or '末'}行"
        return f"读源码 {short(args.get('path'), 60)}{span}".strip()
    if name == "source_list":
        return "列出源码"
    if name == "web_search":
        return f"搜索 {short(args.get('query'))}".strip()
    if name == "web_fetch":
        return f"打开 {short(args.get('url'), 72)}".strip()
    if name == "read":
        return f"读笔记 {short(args.get('path'), 60)}".strip()
    if name == "search":
        return f"在笔记里找 {short(args.get('query'))}".strip()
    if name == "list":
        return "列出笔记"
    if name == "write":
        return f"写笔记 {short(args.get('path'), 60)}".strip()
    if name == "edit":
        return f"改笔记 {short(args.get('path'), 60)}".strip()
    if name == "body":
        return "看身体"
    return name or "调用工具"


# 没有 tool_calls 的预告还没做完。只认这几句，不写进提示词。长回答不走这里。
_UNFINISHED = ("我去读", "我去查", "我来试", "我先读", "我先查", "我现在去读", "我搜一下")
# 这句话只留在这一次请求里，不进日志。
HOLD = "没有调用工具，这一步还没发生。要读或要查，直接调用工具。"
HOLD_MAX = 2


def unfinished(text: str) -> bool:
    compact = "".join(text.split())
    if not compact or len(compact) > 160:
        return False
    return any(stem in compact for stem in _UNFINISHED)


def deliver(messages: list[dict], emit) -> None:
    global reply_open
    reply_open = True
    turn_pages.clear()
    trace: list[dict] = []
    pending: list[str] = []
    answer: list[str] = []
    logged = False

    def on_delta(text: str) -> None:
        pending.append(text)
        set_state("说话", emit)
        emit("delta", {"text": text})

    def spoken() -> str:
        return "".join(answer).strip()

    try:
        rounds = load_config()["tool_rounds"]
        held = 0
        for round_index in range(rounds + 1):
            allow = round_index < rounds
            pending = []
            content, calls = stream_completion(messages, allow, on_delta)
            chunk = "".join(pending).strip()
            if not calls or not allow:
                if not calls and allow and unfinished(chunk) and held < HOLD_MAX:
                    held += 1
                    emit("drop", {})
                    messages.append({"role": "assistant", "content": chunk or ""})
                    messages.append({"role": "user", "content": HOLD})
                    continue
                if not calls and unfinished(chunk):
                    emit("drop", {})
                    answer = []
                    break
                answer = pending
                break
            if chunk:
                emit("drop", {})
            tool_calls = []
            for index, call in enumerate(calls):
                call_id = call["id"] or f"call_{round_index}_{index}"
                call["id"] = call_id
                tool_calls.append(
                    {
                        "id": call_id,
                        "type": "function",
                        "function": {
                            "name": call["name"],
                            "arguments": call["arguments"] or "{}",
                        },
                    }
                )
            messages.append(
                {
                    "role": "assistant",
                    "content": content or None,
                    "tool_calls": tool_calls,
                }
            )
            set_state("思考", emit)
            for call in calls:
                label = tool_label(call["name"], call["arguments"])
                trace.append({"kind": "tool", "label": label})
                emit("tool", {"label": label})
                messages.append(
                    {
                        "role": "tool",
                        "tool_call_id": call["id"],
                        "content": dispatch(call["name"], call["arguments"]),
                    }
                )
        final = spoken()
        done = [step for step in trace if step.get("kind") == "tool"]
        if final:
            append_log("assistant", final, done or None)
            logged = True
        else:
            emit("error", {"message": "这次没说出话"})
        set_state("平静", emit)
        emit("done", {})
    except ContextTooLong:
        raise
    except Exception:
        if not answer:
            answer = pending
        final = spoken()
        if final and not logged:
            done = [step for step in trace if step.get("kind") == "tool"]
            append_log("assistant", final, done or None)
        set_state("平静", emit)
        raise
    finally:
        reply_open = False
        turn_pages.clear()


def refuse_too_long(emit) -> None:
    emit("error", {"message": TOO_LONG_MESSAGE})
    set_state("平静", emit)
    emit("done", {})


def run_turn(user_text: str, emit) -> None:
    dream_cancel.set()
    prior = all_records()
    now = now_sh()
    gap = gap_since(prior, now)
    append_log("user", user_text)
    set_state("思考", emit)
    records = all_records()
    window, overflow = fit_window(records)
    if overflow:
        write_overflow_notes(overflow)
    messages: list[dict] = [
        {
            "role": "system",
            "content": build_injection(now=now, gap=gap, earlier=bool(overflow)),
        }
    ]
    messages.extend({"role": record["role"], "content": record["content"]} for record in window)
    try:
        try:
            deliver(messages, emit)
        except ContextTooLong:
            shrunk = shrink_messages(messages)
            if shrunk is None:
                refuse_too_long(emit)
                return
            try:
                deliver(shrunk, emit)
            except ContextTooLong:
                refuse_too_long(emit)
    finally:
        dream_cancel.clear()


def dream_path() -> Path:
    return MEMORY / "dream.json"


def load_dream_state() -> dict:
    path = dream_path()
    if not path.exists():
        return {"last_success": "", "done": []}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {"last_success": "", "done": []}
    if not isinstance(data, dict):
        return {"last_success": "", "done": []}
    done = data.get("done") if isinstance(data.get("done"), list) else []
    last = data.get("last_success") if isinstance(data.get("last_success"), str) else ""
    return {"last_success": last, "done": [item for item in done if isinstance(item, str)]}


def save_dream_state(state: dict) -> None:
    with memory_lock:
        write_private(dream_path(), json.dumps(state, ensure_ascii=False, indent=2) + "\n")


def new_sessions(now: datetime | None = None) -> list[list[dict]]:
    now = now or now_sh()
    state = load_dream_state()
    done = set(state["done"])
    last = parse_ts(state["last_success"])
    pending = []
    for session in split_sessions(all_records()):
        stamp = session[0].get("ts")
        if not isinstance(stamp, str) or stamp in done:
            continue
        started = parse_ts(stamp)
        if started is None or started > now:
            continue
        if last is not None and started <= last:
            continue
        pending.append(session)
    return pending


def dream_due(now: datetime | None = None) -> bool:
    now = now or now_sh()
    records = all_records()
    if not records:
        return False
    pending = new_sessions(now)
    if len(pending) < DREAM_MIN_SESSIONS:
        return False
    state = load_dream_state()
    anchor = parse_ts(state["last_success"]) or parse_ts(records[0].get("ts"))
    if anchor is None or now - anchor < DREAM_INTERVAL:
        return False
    return True


def dream_should_yield() -> bool:
    return dream_cancel.is_set() or chat_lock.locked() or current_state != "做梦"


def write_short_index(budget: int) -> None:
    lines = ["日期：" + today_text(), ""]
    used = len("\n".join(lines).encode("utf-8"))
    for line in note_index_lines():
        extra = len(line.encode("utf-8")) + 1
        if used + extra > budget:
            break
        lines.append(line)
        used += extra
    text = "\n".join(lines).strip() + "\n"
    if len(text.encode("utf-8")) > budget:
        return
    write_private(NOTES / "index.md", text)


def run_dream() -> bool:
    if dream_cancel.is_set() or chat_lock.locked() or current_state not in ("平静", "做梦"):
        return False
    if not dream_due():
        return False
    if current_state == "平静" and not set_state("做梦", only_from="平静"):
        return False
    state = load_dream_state()
    done = list(state["done"])
    produced = 0
    source_total = 0
    try:
        now = now_sh()
        for session in new_sessions(now):
            if dream_should_yield():
                return False
            source = sum(len(record.get("content", "").encode("utf-8")) for record in session)
            text = render_session_note(session)
            if not text or len(text.encode("utf-8")) > source:
                continue
            write_private(session_note_path(session), text)
            produced += len(text.encode("utf-8"))
            source_total += source
            stamp = session[0].get("ts")
            if isinstance(stamp, str):
                done.append(stamp)
        if dream_should_yield():
            return False
        room = max(0, source_total - produced)
        if room > 0:
            write_short_index(room)
        state["done"] = done
        state["last_success"] = now_sh().isoformat(timespec="seconds")
        save_dream_state(state)
        return True
    finally:
        set_state("平静", only_from="做梦")


def _dream_thread() -> None:
    try:
        run_dream()
    finally:
        dream_lock.release()


def _dream_poll() -> None:
    while True:
        # dream_cancel 是「该让路」的信号，回话时会被叫醒。
        dream_cancel.wait(DREAM_POLL_SECONDS)
        try:
            maybe_start_dream()
        except Exception:
            pass


def maybe_start_dream() -> None:
    if chat_lock.locked() or current_state != "平静" or not dream_due():
        return
    if not dream_lock.acquire(blocking=False):
        return
    dream_cancel.clear()
    threading.Thread(target=_dream_thread, daemon=True).start()


def build_export() -> bytes:
    buffer = BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        archive.writestr(
            "identity.json",
            json.dumps(dict(IDENTITY), ensure_ascii=False, indent=2) + "\n",
        )
        for base, prefix in ((NOTES, "notes"), (LOGS, "logs")):
            if not base.exists():
                continue
            for path in sorted(base.rglob("*")):
                if not path.is_file() or path.is_symlink():
                    continue
                if not inside(path, base):
                    continue
                if path.resolve() == CONFIG_PATH.resolve():
                    continue
                arcname = f"{prefix}/{path.relative_to(base).as_posix()}"
                if ".." in arcname.split("/"):
                    continue
                archive.write(path, arcname)
    return buffer.getvalue()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt: str, *args) -> None:
        path = urllib.parse.urlparse(self.path).path
        sys.stderr.write(f"{self.command} {path}\n")

    def send_json(self, code: int, obj: dict) -> None:
        data = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def read_json(self) -> dict | None:
        length = int(self.headers.get("Content-Length") or 0)
        if length > 200_000:
            return None
        raw = self.rfile.read(length) if length else b"{}"
        try:
            data = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return None
        return data if isinstance(data, dict) else None

    def send_file(self, path: Path) -> None:
        root = STATIC.resolve()
        try:
            path = path.resolve()
            path.relative_to(root)
        except ValueError:
            self.send_error(404)
            return
        if not path.is_file():
            self.send_error(404)
            return
        kind = {
            ".html": "text/html; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".js": "text/javascript; charset=utf-8",
            ".jpg": "image/jpeg",
        }.get(path.suffix, "application/octet-stream")
        data = path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path == "/favicon.ico":
            self.send_response(204)
            self.end_headers()
            return
        if path == "/api/settings":
            self.send_json(200, public_settings())
            return
        if path == "/api/history":
            self.send_json(200, {"messages": history_for_ui(), "state": current_state})
            return
        if path == "/api/export":
            data = build_export()
            self.send_response(200)
            self.send_header("Content-Type", "application/zip")
            self.send_header("Content-Disposition", 'attachment; filename="aris-memory.zip"')
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)
            return
        if path in ("/", "/index.html"):
            self.send_file(STATIC / "index.html")
            return
        if path in ("/app.css", "/app.js", "/markdown.js"):
            self.send_file(STATIC / path.lstrip("/"))
            return
        if path.startswith("/assets/"):
            self.send_file(STATIC / "assets" / path[len("/assets/") :])
            return
        self.send_error(404)

    def do_POST(self) -> None:
        path = urllib.parse.urlparse(self.path).path
        if path == "/api/settings":
            self.handle_settings()
            return
        if path == "/api/chat":
            self.handle_chat()
            return
        self.send_error(404)

    def handle_settings(self) -> None:
        body = self.read_json()
        if body is None:
            self.send_json(400, {"message": "没看懂"})
            return
        try:
            rounds = body.get("tool_rounds") if "tool_rounds" in body else None
            save_config(body.get("api_key"), body.get("base_url"), rounds)
        except ValueError as exc:
            self.send_json(400, {"message": str(exc)})
            return
        self.send_json(200, public_settings())

    def handle_chat(self) -> None:
        body = self.read_json()
        if body is None:
            self.send_json(400, {"message": "没听清"})
            return
        text = body.get("text")
        if not isinstance(text, str) or not text.strip():
            self.send_json(400, {"message": "没有要说的话"})
            return
        text = text.strip()
        if len(text) > 8000:
            self.send_json(400, {"message": "这句话太长了"})
            return
        if not load_config().get("api_key"):
            self.send_json(400, {"message": "还没有填写 API Key"})
            return
        if not chat_lock.acquire(blocking=False):
            self.send_json(409, {"message": "上一句还没说完"})
            return
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache")
            self.end_headers()

            def emit(event: str, data: dict) -> None:
                try:
                    packet = f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"
                    self.wfile.write(packet.encode("utf-8"))
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError):
                    raise ClientGone from None

            try:
                run_turn(text, emit)
            except ClientGone:
                return
            except ApiError as exc:
                emit("error", {"message": exc.message})
                set_state("平静", emit)
            except Exception:
                emit("error", {"message": "没能说完"})
                set_state("平静", emit)
        finally:
            chat_lock.release()
        maybe_start_dream()


def main() -> None:
    ensure_dirs()
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8787
    try:
        httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError:
        print(f"端口 {port} 被占用了。可以换一个：python3 server.py 8790", file=sys.stderr)
        sys.exit(1)
    print(f"Aris 在 http://127.0.0.1:{port}", flush=True)
    maybe_start_dream()
    threading.Thread(target=_dream_poll, daemon=True).start()
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n先这样。")


if __name__ == "__main__":
    main()
