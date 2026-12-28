import { closestSentence, dropOpener, paragraphStarts, parseAnswer, splitSentences } from "./text.js";

const $ = (id) => document.getElementById(id);
const thread = $("thread"), scroll = $("scroll"), input = $("input"), send = $("send");
const reader = $("reader"), desk = $("desk"), stack = $("stack");
const documents = new Map(); // file name -> { title, pages }
let history = [];
let chosen = null; // names of the documents this chat answers from, null = all of them
let chatId = 0; // goes up on "New chat", so a late answer can't land in the new one
let readerRequest = 0;
let lastCite = null;
let current = null; // file name of the open document

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// ---- documents ----

async function openDocument(name, citation) {
  const request = ++readerRequest;
  let doc = documents.get(name);
  if (!doc?.pages) {
    const res = await fetch(`/api/documents/${encodeURIComponent(name)}`).catch(() => null);
    if (request !== readerRequest) return;
    // no file to show (it was moved or deleted): the passage itself is still useful
    const pages = res?.ok ? (await res.json()).pages : citation ? [{ page: citation.page, text: citation.text }] : [];
    if (request !== readerRequest) return;
    doc = { title: name, ...doc, pages };
    if (res?.ok) documents.set(name, doc);
  }

  // keep the lamp where it was, so it glides to the new place instead of jumping
  const same = current === name;
  const scrollTop = desk.scrollTop;
  const lit = [...desk.children].findIndex((sheet) => sheet.classList.contains("lit"));
  const lamp = lit >= 0 ? desk.children[lit].style.cssText : "";

  current = name;
  desk.replaceChildren(...doc.pages.map((page) => renderPage(page, doc.pages.length > 1, citation)));
  if (documents.has(name)) desk.firstElementChild?.prepend(documentTools(name));
  if (!doc.pages.length) desk.append(el("div", "sheet", "This document could not be loaded."));
  if (same && lit >= 0) desk.children[lit].style.cssText = lamp;
  desk.scrollTop = same ? scrollTop : 0;
  renderStack();
  void desk.offsetHeight; // apply the old position before moving to the new one
  light(true);
}

/** Points the lamp at the marked sentence, or at the passage, or at the top of the document. */
function light(scrollThere) {
  const used = [...desk.querySelectorAll(".used")];
  const marks = [...desk.querySelectorAll("mark")]; // one per line when a sentence runs over several
  const targets = marks.length ? marks : used;
  const sheet = targets[0]?.closest(".sheet") ?? desk.firstElementChild;
  if (!sheet?.clientWidth) return; // hidden on a phone until it is opened
  const paper = sheet.getBoundingClientRect();
  const boxOf = (nodes) => {
    const rects = nodes.map((n) => n.getBoundingClientRect());
    const left = Math.min(...rects.map((b) => b.left)), right = Math.max(...rects.map((b) => b.right));
    const top = Math.min(...rects.map((b) => b.top)), bottom = Math.max(...rects.map((b) => b.bottom));
    return { x: (left + right) / 2 - paper.left, y: (top + bottom) / 2 - paper.top, w: right - left, h: bottom - top };
  };

  const box = targets.length ? boxOf(targets) : null;
  const lamp = box
    ? { x: box.x, y: box.y, rx: box.w * 0.85 + 130, ry: box.h * 0.95 + 125 }
    : { x: paper.width * 0.42, y: 150, rx: paper.width * 0.85, ry: 480 };
  for (const other of desk.children) {
    other.classList.toggle("lit", other === sheet);
    if (other !== sheet) { other.style.setProperty("--rx", "0px"); other.style.setProperty("--ry", "0px"); }
  }
  for (const [key, value] of Object.entries(lamp)) sheet.style.setProperty(`--${key}`, `${Math.round(value)}px`);

  sheet.querySelector(".passage")?.remove();
  if (used.length) {
    const passage = el("div", "passage");
    const { y, h } = boxOf(used);
    passage.style.top = `${y - h / 2}px`;
    passage.style.height = `${h}px`;
    sheet.append(passage);
  }

  if (scrollThere) {
    const top = box ? sheet.offsetTop - desk.offsetTop + box.y - desk.clientHeight * 0.42 : 0;
    desk.scrollTo({ top, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }
}
addEventListener("resize", () => light(false));
document.fonts?.ready.then(() => light(false));

function renderPage({ page, text }, showNumber, citation) {
  const wrapped = page !== undefined; // a PDF: line breaks are where the line was full, not where a thought ends
  const sheet = el("article", wrapped ? "sheet wrapped" : "sheet");
  if (showNumber && page) sheet.append(el("p", "page", `Page ${page}`));

  let from = -1, to = -1, marked = null;
  if (citation && citation.page === page) {
    from = text.indexOf(citation.text);
    if (from >= 0) {
      to = from + citation.text.length;
      const sentences = splitSentences(text, wrapped).filter((s) => s.start < to && s.end > from && !/^#/.test(s.text));
      marked = sentences[closestSentence(citation.claim, sentences)] ?? null;
    }
  }

  const lines = [...text.matchAll(/[^\n]+/g)];
  const starts = wrapped ? paragraphStarts(lines.map((m) => m[0])) : [];
  for (const [i, match] of lines.entries()) {
    const line = match[0];
    const start = match.index, end = start + line.length;
    const prefix = line.match(/^(#+|[-*])\s+/)?.[0] ?? "";
    const tag = /^# /.test(prefix) ? "h2" : prefix.startsWith("#") ? "h3" : "p";
    const block = el(tag, prefix && !prefix.startsWith("#") ? "item" : "");
    if (start < to && end > from) block.classList.add("used");

    const bodyStart = start + prefix.length;
    if (marked && marked.start < end && marked.end > start) {
      const a = Math.max(marked.start, bodyStart) - start, b = marked.end - start;
      const mark = el("mark");
      mark.append(...inline(line.slice(a, b)));
      block.append(...inline(line.slice(prefix.length, a)), mark, ...inline(line.slice(b)));
    } else block.append(...inline(line.slice(prefix.length)));
    if (!wrapped) { sheet.append(block); continue; }
    // PDF lines flow together inside a paragraph
    const flow = el("span", block.className);
    flow.append(...block.childNodes, " ");
    if (starts[i]) sheet.append(el("p"));
    sheet.lastElementChild.append(flow);
  }
  return sheet;
}

// **bold** and *italic* as elements. Never innerHTML, so document text can't run as HTML.
function inline(text) {
  return text.split(/(\*\*.+?\*\*|\*[^*]+\*)/).filter(Boolean).map((part) => {
    if (/^\*\*.+\*\*$/.test(part)) return el("strong", "", part.slice(2, -2));
    if (/^\*[^*]+\*$/.test(part)) return el("em", "", part.slice(1, -1));
    return document.createTextNode(part);
  });
}

function showCitation(button, source, claim, { openOnPhone = true } = {}) {
  document.querySelectorAll('.cite[aria-pressed="true"]').forEach((b) => b.setAttribute("aria-pressed", "false"));
  button.setAttribute("aria-pressed", "true");
  if (openOnPhone) {
    lastCite = button;
    reader.classList.add("open");
    if (matchMedia("(max-width: 860px)").matches) $("back").focus();
  }
  openDocument(source.source, { ...source, claim });
}

function closeReader() {
  if (!reader.classList.contains("open")) return;
  reader.classList.remove("open");
  lastCite?.focus();
}
$("back").addEventListener("click", closeReader);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeReader(); });

// ---- which documents this chat answers from ----

function inChat() {
  const names = [...documents.keys()];
  const kept = chosen ? names.filter((name) => chosen.has(name)) : names;
  return kept.length ? kept : names;
}

function choose(names) {
  chosen = names && new Set(names);
  try { localStorage.setItem("docchat.documents", JSON.stringify(names)); } catch { /* private window */ }
  showChoice();
}

function showChoice() {
  const names = inChat();
  input.placeholder = names.length === 1 ? `Ask about ${documents.get(names[0]).title}` : `Ask about these ${names.length} documents`;
  // the sample questions only make sense for the documents that come with the project
  $("samples").hidden = !["employee-handbook.md", "product-faq.md"].every((name) => names.includes(name));
  renderStack();
}

/** The chat's other documents, as sheets lying behind the open one. A long list becomes a menu. */
function renderStack() {
  const inside = inChat();
  const outside = [...documents.keys()].filter((name) => !inside.includes(name));
  if (inside.length > 4 || outside.length) {
    const menu = el("select");
    menu.setAttribute("aria-label", "Choose a document");
    const options = (names) => names.map((name) => new Option(documents.get(name).title, name, false, name === current));
    const group = (label, names) => {
      const node = el("optgroup");
      node.label = label;
      node.append(...options(names));
      return node;
    };
    if (outside.length) menu.append(group("In this chat", inside), group("Not in this chat", outside));
    else menu.append(...options(inside));
    menu.addEventListener("change", () => openDocument(menu.value));
    stack.replaceChildren(menu);
    return;
  }
  const others = inside.filter((name) => name !== current);
  stack.replaceChildren(...others.map((name, i) => {
    const button = el("button", "", documents.get(name).title);
    button.type = "button";
    button.title = "Open this document";
    button.style.setProperty("--depth", others.length - i);
    button.addEventListener("click", () => { openDocument(name); desk.focus({ preventScroll: true }); });
    return button;
  }));
}

/** The small actions in the corner of the open document. */
function documentTools(name) {
  const tools = el("div", "tools");
  const inside = inChat();
  const used = inside.includes(name);
  if (!used || inside.length > 1) {
    const toggle = el("button", "", used ? "Leave out of this chat" : "Use in this chat");
    toggle.type = "button";
    toggle.addEventListener("click", () => {
      choose(used ? inside.filter((n) => n !== name) : [...inside, name]);
      openDocument(used ? inChat()[0] : name);
    });
    tools.append(toggle);
  }
  if (documents.get(name)?.added && canAdd) tools.append(deleteButton(name));
  return tools;
}

// ---- adding and removing ----

const MAX_BYTES = 20 * 1024 * 1024;
let canAdd = false;
let adding = Promise.resolve(); // files are sent one after another

async function loadList() {
  const data = await (await fetch("/api/documents")).json();
  canAdd = data.canAdd;
  $("add").hidden = !canAdd;
  const before = new Map(documents);
  documents.clear();
  for (const { source, ...rest } of data.documents) documents.set(source, { pages: before.get(source)?.pages, ...rest });
  return data.documents;
}

/** mode "here" adds to the current chat, "new" starts one with only these files. */
function addFiles(files, mode) {
  const jobs = [...files].map((file) => {
    const row = el("div", "upload");
    const status = el("span", "", "Waiting");
    row.append(el("b", "", file.name), status);
    $("uploads").append(row);
    return { file, row, status };
  });
  if (!jobs.length) return;
  $("uploads").hidden = false;
  adding = adding.then(() => sendAll(jobs, mode));
}

async function sendAll(jobs, mode) {
  const done = [];
  for (const { file, row, status } of jobs) {
    row.scrollIntoView({ block: "nearest" });
    status.textContent = "Reading…";
    const slow = setTimeout(() => { status.textContent = "Still reading. Long files take a few minutes on Gemini's free plan."; }, 12_000);
    try {
      if (file.size > MAX_BYTES) throw new Error("This file is larger than 20 MB.");
      const res = await fetch(`/api/documents/${encodeURIComponent(file.name)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/octet-stream" },
        body: file,
      });
      if (!res.ok) throw new Error((await res.json()).error);
      documents.delete(file.name); // forget the old text if this replaced a file
      await loadList();
      // the old chat stays until the first new file is ready, so a failed upload loses nothing
      if (mode === "new" && !done.length) startChat([file.name]);
      else if (chosen) choose([...inChat(), file.name]);
      else showChoice();
      status.textContent = "Added";
      row.classList.add("added");
      done.push(file.name);
      setTimeout(() => dismiss(row), 5000);
    } catch (err) {
      status.textContent = err instanceof TypeError ? "This file couldn't be sent. Check that DocChat is running." : err.message;
      row.classList.add("refused");
      const close = el("button", "quiet", "Dismiss");
      close.type = "button";
      close.addEventListener("click", () => dismiss(row));
      row.append(close);
    } finally {
      clearTimeout(slow);
    }
  }
  if (!done.length) return;
  if (mode === "here" && thread.children.length) {
    const what = done.length === 1 ? documents.get(done[0])?.title ?? done[0] : `${done.length} documents`;
    thread.append(el("p", "joined", `${what} joined this chat`));
    scroll.scrollTop = scroll.scrollHeight;
  }
  openDocument(done.at(-1));
}

function dismiss(row) {
  row.remove();
  $("uploads").hidden = !$("uploads").children.length;
}

function deleteButton(name) {
  const button = el("button", "", "Delete");
  button.type = "button";
  button.addEventListener("click", async () => {
    if (!button.classList.contains("sure")) {
      button.classList.add("sure");
      button.textContent = "Delete for good?";
      return;
    }
    const res = await fetch(`/api/documents/${encodeURIComponent(name)}`, { method: "DELETE" }).catch(() => null);
    if (!res?.ok) { button.textContent = "Couldn't delete it. Try again?"; return; }
    documents.delete(name);
    choose(chosen && inChat());
    const next = inChat()[0];
    if (next) openDocument(next);
    else { current = null; desk.replaceChildren(); }
  });
  button.addEventListener("blur", () => { button.classList.remove("sure"); button.textContent = "Delete"; });
  return button;
}

const addMenu = $("add-menu");
let addMode = "here";
function toggleMenu(open) {
  addMenu.hidden = !open;
  $("add").setAttribute("aria-expanded", String(open));
}
$("add").addEventListener("click", () => toggleMenu(addMenu.hidden));
addMenu.addEventListener("click", (e) => {
  const option = e.target.closest("[data-mode]");
  if (!option) return;
  addMode = option.dataset.mode;
  toggleMenu(false);
  $("files").click();
});
document.addEventListener("click", (e) => { if (!e.target.closest(".actions")) toggleMenu(false); });
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !addMenu.hidden) { toggleMenu(false); $("add").focus(); }
});
$("files").addEventListener("change", (e) => { addFiles(e.target.files, addMode); e.target.value = ""; });

// dragging: the left half of the window adds to this chat, the right half starts a new one
const carriesFiles = (e) => canAdd && e.dataTransfer?.types.includes("Files");
const sideOf = (e) => (e.clientX < innerWidth / 2 ? "here" : "new");
addEventListener("dragover", (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  $("drop").hidden = false;
  for (const side of $("drop").children) side.classList.toggle("over", side.dataset.mode === sideOf(e));
});
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").hidden = true; });
addEventListener("drop", (e) => {
  $("drop").hidden = true;
  if (carriesFiles(e)) { e.preventDefault(); addFiles(e.dataTransfer.files, sideOf(e)); }
});

// ---- chat ----

function renderAnswer(container, raw, sources, done) {
  const text = dropOpener(raw, done);
  if (!text) return;
  const nodes = [];
  const numbers = new Map(); // shown as 1, 2, 3 in reading order, whatever ids the model was given
  for (const { bullet, parts } of parseAnswer(text)) {
    const line = el(bullet ? "li" : "p");
    for (const part of parts) {
      if (part.type !== "cite") {
        line.append(part.type === "bold" ? el("strong", "", part.text) : part.text);
        continue;
      }
      const source = sources.find((s) => s.id === part.id);
      if (!source) continue;
      if (!numbers.has(part.id)) numbers.set(part.id, numbers.size + 1);
      const number = numbers.get(part.id);
      const button = el("button", "cite", String(number));
      const where = `${documents.get(source.source)?.title ?? source.source}${source.page ? `, page ${source.page}` : ""}`;
      button.type = "button";
      button.title = where;
      button.setAttribute("aria-label", `Source ${number}: ${where}`);
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => showCitation(button, source, part.claim));
      button.show = () => showCitation(button, source, part.claim, { openOnPhone: false });
      line.append(button);
    }
    if (!bullet) nodes.push(line);
    else {
      if (nodes.at(-1)?.tagName !== "UL") nodes.push(el("ul"));
      nodes.at(-1).append(line);
    }
  }
  container.replaceChildren(...nodes);
}

async function ask(raw) {
  const question = raw.trim();
  if (!question || send.disabled) return;
  const chat = chatId;
  input.value = "";
  resize();
  send.disabled = true;
  $("intro").hidden = true;
  $("new-chat").hidden = false;

  const turn = el("article", "turn");
  const answerBox = el("div", "answer");
  answerBox.append(el("p", "waiting", "Reading the documents…"));
  turn.append(el("h2", "question", question), answerBox);
  thread.append(turn);
  scroll.scrollTop = scroll.scrollHeight;

  if (current) openDocument(current); // clear the old mark and widen the light while it looks

  let answer = "", sources = [];
  try {
    const res = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question, history, documents: chosen ? inChat() : undefined }),
    });
    if (!res.ok) throw new Error((await res.json()).error || res.statusText);

    const stream = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await stream.read();
      if (done) break;
      if (chat !== chatId) { stream.cancel(); return; }
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split("\n\n");
      buffer = events.pop();
      for (const event of events) {
        if (!event.startsWith("data: ")) continue;
        const data = JSON.parse(event.slice(6));
        if (data.type === "error") throw new Error(data.message);
        if (data.type === "sources") sources = data.sources;
        if (data.type === "token") {
          const atBottom = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 80;
          answer += data.text;
          renderAnswer(answerBox, answer, sources, false);
          if (atBottom) scroll.scrollTop = scroll.scrollHeight;
        }
      }
    }
    if (chat !== chatId) return;
    renderAnswer(answerBox, answer, sources, true);
    history.push({ role: "user", content: question }, { role: "assistant", content: answer });
    $("announce").textContent = answer.replace(/\*\*|\[[\d, ]+\]/g, "");
    answerBox.querySelector(".cite")?.show();
  } catch (err) {
    if (chat !== chatId) return;
    const message = err instanceof TypeError ? "Could not reach DocChat. Check your connection and ask again." : err.message;
    answerBox.replaceChildren(el("p", "failed", message));
    $("announce").textContent = message;
    if (!input.value) input.value = question; // so it can be sent again
    resize();
  } finally {
    if (chat === chatId) {
      send.disabled = false;
      if (!matchMedia("(max-width: 860px)").matches) input.focus();
    }
  }
}

function resize() {
  input.style.height = "";
  if (input.scrollHeight > input.clientHeight) input.style.height = `${Math.min(input.scrollHeight + 3, 160)}px`;
}
input.addEventListener("input", resize);
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("form").requestSubmit(); }
});
$("form").addEventListener("submit", (e) => { e.preventDefault(); ask(input.value); });
$("samples").addEventListener("click", (e) => { if (e.target.tagName === "BUTTON") ask(e.target.textContent); });
/** Clears the conversation. With names, the new chat answers only from those documents. */
function startChat(names) {
  chatId++;
  history = [];
  thread.replaceChildren();
  $("intro").hidden = false;
  $("new-chat").hidden = true;
  send.disabled = false;
  if (names) choose(names);
}
$("new-chat").addEventListener("click", () => {
  startChat();
  if (current) openDocument(current);
  input.focus();
});

// ---- start ----

fetch("/api/health").then((r) => r.json()).then((h) => {
  if (h.note) { $("note").textContent = h.note; $("note").hidden = false; }
}).catch(() => {});

loadList().then(() => {
  try { choose(JSON.parse(localStorage.getItem("docchat.documents"))); } catch { choose(null); }
  if (documents.size) openDocument(inChat()[0]);
}).catch(() => desk.replaceChildren(el("div", "sheet", "The documents could not be loaded. Reload the page to try again.")));
