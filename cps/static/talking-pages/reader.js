/* Talking Pages: a book's text with its narration. Each word lights up as it's read;
   tapping a word plays it and shows what it means.

   The book is an EPUB 3 with Media Overlays (epub.js reads it). Which book: the package's
   config.book (a folder in the zip), or ?book=<folder> on the page's address (Calibre-Web).

   Plain ES5-style JavaScript (no arrow functions, no ?.) so it runs on old phones.

   What it saves (EduGame.save, small enough for SCORM):
     { b: "http://www.gutenberg.org/66923", c: "OEBPS/tales.xhtml#ch1", t: 83.2, r: 1.1, w: ["conceited"] }
     b  the book's identifier, c  the chapter, t  the position in the chapter in seconds,
     r  the speed, w  the learner's saved words */
(function () {
  "use strict";
  var SKIP = 15;                       // seconds, like most audiobook players
  var SPEED_MIN = 0.5, SPEED_MAX = 2.0, SPEED_STEP = 0.1;
  var MAX_WORDS = 200;                 // saved words kept (the save must stay under 3,900 characters)
  var BLOCKS = /^(p|h[1-6]|li|dd|dt|div|blockquote|figcaption|caption|td|th|section|article|aside|header|footer|pre|tr|table|figure|body)$/;
  var t = EduGame.t;
  var $ = function (id) { return document.getElementById(id); };
  var audio = $("audio"), textEl = $("text");

  var book = null, chapters = [], chIndex = 0, ready = false;
  var W = [], segs = [], seg = -1, sentFirst = [], sentLast = [];
  var cur = -1, sel = -1, stopAt = null, rate = 1, saved = [], firstSave = {};
  var userScrolledAt = 0, lastSaveAt = 0, finished = false, loadToken = 0, blobs = {};

  function fmt(s) {
    s = Math.max(0, Math.floor(s));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h ? h + ":" + (m < 10 ? "0" : "") : "") + m + ":" + (sec < 10 ? "0" : "") + sec;
  }
  function norm(word) { return String(word).toLowerCase().replace(/[’‘]/g, "'").replace(/'s$/, "").replace(/^'+|'+$/g, ""); }
  function clamp(x, a, b) { return Math.min(b, Math.max(a, x)); }
  function toast(word) {
    var el = $("toast");
    el.textContent = t(word);
    el.hidden = false;
    EduGame.say(t(word));
    clearTimeout(toast.timer);
    toast.timer = setTimeout(function () { el.hidden = true; }, 2500);
  }
  function fail(word) {
    $("chapterTitle").textContent = t(word);
    $("play").disabled = true;
  }

  // ---------------------------------------------------------------- options and keys
  EduGame.addOption({ key: "size", label: "option.text_size", "default": "m",
    choices: [{ value: "s", label: "size.s" }, { value: "m", label: "size.m" }, { value: "l", label: "size.l" }, { value: "xl", label: "size.xl" }] });
  EduGame.addOption({ key: "highlight", label: "option.highlight", "default": "both",
    choices: [{ value: "both", label: "highlight.both" }, { value: "word", label: "highlight.word" }] });
  EduGame.addOption({ key: "follow", label: "option.follow", "default": "on",
    choices: [{ value: "on", label: "follow.on" }, { value: "off", label: "follow.off" }] });
  var SIZES = { s: 0.85, m: 1, l: 1.2, xl: 1.45 };
  function applyOptions() {
    document.documentElement.style.setProperty("--zoom", SIZES[EduGame.option("size")] || 1);
    textEl.classList.toggle("hl-word", EduGame.option("highlight") === "word");
  }
  EduGame.on("optionchange", applyOptions);

  EduGame.addKeys({ id: "reader", title: "keys.title", hint: "keys.hint", keys: [
    { keys: [" "], label: "keys.k_space", does: "keys.t_space", run: function () { togglePlay(); } },
    { keys: ["ArrowLeft", "ArrowRight"], label: "keys.k_arrows", does: "keys.t_arrows",
      run: function (e) { skip(e.key === "ArrowLeft" ? -SKIP : SKIP); } },
    { keys: ["r"], label: "keys.k_r", does: "keys.t_r", run: function () { repeatSentence(); } },
    { keys: ["-", "+", "="], label: "keys.k_speed", does: "keys.t_speed",
      run: function (e) { setRate(rate + (e.key === "-" ? -SPEED_STEP : SPEED_STEP), true); } },
    { keys: ["p", "n"], label: "keys.k_chapter", does: "keys.t_chapter",
      run: function (e) { if (e.key.toLowerCase() === "p") prevChapter(); else nextChapter(); } },
    { help: true }
  ] });

  // ---------------------------------------------------------------- saving
  function saveNow() {
    if (!book) return Promise.resolve();
    lastSaveAt = Date.now();
    var pos = ready ? Math.round(now() * 10) / 10 : (typeof firstSave.t === "number" ? firstSave.t : 0);
    return EduGame.save({ b: book.id, c: chapters[chIndex] && chapters[chIndex].id, t: pos, r: Math.round(rate * 10) / 10, w: saved });
  }
  EduGame.on("leave", saveNow);
  document.addEventListener("visibilitychange", function () { if (document.hidden) saveNow(); });

  // ---------------------------------------------------------------- which book
  // A folder in this game (the package's config), or one the page's address names. Only
  // folders on this server: never another site's.
  function bookFolder() {
    var m = /[?&]book=([^&#]*)/.exec(location.search), asked = null;
    if (m) { try { asked = decodeURIComponent(m[1].replace(/\+/g, " ")); } catch (e) { asked = null; } }
    if (asked && !/^[a-z][a-z0-9+.\-]*:|^\/\/|\\/i.test(asked)) return asked;
    var pkg = (EduGame.config.package && EduGame.config.package.config) || {};
    return pkg.book || null;
  }

  function start(info) {
    var s = info.save || {};
    if (s.w && s.w.length) saved = s.w.slice(0, MAX_WORDS);
    if (typeof s.r === "number") rate = clamp(s.r, SPEED_MIN, SPEED_MAX);
    showRate();
    applyOptions();
    var folder = bookFolder();
    if (!folder) { fail("no_book"); return; }
    TalkingPages.openBook(folder).then(function (b) {
      book = b;
      chapters = b.chapters;
      if (!chapters.length) { fail("no_narration"); return; }
      if (s.b === b.id) firstSave = s;
      $("bookTitle").textContent = b.title;
      if (b.language) $("text").setAttribute("lang", b.language);
      $("contentsBtn").hidden = chapters.length < 2;
      var credits = [];
      if (b.by.length) credits.push(t("credit_by", { who: b.by.join(", ") }));
      if (b.narrator) credits.push(t("credit_read", { who: b.narrator }));
      if (b.rights) credits.push(b.rights);
      $("credits").textContent = credits.join(" ");
      var at = 0;
      chapters.forEach(function (c, i) { if (c.id === firstSave.c) at = i; });
      openChapter(at, chapters[at].id === firstSave.c && typeof firstSave.t === "number" ? firstSave.t : null);
      if (b.glossary.has) b.glossary.ready();
    })["catch"](function () {
      fail(location.protocol === "file:" ? "load_failed_file" : "load_failed");
    });
  }

  // ---------------------------------------------------------------- a chapter
  // Its words (the overlay's pars) on one timeline: T is seconds from the chapter's first word,
  // across however many audio files it uses ("segs", each a run of pars with the same file).
  function openChapter(i, resumeAt, autoplay) {
    var token = ++loadToken, c = chapters[i];
    pause();
    chIndex = i;
    finished = false;
    ready = false;
    $("chapterTitle").textContent = t("loading");
    $("play").disabled = true;
    $("pop").hidden = true;
    textEl.textContent = "";
    TalkingPages.chapterContent(book, c).then(function (content) {
      if (token !== loadToken) return null;
      render(c, content);
      $("chapterTitle").textContent = c.title;
      $("chapterTitle").title = chapters.length > 1 ? t("chapter_of", { n: i + 1, total: chapters.length }) : "";
      updateChapterButtons();
      var time = resumeAt !== null && resumeAt !== undefined ? clamp(resumeAt, 0, total()) : 0;
      return useSeg(segAt(time), token).then(function () {
        if (token !== loadToken) return;
        seekTo(time);
        ready = true;
        audio.playbackRate = rate;
        $("play").disabled = false;
        setCur(wordAt(time));
        draw();
        if (autoplay) togglePlay();
      });
    })["catch"](function () {
      if (token === loadToken) fail("load_failed");
    });
  }

  function render(c, content) {
    textEl.appendChild(content);
    W = []; segs = []; seg = -1; cur = -1;
    var T = 0;
    c.pars.forEach(function (p) {
      var el = document.getElementById("b-" + p.id);
      if (!el) return;
      var last = segs[segs.length - 1];
      if (!last || last.src !== p.src || p.b < last.b) {
        if (last) T += last.b - last.a;
        last = { src: p.src, a: p.b, b: p.e, t0: T };
        segs.push(last);
      }
      last.b = Math.max(last.b, p.e);
      var n = W.length;
      el.classList.add("w");
      el.setAttribute("data-i", n);
      W.push({ el: el, text: el.textContent, seg: segs.length - 1, b: last.t0 + p.b - last.a, e: last.t0 + p.e - last.a });
    });
    sentences();
    markSaved();
  }
  function total() { var s = segs[segs.length - 1]; return s ? s.t0 + s.b - s.a : 0; }
  function segAt(T) { var k = 0; for (var i = 0; i < segs.length; i++) if (segs[i].t0 <= T) k = i; return k; }
  function now() { var s = segs[seg]; return s ? s.t0 + audio.currentTime - s.a : 0; }
  function seekTo(T) { var s = segs[seg]; if (s) audio.currentTime = Math.max(0, s.a + T - s.t0); }

  // Sentences, for the sentence highlight and "Repeat sentence": a word ends one when the text
  // after it has . ! or ?, or the next word is in another paragraph or heading.
  function blockOf(el) {
    while (el && el !== textEl && !BLOCKS.test((el.localName || "").toLowerCase())) el = el.parentNode;
    return el;
  }
  function sentences() {
    sentFirst = []; sentLast = [];
    var s = 0, range = document.createRange();
    W.forEach(function (w, i) {
      w.sent = s;
      if (sentFirst[s] === undefined) sentFirst[s] = i;
      sentLast[s] = i;
      var next = W[i + 1];
      if (!next) return;
      var ends = blockOf(w.el) !== blockOf(next.el) || /[.!?…]\W*$/.test(w.text);
      if (!ends) {
        try { range.setStartAfter(w.el); range.setEndBefore(next.el); ends = /[.!?…]/.test(range.toString()); }
        catch (e) { ends = false; }
      }
      if (ends) s++;
    });
  }

  // The audio of a file is loaded whole, so jumping to any word works on any server (some,
  // like Python's, can't send part of a file).
  function useSeg(k, token) {
    if (k === seg && audio.src) return Promise.resolve();
    seg = k;
    var src = segs[k].src;
    function play(address) {
      return new Promise(function (resolve) {
        function done() { audio.removeEventListener("loadedmetadata", done); audio.removeEventListener("error", done); resolve(); }
        audio.addEventListener("loadedmetadata", done);
        audio.addEventListener("error", done);
        audio.src = address;
      });
    }
    if (blobs[src]) return play(blobs[src]);
    if (!window.fetch || !window.URL || !URL.createObjectURL) return play(src);
    return fetch(src).then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then(function (b) {
        if (token !== loadToken) return null;
        Object.keys(blobs).forEach(function (k2) { URL.revokeObjectURL(blobs[k2]); });
        blobs = {};
        blobs[src] = URL.createObjectURL(b);
        return play(blobs[src]).then(function () {
          // A page whose security policy doesn't allow audio from memory plays the file from its address.
          if (audio.error && token === loadToken) { delete blobs[src]; return play(src); }
          return null;
        });
      })["catch"](function () { return play(src); });
  }

  // ---------------------------------------------------------------- following the reading
  function wordAt(T) {
    var lo = 0, hi = W.length - 1, ans = -1;
    while (lo <= hi) { var m = (lo + hi) >> 1; if (W[m].b <= T) { ans = m; lo = m + 1; } else hi = m - 1; }
    return ans >= 0 && T <= W[ans].e + 0.3 ? ans : -1;
  }
  function setCur(i) {
    if (i === cur) return;
    var oldS = cur >= 0 ? W[cur].sent : null, newS = i >= 0 ? W[i].sent : null, k;
    if (cur >= 0) { W[cur].el.classList.remove("on"); if (book.activeClass) W[cur].el.classList.remove(book.activeClass); }
    if (oldS !== newS) {
      if (oldS !== null) for (k = sentFirst[oldS]; k <= sentLast[oldS]; k++) W[k].el.classList.remove("s");
      if (newS !== null) for (k = sentFirst[newS]; k <= sentLast[newS]; k++) W[k].el.classList.add("s");
    }
    cur = i;
    if (i >= 0) {
      W[i].el.classList.add("on");
      if (book.activeClass) W[i].el.classList.add(book.activeClass);
      follow(W[i].el);
    }
  }
  function follow(el) {
    if (EduGame.option("follow") === "off" || stopAt !== null || Date.now() - userScrolledAt < 4000) return;
    var r = el.getBoundingClientRect(), bottom = window.innerHeight - $("player").offsetHeight;
    if (r.top < 70 || r.bottom > bottom - 30) el.scrollIntoView({ block: "center", behavior: "smooth" });
  }
  window.addEventListener("wheel", function () { userScrolledAt = Date.now(); }, { passive: true });
  window.addEventListener("touchmove", function () { userScrolledAt = Date.now(); }, { passive: true });

  function tick() {
    if (!ready) return;
    var s = segs[seg], T = now();
    if (stopAt !== null && T >= stopAt) {
      audio.pause();
      setCur(wordAt(stopAt - 0.1));                    // the word or sentence asked for, not the next one
      stopAt = null;
      draw();
      return;
    }
    else if (!audio.paused && audio.currentTime >= s.b) {
      if (seg < segs.length - 1) { jump(segs[seg + 1].t0, true); return; }
      if (stopAt === null) chapterEnded();
    }
    setCur(wordAt(T));
    draw();
    if (!audio.paused && stopAt === null && Date.now() - lastSaveAt > 5000) saveNow();
    if (!audio.paused) requestAnimationFrame(tick);
  }
  function chapterEnded() {
    audio.pause();
    if (chIndex < chapters.length - 1) {
      toast("chapter_done");
      openChapter(chIndex + 1, null, true);
      saveNow();
    } else if (!finished) {
      finished = true;
      seekTo(total());
      toast("book_done");
      saveNow();
      EduGame.complete();
    }
  }
  function draw() {
    if (!ready) return;
    var end = total(), pos = clamp(now(), 0, end);
    if (!draw.dragging) $("seek").value = end > 0 ? Math.round(1000 * pos / end) : 0;
    $("elapsed").textContent = fmt(pos);
    $("left").textContent = "−" + fmt((end - pos) / rate);
    $("seek").setAttribute("aria-valuetext", fmt(pos) + " / " + fmt(end));
  }
  audio.addEventListener("play", function () {
    document.body.classList.add("playing");
    $("playLabel").textContent = t("pause");
    $("play").setAttribute("aria-label", t("pause"));
    requestAnimationFrame(tick);
  });
  audio.addEventListener("pause", function () {
    document.body.classList.remove("playing");
    $("playLabel").textContent = t("play");
    $("play").setAttribute("aria-label", t("play"));
    draw();
    if (ready) saveNow();
  });
  audio.addEventListener("seeked", function () { if (ready) { setCur(wordAt(now())); draw(); } });

  // ---------------------------------------------------------------- controls
  // Go to T, in whichever file it is in, and play on if asked to.
  function jump(T, play) {
    var token = loadToken, k = segAt(T);
    return useSeg(k, token).then(function () {
      if (token !== loadToken) return;
      seekTo(T);
      audio.playbackRate = rate;
      if (play) {
        var p = audio.play();
        if (p && p["catch"]) p["catch"](function () {});
      } else {
        setCur(wordAt(T));
        draw();
      }
    });
  }
  function playFrom(T, until) {
    if (!ready) return;
    stopAt = until === undefined ? null : until;
    jump(Math.max(0, T), true);
  }
  function pause() { if (!audio.paused) audio.pause(); stopAt = null; }
  function togglePlay() {
    if (!ready) return;
    if (!audio.paused && stopAt === null) { pause(); return; }
    var T = now();
    if (T >= total() - 0.05) T = 0;                       // at the end: start again
    userScrolledAt = 0;
    playFrom(T);
  }
  function skip(sec) {
    if (!ready) return;
    var wasPlaying = !audio.paused && stopAt === null;
    if (!wasPlaying) pause();                             // a word or sentence playing on its own stops
    jump(clamp(now() + sec, 0, total()), wasPlaying).then(function () { if (!wasPlaying) saveNow(); });
  }
  function currentSentence() {
    var i = cur >= 0 ? cur : wordAt(now());
    if (i < 0) { i = 0; var T = now(); for (var k = 0; k < W.length; k++) if (W[k].b <= T) i = k; }
    return W[i].sent;
  }
  function repeatSentence() {
    if (!ready || !W.length) return;
    userScrolledAt = 0;
    playFrom(W[sentFirst[currentSentence()]].b - 0.05);
  }
  function prevChapter() {
    if (!ready) return;
    // Like audiobook players: a few seconds into a chapter, go back to its start; else to the chapter before.
    if (now() > 3 || chIndex === 0) jump(0, !audio.paused);
    else openChapter(chIndex - 1, null, !audio.paused);
  }
  function nextChapter() { if (ready && chIndex < chapters.length - 1) openChapter(chIndex + 1, null, !audio.paused); }
  function updateChapterButtons() {
    $("nextChapter").disabled = chIndex >= chapters.length - 1;
    var prevLabel = chIndex === 0 ? "restart_chapter" : "prev_chapter";
    $("prevChapter").setAttribute("aria-label", t(prevLabel));
    $("prevChapter").title = t(prevLabel);
    ["back", "forward"].forEach(function (id) {
      var label = t(id === "back" ? "skip_back" : "skip_forward", { n: SKIP });
      $(id).setAttribute("aria-label", label);
      $(id).title = label;
    });
  }
  function setRate(r, announce) {
    rate = clamp(Math.round(r * 10) / 10, SPEED_MIN, SPEED_MAX);
    audio.playbackRate = rate;
    if ("preservesPitch" in audio) audio.preservesPitch = true;
    else if ("webkitPreservesPitch" in audio) audio.webkitPreservesPitch = true;
    showRate();
    draw();
    if (announce) saveNow();
  }
  function showRate() {
    $("speedValue").textContent = t("speed_value", { n: EduGame.number(rate, 1) });
    $("slower").disabled = rate <= SPEED_MIN + 0.001;
    $("faster").disabled = rate >= SPEED_MAX - 0.001;
  }

  $("play").addEventListener("click", togglePlay);
  $("back").addEventListener("click", function () { skip(-SKIP); });
  $("forward").addEventListener("click", function () { skip(SKIP); });
  $("prevChapter").addEventListener("click", prevChapter);
  $("nextChapter").addEventListener("click", nextChapter);
  $("repeat").addEventListener("click", repeatSentence);
  $("slower").addEventListener("click", function () { setRate(rate - SPEED_STEP, true); });
  $("faster").addEventListener("click", function () { setRate(rate + SPEED_STEP, true); });
  $("seek").addEventListener("input", function () {
    if (!ready) return;
    draw.dragging = true;
    jump(total() * (+this.value) / 1000, !audio.paused && stopAt === null);
  });
  $("seek").addEventListener("change", function () { draw.dragging = false; saveNow(); });

  // ---------------------------------------------------------------- tapping a word
  function hearWord(i) { playFrom(W[i].b - 0.03, W[i].e + 0.05); }
  function placePop(target) {
    var pop = $("pop"), r = target.getBoundingClientRect();
    var left = clamp(r.left + r.width / 2 - pop.offsetWidth / 2, 12, window.innerWidth - pop.offsetWidth - 12);
    var room = window.innerHeight - $("player").offsetHeight - 10;
    var top = r.bottom + 10 + pop.offsetHeight < room ? r.bottom + 10 : Math.max(12, r.top - pop.offsetHeight - 10);
    pop.style.left = left + "px";
    pop.style.top = top + "px";
  }
  function showWord(i) {
    sel = i;
    var w = W[i], asked = sel, target = w.el;
    $("popWord").textContent = w.text;
    $("popDef").textContent = book.glossary.has ? "" : t("def_missing");
    $("pop").setAttribute("aria-label", w.text);
    showSaveState();
    $("pop").hidden = false;
    placePop(target);
    if (!book.glossary.has) return;
    book.glossary.lookup(w.text).then(function (g) {
      if (asked !== sel || $("pop").hidden) return;
      var def = $("popDef");
      def.textContent = "";
      if (g) { $("popWord").textContent = g.word || w.text; def.appendChild(g.html); }
      else def.textContent = t("def_missing");
      placePop(target);
    });
  }
  textEl.addEventListener("click", function (e) {
    var s = e.target.closest ? e.target.closest(".w") : null;
    if (!s || !ready) return;
    var i = +s.getAttribute("data-i");
    pause();
    setCur(i);
    showWord(i);
    hearWord(i);
  });
  $("hearWord").addEventListener("click", function () { hearWord(sel); });
  $("hearSentence").addEventListener("click", function () {
    var s = W[sel].sent;
    playFrom(W[sentFirst[s]].b - 0.05, W[sentLast[s]].e + 0.1);
  });
  $("fromHere").addEventListener("click", function () { $("pop").hidden = true; userScrolledAt = 0; playFrom(W[sel].b - 0.05); });
  $("popClose").addEventListener("click", function () { $("pop").hidden = true; });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") $("pop").hidden = true; });
  document.addEventListener("click", function (e) {
    if (!$("pop").hidden && !$("pop").contains(e.target) && !(e.target.closest && e.target.closest(".w"))) $("pop").hidden = true;
  });

  function showSaveState() {
    var on = saved.indexOf(norm(W[sel].text)) >= 0;
    $("saveWord").textContent = t(on ? "saved_word" : "save_word");
    $("saveWord").setAttribute("aria-pressed", on ? "true" : "false");
  }
  $("saveWord").addEventListener("click", function () {
    var k = norm(W[sel].text), at = saved.indexOf(k);
    if (at >= 0) saved.splice(at, 1);
    else { saved.push(k); if (saved.length > MAX_WORDS) saved.shift(); }
    showSaveState();
    markSaved();
    saveNow();
  });
  function markSaved() {
    W.forEach(function (w) { w.el.classList.toggle("saved", saved.indexOf(norm(w.text)) >= 0); });
    $("wordsCount").textContent = String(saved.length);
  }

  // ---------------------------------------------------------------- panels: my words, contents
  var wordsPanel = EduGame.dialog($("wordsPanel"), { close: $("wordsClose") });
  var contentsPanel = EduGame.dialog($("contentsPanel"), { close: $("contentsClose") });
  $("wordsBtn").addEventListener("click", function () {
    var list = $("wordsList");
    list.textContent = "";
    if (!saved.length) {
      var li = document.createElement("li");
      li.className = "muted";
      li.textContent = t("my_words_none");
      list.appendChild(li);
    }
    saved.forEach(function (k) {
      var li = document.createElement("li"), b = document.createElement("button");
      b.type = "button";
      b.textContent = k;
      b.addEventListener("click", function () {
        wordsPanel.close();
        for (var i = 0; i < W.length; i++) {
          if (norm(W[i].text) === k) { W[i].el.scrollIntoView({ block: "center" }); W[i].el.click(); return; }
        }
        toast("word_not_here");
      });
      li.appendChild(b);
      list.appendChild(li);
    });
    $("pop").hidden = true;
    wordsPanel.open();
  });
  $("contentsBtn").addEventListener("click", function () {
    var list = $("contentsList");
    list.textContent = "";
    chapters.forEach(function (c, i) {
      var li = document.createElement("li"), b = document.createElement("button");
      b.type = "button";
      b.textContent = c.title + "  ·  " + fmt(c.seconds);
      if (i === chIndex) { b.className = "current"; b.setAttribute("aria-current", "true"); }
      b.addEventListener("click", function () { contentsPanel.close(); if (i !== chIndex) openChapter(i, null, !audio.paused); });
      li.appendChild(b);
      list.appendChild(li);
    });
    contentsPanel.open();
  });

  EduGame.on("languagechange", function () { showRate(); draw(); if (ready) updateChapterButtons(); });
  EduGame.ready().then(start);
})();
