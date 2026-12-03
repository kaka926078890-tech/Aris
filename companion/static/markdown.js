// 只生成固定几种标签。原文里的 HTML 当文字，链接只留 http/https。
function renderMarkdown(root, source) {
  root.replaceChildren();
  const lines = String(source || "").replace(/\r\n/g, "\n").split("\n");
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) {
      index += 1;
      continue;
    }
    if (line.startsWith("```")) {
      const buf = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith("```")) {
        buf.push(lines[index]);
        index += 1;
      }
      if (index < lines.length) index += 1;
      const pre = document.createElement("pre");
      const code = document.createElement("code");
      code.textContent = buf.join("\n");
      pre.appendChild(code);
      root.appendChild(pre);
      continue;
    }
    const heading = /^(#{1,3})\s+(\S.*)$/.exec(line);
    if (heading) {
      const node = document.createElement("h" + (heading[1].length + 1));
      appendInline(node, heading[2]);
      root.appendChild(node);
      index += 1;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) {
        buf.push(lines[index].replace(/^>\s?/, ""));
        index += 1;
      }
      const quote = document.createElement("blockquote");
      appendInline(quote, buf.join("\n"));
      root.appendChild(quote);
      continue;
    }
    if (/^[-*]\s+\S/.test(line)) {
      const list = document.createElement("ul");
      while (index < lines.length && /^[-*]\s+\S/.test(lines[index])) {
        const item = document.createElement("li");
        appendInline(item, lines[index].replace(/^[-*]\s+/, ""));
        list.appendChild(item);
        index += 1;
      }
      root.appendChild(list);
      continue;
    }
    if (/^\d+\.\s+\S/.test(line)) {
      const list = document.createElement("ol");
      while (index < lines.length && /^\d+\.\s+\S/.test(lines[index])) {
        const item = document.createElement("li");
        appendInline(item, lines[index].replace(/^\d+\.\s+/, ""));
        list.appendChild(item);
        index += 1;
      }
      root.appendChild(list);
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      root.appendChild(document.createElement("hr"));
      index += 1;
      continue;
    }
    const buf = [line];
    index += 1;
    while (index < lines.length && lines[index].trim() && !blockStart(lines[index])) {
      buf.push(lines[index]);
      index += 1;
    }
    const paragraph = document.createElement("p");
    appendInline(paragraph, buf.join("\n"));
    root.appendChild(paragraph);
  }
}

function blockStart(line) {
  return (
    line.startsWith("```") ||
    /^(#{1,3})\s+\S/.test(line) ||
    /^>\s?/.test(line) ||
    /^[-*]\s+\S/.test(line) ||
    /^\d+\.\s+\S/.test(line) ||
    /^---+$/.test(line.trim())
  );
}

function appendInline(parent, text) {
  const pattern =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(__(?:(?!__).)+__)|(\*[^*\n]+\*)|(\[[^\]]+\]\(https?:\/\/[^)\s]+\))|(https?:\/\/[^\s<]+)|(\n)/g;
  let last = 0;
  for (const match of text.matchAll(pattern)) {
    if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    const token = match[0];
    if (token === "\n") {
      parent.appendChild(document.createElement("br"));
    } else if (token.startsWith("`")) {
      const code = document.createElement("code");
      code.textContent = token.slice(1, -1);
      parent.appendChild(code);
    } else if (token.startsWith("**") || token.startsWith("__")) {
      const strong = document.createElement("strong");
      strong.textContent = token.slice(2, -2);
      parent.appendChild(strong);
    } else if (token.startsWith("*")) {
      const em = document.createElement("em");
      em.textContent = token.slice(1, -1);
      parent.appendChild(em);
    } else if (token.startsWith("[")) {
      const found = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(token);
      parent.appendChild(linkNode(found[2], found[1]));
    } else {
      const href = token.replace(/[.,;:!?)]+$/, "");
      parent.appendChild(linkNode(href, href));
      if (href.length < token.length) {
        parent.appendChild(document.createTextNode(token.slice(href.length)));
      }
    }
    last = match.index + token.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}

function linkNode(href, label) {
  const anchor = document.createElement("a");
  anchor.href = href;
  anchor.textContent = label;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}
