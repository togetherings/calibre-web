/* Talking Pages: reading an EPUB 3 book, with only the standards' own files.

   EPUB 3.3 (container.xml, the package document, the navigation document or an EPUB 2 NCX),
   Media Overlays 3.3 (SMIL), and EPUB Dictionaries and Glossaries 1.0 (a search key map
   and a glossary). The book is an unzipped EPUB: a folder, served by Kolibri, a web server
   or Calibre-Web.

   TalkingPages.openBook(folder) gives a Promise of:
     { id, title, language, by: [names], narrator, rights, activeClass,
       chapters: [{ id, title, path, seconds, pars: [{ id, src, b, e }] }],
       glossary: { lookup(word) -> Promise of { word, html } or null } }
   TalkingPages.chapterContent(book, chapter) gives a Promise of a DocumentFragment ready
   to put on the page: the chapter's part of its document, with ids that start with "b-".

   Plain ES5-style JavaScript, so it runs on old phones. */
(function () {
  "use strict";
  var NS = {
    xhtml: "http://www.w3.org/1999/xhtml",
    ops: "http://www.idpf.org/2007/ops",
    xlink: "http://www.w3.org/1999/xlink"
  };

  // ------------------------------------------------------------- files
  function get(url) {
    return new Promise(function (resolve, reject) {
      var x = new XMLHttpRequest();
      x.open("GET", url);
      x.onload = function () {
        if (x.status === 200 || (x.status === 0 && x.responseText)) resolve(x.responseText);
        else reject(new Error(x.status + " " + url));
      };
      x.onerror = function () { reject(new Error("can't read " + url)); };
      x.send();
    });
  }
  // XML first, as EPUB asks; an EPUB 2 page with HTML entities (&nbsp;) is read as HTML.
  function parse(text, html) {
    var p = new DOMParser();
    if (!html) {
      var d = p.parseFromString(text, "application/xml");
      if (!d.getElementsByTagName("parsererror").length) return d;
    }
    return p.parseFromString(text, "text/html");
  }
  var docs = {};
  function load(url, html) {
    if (!docs[url]) docs[url] = get(url).then(function (t) { return parse(t, html); });
    return docs[url];
  }

  // Paths inside the book: "OEBPS/text/" + "../images/a.png" -> "OEBPS/images/a.png".
  function resolve(base, href) {
    href = String(href || "").split("#")[0];
    try { href = decodeURI(href); } catch (e) { /* keep it as it is */ }
    if (/^[a-z][a-z0-9+.\-]*:/i.test(href)) return null;          // only files in the book
    var parts = (href.charAt(0) === "/" ? href : base.replace(/[^\/]*$/, "") + href).split("/"), out = [];
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (p === "..") { if (out.length > 1 || (out.length === 1 && out[0] !== "")) out.pop(); }
      else if (p !== "." && !(p === "" && i > 0 && i < parts.length - 1)) out.push(p);
    }
    return out.join("/");
  }
  function fragment(href) {
    var at = String(href || "").indexOf("#");
    if (at < 0) return "";
    try { return decodeURIComponent(href.slice(at + 1)); } catch (e) { return href.slice(at + 1); }
  }
  function url(path) { return encodeURI(path).replace(/#/g, "%23").replace(/\?/g, "%3F"); }

  function all(node, name) { return Array.prototype.slice.call(node.getElementsByTagNameNS("*", name)); }
  function first(node, name) { return node.getElementsByTagNameNS("*", name)[0] || null; }
  function text(el) { return el ? String(el.textContent).replace(/\s+/g, " ").replace(/^ | $/g, "") : ""; }
  function epubType(el) { return el.getAttributeNS(NS.ops, "type") || el.getAttribute("epub:type") || ""; }
  function hasWord(list, word) { return (" " + (list || "") + " ").indexOf(" " + word + " ") >= 0; }

  // SMIL clock values: "12.5s", "250ms", "1.5min", "0:01:02.5", "01:02.5".
  function seconds(v) {
    v = String(v || "").replace(/\s/g, "");
    var m = /^([\d.]+)(h|min|s|ms)?$/.exec(v);
    if (m) return parseFloat(m[1]) * ({ h: 3600, min: 60, s: 1, ms: 0.001 }[m[2] || "s"]);
    var p = v.split(":");
    if (p.length === 3) return 3600 * +p[0] + 60 * +p[1] + parseFloat(p[2]);
    if (p.length === 2) return 60 * +p[0] + parseFloat(p[1]);
    return NaN;
  }

  // ------------------------------------------------------------- the package
  function openBook(folder) {
    if (folder && folder.charAt(folder.length - 1) !== "/") folder += "/";
    var book = { folder: folder, items: {}, byPath: {}, spine: [], chapters: [] };
    return load(url(folder + "META-INF/container.xml")).then(function (c) {
      var root = first(c, "rootfile");
      if (!root) throw new Error("no rootfile");
      book.opf = resolve(folder, root.getAttribute("full-path"));
      return load(url(book.opf));
    }).then(function (opf) {
      readPackage(book, opf);
      return readToc(book);
    }).then(function (toc) {
      book.toc = toc;
      return readOverlays(book);
    }).then(function () {
      book.glossary = glossary(book);
      return book;
    });
  }

  function readPackage(book, opf) {
    var pkg = opf.documentElement, meta = first(opf, "metadata");
    function dc(name) { return meta ? all(meta, name).filter(function (e) { return e.namespaceURI === "http://purl.org/dc/elements/1.1/"; }) : []; }
    function prop(name) {
      var found = "";
      all(meta, "meta").forEach(function (m) { if (!found && m.getAttribute("property") === name && !m.getAttribute("refines")) found = text(m); });
      return found;
    }
    var uid = pkg.getAttribute("unique-identifier"), ids = dc("identifier");
    book.id = text(ids.filter(function (e) { return e.getAttribute("id") === uid; })[0] || ids[0]) || book.folder;
    book.title = text(dc("title")[0]);
    book.language = text(dc("language")[0]) || "en";
    book.by = (dc("creator").length ? dc("creator") : dc("contributor")).map(text).filter(Boolean);
    book.narrator = prop("media:narrator");
    book.rights = text(dc("rights")[0]);
    book.activeClass = prop("media:active-class");
    all(opf, "item").forEach(function (it) {
      var item = {
        id: it.getAttribute("id"),
        path: resolve(book.opf, it.getAttribute("href")),
        type: (it.getAttribute("media-type") || "").toLowerCase(),
        props: it.getAttribute("properties") || "",
        overlay: it.getAttribute("media-overlay") || ""
      };
      book.items[item.id] = item;
      book.byPath[item.path] = item;
    });
    var spine = first(opf, "spine");
    book.ncx = spine && spine.getAttribute("toc");
    all(opf, "itemref").forEach(function (r) {
      var item = book.items[r.getAttribute("idref")];
      if (item) book.spine.push(item);
    });
  }

  // The table of contents: the navigation document's toc nav, or an EPUB 2 NCX.
  function readToc(book) {
    var nav = null, ncx = book.items[book.ncx] || null;
    Object.keys(book.items).forEach(function (k) {
      var it = book.items[k];
      if (hasWord(it.props, "nav")) nav = it;
      if (!ncx && it.type === "application/x-dtbncx+xml") ncx = it;
    });
    if (nav) {
      return load(url(nav.path)).then(function (d) {
        var toc = all(d, "nav").filter(function (n) { return hasWord(epubType(n), "toc"); })[0];
        if (!toc) return ncx ? readNcx(ncx) : [];
        return all(toc, "a").map(function (a) {
          return { title: text(a), path: resolve(nav.path, a.getAttribute("href")), frag: fragment(a.getAttribute("href")) };
        }).filter(function (e) { return e.path; });
      });
    }
    return ncx ? readNcx(ncx) : Promise.resolve([]);
  }
  function readNcx(ncx) {
    return load(url(ncx.path)).then(function (d) {
      return all(d, "navPoint").map(function (p) {
        var src = first(p, "content").getAttribute("src");
        return { title: text(first(p, "text")), path: resolve(ncx.path, src), frag: fragment(src) };
      });
    });
  }

  // ------------------------------------------------------------- media overlays and chapters
  function readOverlays(book) {
    var narrated = book.spine.filter(function (it) { return it.overlay && book.items[it.overlay]; });
    return Promise.all(narrated.map(function (it) {
      var mo = book.items[it.overlay];
      return Promise.all([load(url(mo.path)), load(url(it.path), it.type === "text/html")]).then(function (both) {
        return chaptersOf(book, it, mo, both[0], both[1]);
      });
    })).then(function (lists) {
      lists.forEach(function (l) { book.chapters = book.chapters.concat(l); });
    });
  }

  // A document's chapters are its parts between table of contents entries; the narrated
  // ones are those with words in the overlay.
  function chaptersOf(book, item, mo, smil, doc) {
    var order = {}, n = 0;
    Array.prototype.forEach.call(doc.getElementsByTagName("*"), function (el) {
      var id = el.getAttribute("id");
      if (id && !(id in order)) order[id] = n;
      n++;
    });
    var starts = book.toc.filter(function (e) { return e.path === item.path && (!e.frag || e.frag in order); })
      .map(function (e) { return { title: e.title, frag: e.frag, at: e.frag ? order[e.frag] : -1 }; })
      .sort(function (a, b) { return a.at - b.at; });
    if (!starts.length || starts[0].at > 0) starts.unshift({ title: "", frag: "", at: -1 });
    var chapters = starts.map(function (s, i) {
      return { id: item.path + (s.frag ? "#" + s.frag : ""), title: s.title, path: item.path, item: item,
               frag: s.frag, endFrag: starts[i + 1] ? starts[i + 1].frag : "", doc: doc, pars: [], seconds: 0 };
    });
    var k = 0;
    all(smil, "par").forEach(function (par) {
      var t = first(par, "text"), a = first(par, "audio");
      if (!t || !a) return;
      var src = t.getAttribute("src"), frag = fragment(src);
      if (resolve(mo.path, src) !== item.path || !(frag in order)) return;
      var b = seconds(a.getAttribute("clipBegin") || "0"), e = seconds(a.getAttribute("clipEnd"));
      var audio = resolve(mo.path, a.getAttribute("src"));
      if (!audio || isNaN(b) || isNaN(e) || e <= b) return;
      while (k + 1 < starts.length && starts[k + 1].at <= order[frag]) k++;
      if (k > 0 && starts[k].at > order[frag]) k = 0;          // an overlay out of reading order
      chapters[k].pars.push({ id: frag, src: url(audio), b: b, e: e });
    });
    return chapters.filter(function (c) {
      c.pars.forEach(function (p) { c.seconds += p.e - p.b; });
      if (!c.title) c.title = text(first(doc, "title")) || book.title;
      return c.pars.length > 0;
    });
  }

  // ------------------------------------------------------------- a chapter's content
  function isPageNumber(el) {
    return hasWord(epubType(el), "pagebreak") || el.getAttribute("role") === "doc-pagebreak" ||
      /(^|\s)page-?num(ber)?(\s|$)/i.test(el.getAttribute("class") || "");
  }
  // Is there anything to read before el in its parent? (Page numbers don't count.)
  function firstInParent(el) {
    for (var s = el.previousSibling; s; s = s.previousSibling) {
      if (s.nodeType === 3 && /\S/.test(s.nodeValue)) return false;
      if (s.nodeType === 1 && !isPageNumber(s)) return false;
    }
    return true;
  }
  // Start a chapter at its heading's block, not inside it.
  function lift(el, body) {
    while (el.parentNode && el.parentNode !== body && el.parentNode.nodeType === 1 && firstInParent(el)) el = el.parentNode;
    return el;
  }
  function byId(doc, id) {
    var found = null;
    Array.prototype.some.call(doc.getElementsByTagName("*"), function (el) {
      if (el.getAttribute("id") === id) { found = el; return true; }
      return false;
    });
    return found;
  }

  var DROP = { script: 1, style: 1, link: 1, meta: 1, base: 1, iframe: 1, object: 1, embed: 1, form: 1,
               input: 1, button: 1, textarea: 1, select: 1, audio: 1, video: 1, head: 1, title: 1 };
  // What a book can't do on the page: run code, leave the page, or reach other servers.
  function clean(root, docPath) {
    var els = Array.prototype.slice.call(root.querySelectorAll ? root.querySelectorAll("*") : []);
    els.forEach(function (el) {
      var name = (el.localName || "").toLowerCase();
      if (DROP[name] || isPageNumber(el)) { if (el.parentNode) el.parentNode.removeChild(el); return; }
      var src = name === "img" ? el.getAttribute("src") :
        name === "image" ? el.getAttributeNS(NS.xlink, "href") || el.getAttribute("href") : null;
      Array.prototype.slice.call(el.attributes).forEach(function (at) {
        var n = at.name.toLowerCase();
        if (n.indexOf("on") === 0 || n === "style" || n === "srcset" || n === "href" || n === "xlink:href" ||
            n === "src" || n === "xml:base" || n === "action" || n === "formaction") el.removeAttribute(at.name);
        else if (n === "id") el.setAttribute("id", "b-" + at.value);
        else if (n === "for" || n === "headers" || n === "aria-labelledby" || n === "aria-describedby")
          el.setAttribute(at.name, at.value.split(/\s+/).map(function (v) { return "b-" + v; }).join(" "));
      });
      if (src) {
        var path = resolve(docPath, src);
        if (path) {
          if (name === "img") el.setAttribute("src", url(path));
          else el.setAttributeNS(NS.xlink, "xlink:href", url(path));
        }
      }
    });
  }

  function chapterContent(book, chapter) {
    var doc = chapter.doc, body = first(doc, "body") || doc.documentElement;
    var start = chapter.frag ? byId(doc, chapter.frag) : null, end = chapter.endFrag ? byId(doc, chapter.endFrag) : null;
    var range = doc.createRange();
    if (start) range.setStartBefore(lift(start, body)); else range.setStart(body, 0);
    if (end) range.setEndBefore(lift(end, body)); else range.setEnd(body, body.childNodes.length);
    var part = range.cloneContents(), wrap = document.createElement("div");
    Array.prototype.forEach.call(part.childNodes, function (n) { wrap.appendChild(document.importNode(n, true)); });
    clean(wrap, chapter.path);
    var frag = document.createDocumentFragment();
    while (wrap.firstChild) frag.appendChild(wrap.firstChild);
    return Promise.resolve(frag);
  }

  // ------------------------------------------------------------- the glossary (EPUB Dictionaries and Glossaries)
  function key(word) {
    return String(word).toLowerCase().replace(/[’‘`]/g, "'").replace(/^'+|'+$/g, "");
  }
  function glossary(book) {
    var maps = Object.keys(book.items).map(function (k) { return book.items[k]; })
      .filter(function (it) { return hasWord(it.props, "search-key-map") || it.type === "application/vnd.epub.search-key-map+xml"; });
    var keys = null;
    function ready() {
      if (keys) return keys;
      keys = Promise.all(maps.map(function (m) {
        return load(url(m.path)).then(function (d) {
          var found = {};
          all(d, "search-key-group").forEach(function (g) {
            var href = g.getAttribute("href"), target = { path: resolve(m.path, href), frag: fragment(href) };
            all(g, "match").forEach(function (mt) {
              var k = key(mt.getAttribute("value"));
              if (k && !found[k]) found[k] = target;
              all(mt, "value").forEach(function (v) { var vk = key(v.getAttribute("value")); if (vk && !found[vk]) found[vk] = target; });
            });
          });
          return found;
        })["catch"](function () { return {}; });
      })).then(function (list) {
        var merged = {};
        list.forEach(function (f) { Object.keys(f).forEach(function (k) { if (!merged[k]) merged[k] = f[k]; }); });
        return merged;
      });
      return keys;
    }
    function entry(target) {
      return load(url(target.path)).then(function (d) {
        var dt = byId(d, target.frag);
        if (!dt) return null;
        var holder = document.createElement("div"), headword = text(first(dt, "dfn") || dt);
        for (var s = dt.nextSibling; s; s = s.nextSibling) {
          if (s.nodeType !== 1) continue;
          var name = (s.localName || "").toLowerCase();
          if (name === "dt") break;
          if (name === "dd") Array.prototype.forEach.call(s.childNodes, function (n) { holder.appendChild(document.importNode(n, true)); });
        }
        clean(holder, target.path);
        return { word: headword, html: holder };
      });
    }
    return {
      has: maps.length > 0,
      ready: ready,
      lookup: function (word) {
        if (!maps.length) return Promise.resolve(null);
        return ready().then(function (k) {
          var w = key(word), t = k[w] || k[w.replace(/'s$/, "")] || (w.length > 1 ? k[w.charAt(0).toUpperCase() + w.slice(1)] : null);
          return t ? entry(t) : null;
        })["catch"](function () { return null; });
      }
    };
  }

  window.TalkingPages = { openBook: openBook, chapterContent: chapterContent, seconds: seconds, resolve: resolve };
})();
