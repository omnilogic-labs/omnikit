// Questionnaire page script. Classic script, no imports: build.mjs inlines it
// after the spec, which sits in <script type="application/json" id="q-spec">.
(function () {
  "use strict";

  var spec = JSON.parse(document.getElementById("q-spec").textContent);
  var questions = spec.questions;
  var STORE_KEY = "questionnaire:" + spec.title + ":" + questions.map((q) => q.id).join(",");

  // answers[id] = { choices: [value, ...], idk: bool, note: string,
  //   ratings: { key: 1..5 }, notes: { key: string } }, where key is
  //   "<subject index>:<candidate label>" in the question's comparison.
  var answers = {};
  function blank() {
    return { choices: [], idk: false, note: "", ratings: {}, notes: {} };
  }
  function cmpKey(s, label) {
    return s + ":" + label;
  }
  function cmpKeys(q) {
    var keys = [];
    q.compare.forEach(function (s, si) {
      s.candidates.forEach(function (c) {
        keys.push(cmpKey(si, c.label));
      });
    });
    return keys;
  }
  questions.forEach(function (q) {
    answers[q.id] = blank();
  });
  try {
    var saved = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    if (saved) {
      questions.forEach(function (q) {
        var s = saved[q.id];
        if (!s) return;
        var known = q.options.map((o) => o.value);
        var a = blank();
        a.choices = (s.choices || []).filter((v) => known.indexOf(v) !== -1);
        a.idk = s.idk === true;
        a.note = typeof s.note === "string" ? s.note : "";
        cmpKeys(q).forEach(function (k) {
          var r = s.ratings && s.ratings[k];
          if (r >= 1 && r <= 5 && Math.round(r) === r) a.ratings[k] = r;
          var n = s.notes && s.notes[k];
          if (typeof n === "string" && n) a.notes[k] = n;
        });
        answers[q.id] = a;
      });
    }
  } catch (e) {
    // storage refused or corrupt: start empty
  }

  function save() {
    try {
      localStorage.setItem(STORE_KEY, JSON.stringify(answers));
    } catch (e) {
      // per-viewer convenience only
    }
  }

  // ---------- text ----------

  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
      .replace(
        /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
        '<a href="$2" target="_blank" rel="noopener">$1</a>'
      );
  }

  // A small, safe markdown subset: paragraphs, - and 1. lists, # headings,
  // `code`, **bold**, *italic*, [links](https://...). Plain text renders as-is.
  function md(src) {
    if (!src) return "";
    return String(src)
      .replace(/\r\n/g, "\n")
      .split(/\n{2,}/)
      .map(function (block) {
        var lines = block.split("\n");
        if (lines.every((l) => /^\s*[-*] /.test(l))) {
          return (
            "<ul>" +
            lines.map((l) => "<li>" + inline(l.replace(/^\s*[-*] /, "")) + "</li>").join("") +
            "</ul>"
          );
        }
        if (lines.every((l) => /^\s*\d+[.)] /.test(l))) {
          return (
            "<ol>" +
            lines.map((l) => "<li>" + inline(l.replace(/^\s*\d+[.)] /, "")) + "</li>").join("") +
            "</ol>"
          );
        }
        var h = /^#{1,6} (.*)$/.exec(block);
        if (h && lines.length === 1) return '<p class="md-h">' + inline(h[1]) + "</p>";
        return "<p>" + lines.map(inline).join("<br>") + "</p>";
      })
      .join("");
  }

  // ---------- answer block ----------

  function oneLine(s) {
    return s.trim().replace(/\s*\n\s*/g, " / ");
  }

  function optionText(q, value) {
    var o = q.options.find((x) => x.value === value);
    if (!o) return value;
    return o.label === o.value ? o.label : o.label + " [" + o.value + "]";
  }

  function answerBlock() {
    var answered = questions.filter((q) => answers[q.id].idk || answers[q.id].choices.length > 0);
    var open = questions.filter((q) => answered.indexOf(q) === -1);
    var out = spec.before ? [spec.before, ""] : [];
    out.push("Answers: " + spec.title);
    out.push(
      "(" +
        answered.length +
        " of " +
        questions.length +
        " answered" +
        (open.length ? "; unanswered: " + open.map((q) => q.id).join(", ") : "") +
        ")"
    );
    questions.forEach(function (q) {
      var a = answers[q.id];
      out.push("");
      out.push(q.id + ". " + q.title + (q.blocking ? " [blocking]" : ""));
      var answer;
      if (a.idk) answer = "I don't know" + (q.idk ? ". Then: " + q.idk : "");
      else if (a.choices.length) answer = a.choices.map((v) => optionText(q, v)).join("; ");
      else answer = "(none)" + (q.no_reply ? ". With no reply: " + q.no_reply : "");
      out.push("  Answer: " + answer);
      if (a.note.trim()) out.push("  Note: " + oneLine(a.note));
      var rated = [];
      q.compare.forEach(function (s, si) {
        s.candidates.forEach(function (c) {
          var k = cmpKey(si, c.label);
          var r = a.ratings[k];
          var n = (a.notes[k] || "").trim();
          if (!r && !n) return;
          rated.push(
            "    " +
              (q.compare.length > 1 ? s.subject + " / " : "") +
              c.label +
              ": " +
              (r ? r + " of 5" : "not rated") +
              (n ? ". Like / don't like: " + oneLine(n) : "")
          );
        });
      });
      if (rated.length) out.push("  Ratings:", ...rated);
    });
    if (spec.after) out.push("", spec.after);
    return out.join("\n");
  }

  // ---------- images ----------

  // groups[n] lists the images shown together (one question's, or one
  // option's); the lightbox steps through a group with the arrow keys.
  var groups = [];

  function figs(images, cls) {
    if (!images || !images.length) return "";
    var g = groups.push(images) - 1;
    var html = '<span class="' + cls + '">';
    images.forEach(function (img, k) {
      html +=
        '<span class="fig"><button type="button" class="zoom" data-group="' +
        g +
        '" data-index="' +
        k +
        '" aria-label="Enlarge' +
        (img.alt ? ": " + esc(img.alt) : " image") +
        '"><img src="' +
        esc(img.path) +
        '" alt="' +
        esc(img.alt || "") +
        '" loading="lazy" decoding="async"></button>' +
        (img.caption ? '<span class="cap">' + inline(img.caption) + "</span>" : "") +
        "</span>";
    });
    return html + "</span>";
  }

  // ---------- cards ----------

  if (spec.intro) document.getElementById("q-intro").innerHTML = md(spec.intro);
  var list = document.getElementById("q-list");
  questions.forEach(function (q, i) {
    var multi = q.multi === true;
    var name = "q-" + i;
    var type = multi ? "checkbox" : "radio";
    var html =
      '<article class="q' + (q.blocking ? " is-blocking" : "") + '" id="q-card-' + i + '">';
    html += '<header class="q-head"><span class="q-id">' + esc(q.id) + "</span>";
    if (q.tag) html += '<span class="chip">' + esc(q.tag) + "</span>";
    if (q.blocking) html += '<span class="chip chip-block">Blocking</span>';
    html += '<span class="q-state" id="q-state-' + i + '"></span></header>';
    html += "<h2>" + esc(q.title) + "</h2>";
    if (q.no_reply)
      html +=
        '<p class="q-noreply"><strong>If you do not answer:</strong> ' +
        inline(q.no_reply) +
        "</p>";
    if (q.background)
      html += '<section class="q-sec"><h3>Background</h3>' + md(q.background) + "</section>";
    if (q.what_happened)
      html += '<section class="q-sec"><h3>What happened</h3>' + md(q.what_happened) + "</section>";
    html += figs(q.images, "figs");
    if (q.compare.length) {
      html +=
        '<section class="cmp" id="q-cmp-' +
        i +
        '" tabindex="-1" aria-label="Comparison"><div class="cmp-bar"><h3>Compare' +
        (q.compare.length > 1 ? " (arrow keys page)" : "") +
        "</h3>" +
        (q.compare.length > 1
          ? '<button type="button" data-cmp-page="-1">&larr; Prev</button><span class="cmp-count"></span>' +
            '<button type="button" data-cmp-page="1">Next &rarr;</button>'
          : "") +
        '<button type="button" data-cmp-full="1">Full window</button></div>' +
        '<div class="cmp-page"></div></section>';
    }
    var visual = q.options.some((o) => o.images.length > 0);
    html +=
      '<fieldset class="opts' +
      (visual ? " opts-visual" : "") +
      '"><legend>' +
      (multi ? "Choose any that apply" : "Choose one") +
      "</legend>";
    q.options.forEach(function (o, j) {
      var id = name + "-opt-" + j;
      html +=
        '<div class="opt"><label class="opt-main" for="' +
        id +
        '"><input type="' +
        type +
        '" id="' +
        id +
        '" name="' +
        name +
        '" value="' +
        esc(o.value) +
        '"><span class="opt-body"><span class="opt-label">' +
        esc(o.label) +
        "</span>" +
        (o.description ? '<span class="opt-desc">' + md(o.description) + "</span>" : "") +
        "</span></label>" +
        figs(o.images, "figs opt-figs") +
        "</div>";
    });
    html +=
      '<div class="opt opt-idk"><label class="opt-main" for="' +
      name +
      '-idk"><input type="' +
      type +
      '" id="' +
      name +
      '-idk" name="' +
      name +
      '" value="__idk__"><span class="opt-body"><span class="opt-label">I don\'t know</span>' +
      (q.idk
        ? '<span class="opt-desc"><p>If you pick this: ' + inline(q.idk) + "</p></span>"
        : "") +
      "</span></label></div>";
    html += "</fieldset>";
    html +=
      '<label class="note-label" for="' +
      name +
      '-note">Note (optional)</label><textarea class="note" id="' +
      name +
      '-note" rows="2" placeholder="Anything we should know about your answer"></textarea>';
    html += "</article>";
    list.insertAdjacentHTML("beforeend", html);
  });

  var output = document.getElementById("q-output");
  var plain = document.getElementById("q-plain");
  var progress = document.getElementById("q-progress");

  function syncInputs() {
    questions.forEach(function (q, i) {
      var a = answers[q.id];
      document.querySelectorAll('input[name="q-' + i + '"]').forEach(function (el) {
        el.checked = el.value === "__idk__" ? a.idk : !a.idk && a.choices.indexOf(el.value) !== -1;
      });
      document.getElementById("q-" + i + "-note").value = a.note;
    });
  }

  function refresh() {
    var text = answerBlock();
    output.value = text;
    plain.textContent = text;
    var done = 0;
    questions.forEach(function (q, i) {
      var a = answers[q.id];
      var ok = a.idk || a.choices.length > 0;
      if (ok) done++;
      var state = document.getElementById("q-state-" + i);
      state.textContent = ok ? "Answered" : "Open";
      state.className = "q-state " + (ok ? "is-done" : "is-open");
    });
    progress.textContent = done + " of " + questions.length + " answered";
    save();
  }

  list.addEventListener("change", function (e) {
    var m = /^q-(\d+)-(opt-\d+|idk)$/.exec(e.target.id || "");
    if (!m) return;
    var q = questions[Number(m[1])];
    var a = answers[q.id];
    var el = e.target;
    if (el.value === "__idk__") {
      a.idk = el.checked;
      if (el.checked) a.choices = [];
    } else if (q.multi === true) {
      a.idk = false;
      a.choices = a.choices.filter((v) => v !== el.value);
      if (el.checked) a.choices.push(el.value);
      // keep the spec's option order
      a.choices = q.options.map((o) => o.value).filter((v) => a.choices.indexOf(v) !== -1);
    } else if (el.checked) {
      a.idk = false;
      a.choices = [el.value];
    }
    syncInputs();
    refresh();
  });

  list.addEventListener("input", function (e) {
    var m = /^q-(\d+)-note$/.exec(e.target.id || "");
    if (!m) return;
    answers[questions[Number(m[1])].id].note = e.target.value;
    refresh();
  });

  // ---------- copy ----------

  var status = document.getElementById("q-status");

  function selectOutput() {
    output.hidden = false;
    output.focus();
    output.select();
    output.setSelectionRange(0, output.value.length);
  }

  function copied(ok) {
    status.textContent = ok
      ? "Copied. Paste it into the chat."
      : "Copying was blocked here. The text is selected: press Ctrl+C (Cmd+C on a Mac), or long-press it and choose Copy.";
    status.className = "status " + (ok ? "is-ok" : "is-warn");
  }

  function legacyCopy() {
    selectOutput();
    var ok = false;
    try {
      ok = document.execCommand("copy");
    } catch (e) {
      ok = false;
    }
    copied(ok);
  }

  document.getElementById("q-copy").addEventListener("click", function () {
    var text = answerBlock();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        selectOutput();
        copied(true);
      }, legacyCopy);
    } else {
      legacyCopy();
    }
  });

  document.getElementById("q-select").addEventListener("click", function () {
    selectOutput();
    status.textContent = "Selected. Copy it with Ctrl+C (Cmd+C), or long-press and choose Copy.";
    status.className = "status";
  });

  var plainToggle = document.getElementById("q-plain-toggle");
  plainToggle.addEventListener("click", function () {
    var show = plain.hidden;
    plain.hidden = !show;
    output.hidden = show;
    plainToggle.textContent = show ? "Show the text box" : "Show as plain text";
  });

  document.getElementById("q-reset").addEventListener("click", function () {
    var btn = this;
    if (btn.dataset.armed !== "1") {
      btn.dataset.armed = "1";
      btn.textContent = "Click again to clear every answer";
      return;
    }
    btn.dataset.armed = "";
    btn.textContent = "Clear answers";
    questions.forEach(function (q, i) {
      answers[q.id] = blank();
      if (q.compare.length) drawCmp(i);
    });
    syncInputs();
    refresh();
  });

  // ---------- lightbox ----------

  var box = document.getElementById("q-box");
  var boxImg = document.getElementById("q-box-img");
  var boxCap = document.getElementById("q-box-cap");
  var boxCount = document.getElementById("q-box-count");
  var boxStage = document.getElementById("q-box-stage");
  var current = { group: 0, index: 0 };

  function show(group, index) {
    var list = groups[group];
    index = (index + list.length) % list.length;
    current = { group: group, index: index };
    var img = list[index];
    boxImg.src = img.path;
    boxImg.alt = img.alt || "";
    boxCap.innerHTML = img.caption ? inline(img.caption) : "";
    boxCount.textContent = list.length > 1 ? index + 1 + " of " + list.length : "";
    box.classList.toggle("is-single", list.length < 2);
    setActual(box, false);
    boxStage.scrollTop = 0;
    boxStage.scrollLeft = 0;
  }

  function openBox(group, index) {
    show(group, index);
    if (typeof box.showModal === "function") {
      if (!box.open) box.showModal();
    } else {
      box.setAttribute("open", "");
    }
  }

  function closeBox() {
    if (typeof box.close === "function") box.close();
    else box.removeAttribute("open");
  }

  // Option images sit beside the option's label, not in it, so enlarging one
  // never picks the option.
  list.addEventListener("click", function (e) {
    var btn = e.target.closest && e.target.closest(".zoom");
    if (!btn || btn.hasAttribute("data-cmp-q")) return;
    e.preventDefault();
    e.stopPropagation();
    openBox(Number(btn.dataset.group), Number(btn.dataset.index));
  });

  document.getElementById("q-box-close").addEventListener("click", closeBox);
  document.getElementById("q-box-prev").addEventListener("click", function () {
    show(current.group, current.index - 1);
  });
  document.getElementById("q-box-next").addEventListener("click", function () {
    show(current.group, current.index + 1);
  });
  // Fit to the screen, or actual size (scroll to pan). Clicking the picture toggles.
  function setActual(dialog, on) {
    dialog.classList.toggle("is-actual", on);
    dialog.querySelectorAll("[data-fit]").forEach(function (b) {
      b.setAttribute("aria-pressed", String((b.dataset.fit === "actual") === on));
    });
  }
  document.getElementById("q-box-fit").dataset.fit = "fit";
  document.getElementById("q-box-actual").dataset.fit = "actual";
  document.getElementById("q-box-fit").addEventListener("click", function () {
    setActual(box, false);
  });
  document.getElementById("q-box-actual").addEventListener("click", function () {
    setActual(box, true);
  });
  boxImg.addEventListener("click", function () {
    setActual(box, !box.classList.contains("is-actual"));
  });
  // A click on the dark backdrop, outside the picture, closes it.
  boxStage.addEventListener("click", function (e) {
    if (e.target === boxStage) closeBox();
  });
  document.addEventListener("keydown", function (e) {
    if (!box.open) return;
    if (e.key === "ArrowLeft") show(current.group, current.index - 1);
    else if (e.key === "ArrowRight") show(current.group, current.index + 1);
    else if (e.key === "Escape" && typeof box.showModal !== "function") closeBox();
    else return;
    e.preventDefault();
  });

  // ---------- comparison ----------

  // A question's comparison shows one subject at a time: its candidates in a
  // grid sized so every picture is as large as the space allows, each with a
  // 1 to 5 rating and a like / don't like note. "Full window" opens the same
  // subject in a viewer with a grid view and a one-at-a-time view.
  var page = questions.map(() => 0); // the subject each question shows
  var aspects = {}; // image path -> width / height, once loaded
  var cmpBox = document.getElementById("q-cmp-box");
  var cmpStage = document.getElementById("q-cmp-stage");
  var cmpHint = document.getElementById("q-cmp-hint");
  var view = { q: 0, single: false, cand: 0 };

  function aspectOf(subject) {
    var known = subject.candidates.map((c) => aspects[c.path]).filter(Boolean);
    if (!known.length) return 16 / 9;
    return known.reduce((x, y) => x + y, 0) / known.length;
  }

  function learnAspects(subject, then) {
    subject.candidates.forEach(function (c) {
      if (aspects[c.path]) return;
      var im = new Image();
      im.onload = function () {
        if (!im.naturalWidth || !im.naturalHeight) return;
        aspects[c.path] = im.naturalWidth / im.naturalHeight;
        then();
      };
      im.src = c.path;
    });
  }

  // The column count that makes n pictures of one aspect largest inside
  // W x H, leaving `below` pixels under each for its label and rating.
  function bestGrid(n, W, H, aspect, below, gap) {
    var best = null;
    for (var cols = 1; cols <= n; cols++) {
      var rows = Math.ceil(n / cols);
      var cw = (W - gap * (cols - 1)) / cols;
      var ch = (H - gap * (rows - 1)) / rows - below;
      if (cw <= 0 || ch <= 0) continue;
      var w = Math.min(cw, ch * aspect);
      if (!best || w > best.w + 0.5) best = { cols: cols, rows: rows, w: w, h: w / aspect };
    }
    if (best) return best;
    var c = Math.ceil(Math.sqrt(n));
    return { cols: c, rows: Math.ceil(n / c), w: 0, h: 0 };
  }

  function applyGrid(grid, g) {
    grid.style.setProperty("--cols", String(g.cols));
    if (g.w > 0) {
      grid.style.setProperty("--cell", Math.floor(g.w) + "px");
      grid.style.setProperty("--img-h", Math.floor(g.h) + "px");
    }
  }

  function rateHtml(i, key, label) {
    var r = answers[questions[i].id].ratings[key] || 0;
    var h =
      '<span class="rate" role="group" aria-label="Rate ' +
      esc(label) +
      ', 1 (poor) to 5 (great)">';
    for (var n = 1; n <= 5; n++) {
      h +=
        '<button type="button" data-rate="' +
        n +
        '" data-q="' +
        i +
        '" data-key="' +
        esc(key) +
        '" aria-pressed="' +
        (r === n) +
        '">' +
        n +
        "</button>";
    }
    return h + "</span>";
  }

  function noteHtml(i, key, label) {
    return (
      '<textarea class="cnote" rows="2" data-q="' +
      i +
      '" data-key="' +
      esc(key) +
      '" aria-label="What you like and do not like about ' +
      esc(label) +
      '" placeholder="Like / don\'t like">' +
      esc(answers[questions[i].id].notes[key] || "") +
      "</textarea>"
    );
  }

  function cellsHtml(i, si, withNotes) {
    return questions[i].compare[si].candidates
      .map(function (c, ci) {
        var key = cmpKey(si, c.label);
        return (
          '<figure class="cell"><button type="button" class="zoom" data-cmp-q="' +
          i +
          '" data-cmp-c="' +
          ci +
          '" aria-label="View ' +
          esc(c.label) +
          ' on its own"><img src="' +
          esc(c.path) +
          '" alt="' +
          esc(c.alt || c.label) +
          '" decoding="async"></button><figcaption class="cell-head"><span class="cell-label">' +
          esc(c.label) +
          "</span>" +
          (c.caption ? '<span class="cap">' + inline(c.caption) + "</span>" : "") +
          '</figcaption><div class="cell-head"><span class="rate-name">Rating</span>' +
          rateHtml(i, key, c.label) +
          "</div>" +
          (withNotes ? noteHtml(i, key, c.label) : "") +
          "</figure>"
        );
      })
      .join("");
  }

  function sizeInline(i) {
    var grid = document.querySelector("#q-cmp-" + i + " .cmp-grid");
    if (!grid) return;
    var s = questions[i].compare[page[i]];
    var g = bestGrid(
      s.candidates.length,
      grid.clientWidth,
      window.innerHeight * 0.85,
      aspectOf(s),
      150,
      12
    );
    applyGrid(grid, g);
  }

  function drawCmp(i) {
    var q = questions[i];
    var si = page[i];
    var s = q.compare[si];
    var sec = document.getElementById("q-cmp-" + i);
    var count = sec.querySelector(".cmp-count");
    if (count) count.textContent = "Subject " + (si + 1) + " of " + q.compare.length;
    sec.querySelector(".cmp-page").innerHTML =
      '<p class="cmp-subject">' +
      esc(s.subject) +
      "</p>" +
      (s.caption ? '<div class="cmp-cap">' + md(s.caption) + "</div>" : "") +
      '<div class="cmp-grid">' +
      cellsHtml(i, si, true) +
      "</div>";
    sizeInline(i);
    learnAspects(s, function () {
      sizeInline(i);
      if (cmpBox.open && view.q === i) sizeBox();
    });
  }

  function turn(i, d) {
    var n = questions[i].compare.length;
    page[i] = (page[i] + d + n) % n;
    view.cand = 0;
    drawCmp(i);
  }

  function drawBox() {
    var i = view.q;
    var q = questions[i];
    var si = page[i];
    var s = q.compare[si];
    var n = s.candidates.length;
    view.cand = (view.cand + n) % n;
    cmpBox.classList.toggle("is-single", view.single);
    setActual(cmpBox, false);
    document.getElementById("q-cmp-grid").setAttribute("aria-pressed", String(!view.single));
    document.getElementById("q-cmp-one").setAttribute("aria-pressed", String(view.single));
    var few = !view.single && q.compare.length < 2;
    document.getElementById("q-cmp-prev").hidden = few;
    document.getElementById("q-cmp-next").hidden = few;
    var title = q.id + ": " + s.subject;
    var count = q.compare.length > 1 ? "Subject " + (si + 1) + " of " + q.compare.length : "";
    if (view.single) {
      var c = s.candidates[view.cand];
      var key = cmpKey(si, c.label);
      title += " / " + c.label;
      count = (count ? count + ", " : "") + "candidate " + (view.cand + 1) + " of " + n;
      cmpStage.innerHTML =
        '<div class="single"><div class="single-stage"><img id="q-cmp-img" src="' +
        esc(c.path) +
        '" alt="' +
        esc(c.alt || c.label) +
        '"></div><div class="single-foot"><div class="cell-head"><span class="cell-label">' +
        esc(c.label) +
        "</span>" +
        (c.caption ? '<span class="cap">' + inline(c.caption) + "</span>" : "") +
        '</div><div class="cell-head"><span class="rate-name">Rating</span>' +
        rateHtml(i, key, c.label) +
        "</div>" +
        noteHtml(i, key, c.label) +
        "</div></div>";
      cmpHint.textContent =
        "Left and right arrows step through the candidates" +
        (q.compare.length > 1 ? ", Page Up and Page Down change the subject" : "") +
        ", 1 to 5 rates, Escape closes.";
    } else {
      cmpStage.innerHTML = '<div class="cmp-grid">' + cellsHtml(i, si, false) + "</div>";
      cmpHint.textContent =
        (q.compare.length > 1 ? "Left and right arrows change the subject. " : "") +
        "Click a picture to see it on its own. Escape closes.";
    }
    document.getElementById("q-cmp-title").textContent = title;
    document.getElementById("q-cmp-count").textContent = count;
  }

  function sizeBox() {
    if (view.single) return;
    var grid = cmpStage.querySelector(".cmp-grid");
    if (!grid) return;
    var s = questions[view.q].compare[page[view.q]];
    var g = bestGrid(
      s.candidates.length,
      cmpStage.clientWidth - 32,
      cmpStage.clientHeight - 8,
      aspectOf(s),
      80,
      12
    );
    applyGrid(grid, g);
  }

  // Open question i's comparison full window: the grid, or candidate ci alone.
  function openCmp(i, ci) {
    view = { q: i, single: ci !== undefined, cand: ci || 0 };
    drawBox();
    if (typeof cmpBox.showModal === "function") {
      if (!cmpBox.open) cmpBox.showModal();
    } else {
      cmpBox.setAttribute("open", "");
    }
    sizeBox();
  }

  function closeCmp() {
    if (typeof cmpBox.close === "function") cmpBox.close();
    else cmpBox.removeAttribute("open");
  }

  function stepBox(d) {
    if (view.single) view.cand += d;
    else turn(view.q, d);
    drawBox();
    sizeBox();
  }

  function rate(i, key, n) {
    var a = answers[questions[i].id];
    if (a.ratings[key] === n) delete a.ratings[key];
    else a.ratings[key] = n;
    document.querySelectorAll('.rate button[data-q="' + i + '"]').forEach(function (b) {
      if (b.dataset.key !== key) return;
      b.setAttribute("aria-pressed", String(a.ratings[key] === Number(b.dataset.rate)));
    });
    refresh();
  }

  document.addEventListener("click", function (e) {
    var t = e.target;
    if (!t.closest) return;
    var b = t.closest("[data-rate]");
    if (b) return rate(Number(b.dataset.q), b.dataset.key, Number(b.dataset.rate));
    var pg = t.closest("[data-cmp-page]");
    if (pg) return turn(Number(pg.closest(".cmp").id.slice(6)), Number(pg.dataset.cmpPage));
    var full = t.closest("[data-cmp-full]");
    if (full) return openCmp(Number(full.closest(".cmp").id.slice(6)));
    var z = t.closest("[data-cmp-c]");
    if (z) {
      e.preventDefault();
      openCmp(Number(z.dataset.cmpQ), Number(z.dataset.cmpC));
    }
  });

  document.addEventListener("input", function (e) {
    var t = e.target;
    if (!t.classList || !t.classList.contains("cnote")) return;
    var i = Number(t.dataset.q);
    var a = answers[questions[i].id];
    if (t.value.trim()) a.notes[t.dataset.key] = t.value;
    else delete a.notes[t.dataset.key];
    document.querySelectorAll('.cnote[data-q="' + i + '"]').forEach(function (o) {
      if (o !== t && o.dataset.key === t.dataset.key) o.value = t.value;
    });
    refresh();
  });

  // Arrow keys page the subjects of the comparison that has focus.
  list.addEventListener("keydown", function (e) {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    if (/^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return;
    var sec = e.target.closest && e.target.closest(".cmp");
    if (!sec) return;
    var i = Number(sec.id.slice(6));
    if (questions[i].compare.length < 2) return;
    e.preventDefault();
    turn(i, e.key === "ArrowLeft" ? -1 : 1);
    sec.focus();
  });

  document.getElementById("q-cmp-prev").addEventListener("click", function () {
    stepBox(-1);
  });
  document.getElementById("q-cmp-next").addEventListener("click", function () {
    stepBox(1);
  });
  document.getElementById("q-cmp-grid").addEventListener("click", function () {
    view.single = false;
    drawBox();
    sizeBox();
  });
  document.getElementById("q-cmp-one").addEventListener("click", function () {
    view.single = true;
    drawBox();
  });
  document.getElementById("q-cmp-fit").dataset.fit = "fit";
  document.getElementById("q-cmp-actual").dataset.fit = "actual";
  document.getElementById("q-cmp-fit").addEventListener("click", function () {
    setActual(cmpBox, false);
  });
  document.getElementById("q-cmp-actual").addEventListener("click", function () {
    setActual(cmpBox, true);
  });
  document.getElementById("q-cmp-close").addEventListener("click", closeCmp);
  cmpStage.addEventListener("click", function (e) {
    if (e.target.id === "q-cmp-img") setActual(cmpBox, !cmpBox.classList.contains("is-actual"));
    else if (e.target === cmpStage) closeCmp();
  });
  // On the document, not the dialog: redrawing the stage can drop focus to the body.
  document.addEventListener("keydown", function (e) {
    if (!cmpBox.open || /^(TEXTAREA|INPUT)$/.test(e.target.tagName)) return;
    var q = questions[view.q];
    if (e.key === "ArrowLeft") stepBox(-1);
    else if (e.key === "ArrowRight") stepBox(1);
    else if (view.single && (e.key === "PageUp" || e.key === "PageDown")) {
      turn(view.q, e.key === "PageUp" ? -1 : 1);
      drawBox();
    } else if (view.single && /^[1-5]$/.test(e.key)) {
      var c = q.compare[page[view.q]].candidates[view.cand];
      rate(view.q, cmpKey(page[view.q], c.label), Number(e.key));
    } else if (e.key === "Escape" && typeof cmpBox.showModal !== "function") closeCmp();
    else return;
    e.preventDefault();
  });

  window.addEventListener("resize", function () {
    questions.forEach(function (q, i) {
      if (q.compare.length) sizeInline(i);
    });
    if (cmpBox.open) sizeBox();
  });

  questions.forEach(function (q, i) {
    if (q.compare.length) drawCmp(i);
  });

  if (groups.length || questions.some((q) => q.compare.length))
    document.body.classList.add("has-images");

  syncInputs();
  refresh();
  window.questionnaire = {
    answerBlock: answerBlock,
    answers: answers,
    openImage: openBox,
    openCompare: openCmp,
    bestGrid: bestGrid,
  };
})();
