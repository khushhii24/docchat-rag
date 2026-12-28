import { closestSentence, dropOpener, paragraphStarts, parseAnswer, splitSentences } from "./text.js";

const $ = (id) => document.getElementById(id);
const thread = $("thread"), scroll = $("scroll"), input = $("input"), send = $("send");
const reader = $("reader"), desk = $("desk"), stack = $("stack");
const documents = new Map(); // file name -> { title, pages }
let history = [];
let chosen = null; // names of the documents this chat answers from, null = all of them
let picking = null; // while a new chat is being set up: { names, back }
let session = 0; // which chat an upload belongs to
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
  if (picking) return [...picking.names];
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
  if (picking) send.disabled = !names.length;
  input.placeholder = !names.length ? "Choose a document first" : names.length > 1 ? `Ask about ${names.length} documents`
    : matchMedia("(max-width: 860px)").matches ? "Ask this document" : `Ask about ${documents.get(names[0]).title}`;
  // the sample questions only make sense for the documents that come with the project
  $("samples").hidden = !["employee-handbook.md", "product-faq.md"].every((name) => names.includes(name));
  renderStack();
}

/** The chat's other documents, as sheets lying behind the open one. A long list becomes a menu. */
function renderStack() {
  if (picking) { stack.replaceChildren(); return; }
  const inside = inChat();
  const outside = [...documents.keys()].filter((name) => !inside.includes(name));
  const sheets = [];
  const layer = (text, title, onClick) => {
    const button = el("button", "", text);
    button.type = "button";
    button.title = title;
    button.addEventListener("click", onClick);
    sheets.push(button);
    return button;
  };
  if (canAdd) layer("Add documents", "Add documents to this chat", pickFiles).className = "blank";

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
    sheets.push(menu);
  } else {
    for (const name of inside) {
      if (name === current) continue;
      layer(documents.get(name).title, "Open this document", () => { openDocument(name); desk.focus({ preventScroll: true }); });
    }
  }
  const depthOfLast = sheets.at(-1)?.tagName === "SELECT" ? 0 : 1;
  sheets.forEach((sheet, i) => sheet.style.setProperty("--depth", sheets.length - 1 - i + depthOfLast));
  stack.replaceChildren(...sheets);
}

// ---- starting a new chat ----

/** Turns the paper into a page for choosing documents. The old chat is kept until the first question. */
function startPicking() {
  if (picking) return;
  const turns = [...thread.children].filter((node) => !node.classList.contains("pending"));
  picking = { names: new Set(), back: { turns, history, session, names: inChat() } };
  session = ++chatId;
  history = [];
  thread.replaceChildren();
  $("intro").hidden = false;
  $("back").textContent = "Done";
  reader.classList.add("open");
  showPicker();
}

function stopPicking() {
  picking = null;
  $("back").textContent = "Back to chat";
  send.disabled = false;
}

function showPicker() {
  readerRequest++; // a document that is still loading shouldn't cover this page
  const sheet = el("article", "sheet picker");
  sheet.append(el("h2", "", "What should this chat read?"));

  if (canAdd) {
    const add = el("div", "picker-add");
    const button = el("button", "", "Add documents");
    button.type = "button";
    button.addEventListener("click", pickFiles);
    add.append(button, el("span", "", "or drop them anywhere on the page. PDF, .md or .txt."));
    sheet.append(add);
  }

  const boxes = el("div", "picker-list");
  for (const [name, { title }] of documents) {
    const row = el("label");
    const box = el("input");
    box.type = "checkbox";
    box.checked = picking.names.has(name);
    box.addEventListener("change", () => {
      if (box.checked) picking.names.add(name);
      else picking.names.delete(name);
      showChoice();
    });
    row.append(box, el("span", "", title));
    boxes.append(row);
  }
  sheet.append(boxes);

  if (picking.back.turns.length) {
    const back = el("button", "picker-back", "Go back to your last chat");
    back.type = "button";
    back.addEventListener("click", () => {
      const { turns, history: old, session: oldSession, names } = picking.back;
      stopPicking();
      session = oldSession;
      history = old;
      thread.replaceChildren(...turns);
      $("intro").hidden = true;
      closeReader();
      choose(names); // files added for the new chat stay out of this one
      openDocument(inChat().includes(current) ? current : inChat()[0]);
    });
    sheet.append(back);
  }
  desk.replaceChildren(sheet);
  desk.scrollTop = 0;
  void desk.offsetHeight;
  light(false);
  showChoice();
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

function addFiles(files) {
  const jobs = [...files].map((file) => {
    const row = el("div", "upload");
    const status = el("span", "", "Waiting");
    row.append(el("b", "", file.name), status);
    $("uploads").append(row);
    return { file, row, status };
  });
  if (!jobs.length) return;
  $("uploads").hidden = false;
  const target = session;
  adding = adding.then(() => sendAll(jobs, target));
}

async function sendAll(jobs, target) {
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
      // if another chat was started meanwhile, the file only goes to the library
      if (target === session && picking) picking.names.add(file.name);
      else if (target === session && chosen) choose([...inChat(), file.name]);
      if (picking) showPicker();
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
  if (!done.length || picking || target !== session) return;
  if (thread.children.length) {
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

function pickFiles() { $("files").click(); }
$("add").addEventListener("click", pickFiles);
$("files").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });

const carriesFiles = (e) => canAdd && e.dataTransfer?.types.includes("Files");
addEventListener("dragover", (e) => {
  if (!carriesFiles(e)) return;
  e.preventDefault();
  $("drop").hidden = false;
});
addEventListener("dragleave", (e) => { if (!e.relatedTarget) $("drop").hidden = true; });
addEventListener("drop", (e) => {
  $("drop").hidden = true;
  if (carriesFiles(e)) { e.preventDefault(); addFiles(e.dataTransfer.files); }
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
      // keep the number on the same line as the word before it
      let group = line.lastChild;
      if (!group?.classList?.contains("together")) {
        const before = group;
        group = el("span", "together");
        if (before?.nodeType === Node.TEXT_NODE) {
          const cut = before.data.trimEnd().lastIndexOf(" ") + 1;
          group.append(before.data.slice(cut));
          before.data = before.data.slice(0, cut);
        }
        line.append(group);
      }
      group.append(button);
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
  if (picking) { // the first question settles which documents this chat has
    const names = inChat();
    stopPicking();
    choose(names);
    current = names[0];
    reader.classList.remove("open");
  }
  const chat = chatId;
  input.value = "";
  resize();
  send.disabled = true;
  $("intro").hidden = true;

  const turn = el("article", "turn pending");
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
      turn.classList.remove("pending");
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
$("new-chat").addEventListener("click", startPicking);

// ---- start ----

fetch("/api/health").then((r) => r.json()).then((h) => {
  if (h.note) { $("note").textContent = h.note; $("note").hidden = false; }
}).catch(() => {});

loadList().then(() => {
  try { choose(JSON.parse(localStorage.getItem("docchat.documents"))); } catch { choose(null); }
  if (documents.size) openDocument(inChat()[0]);
}).catch(() => desk.replaceChildren(el("div", "sheet", "The documents could not be loaded. Reload the page to try again.")));
