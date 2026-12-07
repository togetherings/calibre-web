/* EduGame save helper, version 1.
 *
 * One small script that lets the same game save its progress (and, for Scored
 * Games, its scores) wherever it's played. It finds out where it is and uses
 * the best way to save there:
 *
 *   "kolibri-games"  the Kolibri Games plugin's games page (saves in the learner's
 *                    account, scores on the plugin's scoreboards and challenges)
 *   "scorm"          a SCORM 1.2 connection: Kolibri channels (Learn), Moodle and
 *                    other learning systems (saved with the learner's record)
 *   "sugarizer"      Sugarizer, when its sugar-web library is in the activity
 *                    (saved in the Journal)
 *   "local"          anywhere else: RACHEL, Kiwix, a web server or a folder
 *                    (saved in this browser only)
 *
 * The game uses the same calls everywhere:
 *
 *   EduGame.ready()             -> Promise of {save, best, results, plays, settings, language,
 *                                  platform, player, canExit, rules, challenge}
 *   EduGame.save(data)          -> Promise; keep the save small (at most MAX_SAVE characters as JSON)
 *   EduGame.on("saveproblem", fn)
 *                               what the platform kept can't be read ({kind: "unreadable" or "newer"};
 *                               also ready()'s saveProblem). Nothing is saved over it (save() resolves
 *                               false); without this handler the helper asks the learner.
 *   EduGame.startOver()         -> Promise; after a save problem, saving starts again, from nothing
 *   EduGame.on("leave", fn)     the page is closing: make the last save here (Kolibri Learn drops it,
 *                               so save as the learner plays too: docs/HELPER.md)
 *   EduGame.complete()          the learner has finished the activity (sets SCORM status "passed")
 *   EduGame.start({board})      Scored Games: a round begins (the helper times it); board = the level
 *   EduGame.finish(score, {board, passed})
 *                               Scored Games: the round ended. `score` is a number, or an object with
 *                               a value for each field: finish({acc: 97, wpm: 41}). With passed: false
 *                               the round is played but not kept as a result.
 *                               -> Promise of {score, values, seconds, kept, best, newBest, platform}
 *   EduGame.abandon()           the round ends without a result
 *   EduGame.exit()              leave the game, where the platform has a way back (ready() says canExit)
 *
 * Words and languages (docs/LANGUAGES.md). The words are in lang/<code>.json; the
 * helper picks the language: the learner's own choice (kept in their save), then
 * ?lang=, the platform's language, the browser's, and the game's default.
 *
 *   EduGame.t(key, vars)        a word in the current language: t("found", {n: 3}) for "Found {n}!".
 *                               A plural set {"one": ..., "other": ...} chooses by {n}.
 *   EduGame.lines(key)          a list of paragraphs, as an array
 *   EduGame.number(n, decimals) a number written the way the language writes it
 *   EduGame.translatePage()     fill in every element with data-t="key" (done by ready())
 *   EduGame.language()          the current language code; EduGame.languages(): [{code, name, dir}]
 *   EduGame.setLanguage(code)   change it (and remember the learner's choice)
 *
 * Options. The helper puts a header at the top of the page, with the title and an
 * Options button (only the button on the Kolibri Games games page). The panel has
 * Appearance (light, dark or auto: <html data-theme>), Language and the game's own options.
 *
 *   EduGame.addOption({key, label, choices: [{value, label}], default, keep: "device"|"learner"})
 *   EduGame.option(key)         the chosen value
 *   EduGame.openOptions()       open the panel (any element with data-edugame-options does too)
 *   EduGame.theme(), EduGame.setTheme("dark")
 *   EduGame.on("languagechange" | "themechange" | "optionchange", fn)
 *
 * A site of pages (edugame pages, for a game with packages and a menu page: docs/platforms/GITHUB_PAGES.md).
 * Each page is one package (or the menu) in one language, at its own address.
 *
 *   EduGame.site()              null in a zip; on a site page {language, package, home, next, links,
 *                               languages: [{code, name, url, packages, separate}], packages: [{id, title,
 *                               description, url, config, done}]} (done: after ready(), once that
 *                               package's page called complete()). links: {release, code, standalone}.
 *                               An element with data-eg="get" gets "Use it in your school". The header gets a link to the menu
 *                               (the word kit.menu), and Options changes language by going to
 *                               the same package (or the menu) in that language.
 *
 * Accessibility (docs/ACCESSIBILITY.md).
 *
 *   EduGame.say(text, {urgent})  screen readers read the text out (prompts, right and wrong answers)
 *   EduGame.dialog(el, {close, focus, onClose, show, hide})
 *                               -> {open(), close(), isOpen()}: a panel that holds the keyboard while it's
 *                               open (Tab stays inside, Escape and a click on its backdrop close it) and
 *                               gives it back to whatever had it
 *   EduGame.addKeys({id, title, when, hint, keys: [{keys, label, does, run, when}, {help: true}]})
 *                               a game's keys: a ⌨ button beside Options, the list of keys (also ? and /),
 *                               keys the kit runs, and a first-key hint. EduGame.openKeys(), closeKeys(),
 *                               keysOpen(), showKeyHint(word)
 *   EduGame.arrowNav(container, selector, {numbers, start})
 *                               the arrow keys move between those buttons (the nearest one that way),
 *                               Home and End to the first and last; numbers: 1-9 press data-number buttons
 *
 * Content (maps, lessons, word lists: the folders under "content" in edugame.json).
 *
 *   EduGame.load("words/fr.json")          -> Promise of the data, or null
 *   EduGame.loadLanguage("maps/us/lang")   -> Promise of the current language's file, over the default's
 *   EduGame.loadLanguage(dir, {merge: false}) the nearest language's file only (an edition)
 *   EduGame.config.package      the package this build is ({id, title, config}), or undefined
 *
 * Extras that only do something on the Kolibri Games games page (elsewhere
 * they do nothing, so a game can always call them):
 *
 *   EduGame.move(type, data)    report a move, so coaches can see how a round went
 *   EduGame.scoreboard({board}) -> Promise of the plugin's scoreboard {rows: [...], boards}, or null
 *   EduGame.on("timeup", fn)    the coach's time limit ran out
 *   ready() also gives `rules` ({counts, time_limit, ...}) and `challenge`, or null
 *
 * WHAT IS SAVED. In SCORM cmi.suspend_data and in this browser, one JSON object:
 *   {"_v": 1, "_save": <the game's save>, "_lang": "fr", "_options": {...}, "main": [7, 41.5, 3]}
 * Keys starting with "_" belong to the helper and the game. Every other key is a
 * board (a level, or "main" for a game without levels) holding the learner's
 * kept result as a list: one value for each of scoring.fields, in that order.
 * Which round is kept follows scoring.counts: the first, the best, the latest,
 * or every round added up. Kolibri Games reads these lists to show scoreboards
 * for Scored Games in channels (kolibri-games docs/SCORING.md).
 *
 * KOLIBRI. Scores are never sent to Kolibri itself: Kolibri reads a SCORM score
 * as how much of a resource is done, so a game would only count as done at 100.
 * In Kolibri the helper only sets the status: "incomplete", then "passed"
 * (Kolibri ignores "completed"). Other learning systems get a 0-100 grade in
 * cmi.core.score.raw when scoring.grade says how to work it out.
 *
 * Kolibri can add its SCORM connection a moment after the game has loaded, so
 * inside a frame the helper waits for it briefly, and keeps looking for a few
 * seconds more after starting (then moves what it saved in the browser there).
 *
 * The build tool (edugame build) writes edugame-config.js next to this file,
 * with the game's settings from edugame.json and every translation, so this
 * also works when the game is opened straight from a folder.
 */
(function () {
  "use strict";
  if (window.EduGame) return;

  var VERSION = 1;
  // SCORM 1.2 allows 4096 characters in suspend_data. The scores and the
  // helper's own keys need about 100 of them.
  var MAX_SAVE = 3900;
  var RTL = ["ar", "fa", "he", "ps", "ur", "yi", "dv", "ckb"];

  var config = window.EDUGAME_CONFIG || { id: "game", type: "saved", languages: ["en"], strings: { en: {} } };
  var scoring = config.scoring || null;
  var record = { _v: VERSION };   // what's saved (see above)
  var backend = null;              // one of the backends below
  var info = null;                 // what ready() resolves with
  var roundStart = null;           // Date.now() when start() was called
  var readyPromise = null;

  function now() { return Date.now(); }

  // ----------------------------------------------------------- languages
  // Every word a game shows is in lang/<code>.json, one file per language
  // (edugame build puts them all in edugame-config.js as config.strings).
  // A value is text, a list of paragraphs, or a plural set like
  //   {"one": "{n} guess", "other": "{n} guesses"}
  // Keys starting with "_" aren't words: "_language" ({name, dir}) and
  // "_notes" (help for translators). A regional file (en-GB.json) only needs
  // the words that differ: the rest comes from en.json, then the default.

  var LANGS = config.languages || ["en"];  // the game's languages; the first is the default
  var DEFAULT = LANGS[0];
  var current = DEFAULT;                    // the language in use
  var LANG_KEY = "edugame:" + config.id + ":language";

  // The kit's own words (the Options button and panel). A game's lang/ files can
  // replace any of them by using the same key.
  var KIT_WORDS = {
    en: { "kit.keys_button": "Keyboard keys", "kit.keys_title": "Keyboard", "kit.keys_help": "? /", "kit.keys_help_does": "This list", "kit.keys_close": "Close",
          "kit.help": "Help", "kit.help_auto": "Until I know it", "kit.help_on": "Always", "kit.help_off": "Never",
          "kit.options": "Options", "kit.options_title": "Options", "kit.appearance": "Appearance",
          "kit.theme_light": "Light", "kit.theme_dark": "Dark", "kit.theme_auto": "Auto",
          "kit.theme_auto_hint": "(follows this device's light or dark setting)", "kit.language": "Language",
          "kit.apply": "Apply", "kit.back": "Back", "kit.menu": "Menu",
          "kit.get_title": "Use it in your school",
          "kit.get_download": "Download {game} from the {link}. The same zip works in:", "kit.get_download_link": "latest release",
          "kit.get_kolibri": "**Kolibri**: upload it to a channel in Kolibri Studio",
          "kit.get_scorm": "**Moodle** and other learning systems: add it as a SCORM package",
          "kit.get_rachel": "**RACHEL**: unzip it into the modules folder",
          "kit.get_standalone": "To use it without Kolibri or the internet, download {file}, unzip it and open index.html.",
          "kit.get_code": "{link} is on GitHub.", "kit.get_code_link": "{game}'s code",
          "kit.menu_heading": "Lessons", "kit.menu_done": "{n} of {total} done", "kit.menu_next": "Next",
          "kit.menu_more": "More are ready in: {names}. Choose a language in Options.",
          "kit.save_problem_title": "Your progress couldn't be loaded",
          "kit.save_unreadable": "Your saved progress is damaged, so this game can't read it. It's kept as it is until you choose to start over.",
          "kit.save_newer": "Your progress was saved by a newer version of this game. Play it on a device that has the newer version, or ask your teacher to update it.",
          "kit.save_play_without": "Play without saving", "kit.save_start_over": "Start over" },
    fr: { "kit.keys_button": "Touches du clavier", "kit.keys_title": "Clavier", "kit.keys_help": "? /", "kit.keys_help_does": "Cette liste", "kit.keys_close": "Fermer",
          "kit.help": "Aide", "kit.help_auto": "Tant que je ne le connais pas", "kit.help_on": "Toujours", "kit.help_off": "Jamais",
          "kit.options": "Options", "kit.options_title": "Options", "kit.appearance": "Apparence",
          "kit.theme_light": "Clair", "kit.theme_dark": "Sombre", "kit.theme_auto": "Auto",
          "kit.theme_auto_hint": "(suit le réglage clair ou sombre de cet appareil)", "kit.language": "Langue",
          "kit.apply": "Appliquer", "kit.back": "Retour", "kit.menu": "Menu",
          "kit.get_title": "L'utiliser dans votre école",
          "kit.get_download": "Téléchargez {game} depuis la {link}. Le même zip fonctionne dans :", "kit.get_download_link": "dernière version",
          "kit.get_kolibri": "**Kolibri** : importez-le dans une chaîne de Kolibri Studio",
          "kit.get_scorm": "**Moodle** et les autres plateformes d'apprentissage : ajoutez-le comme paquet SCORM",
          "kit.get_rachel": "**RACHEL** : décompressez-le dans le dossier des modules",
          "kit.get_standalone": "Pour l'utiliser sans Kolibri ni internet, téléchargez {file}, décompressez-le et ouvrez index.html.",
          "kit.get_code": "{link} est sur GitHub.", "kit.get_code_link": "Le code de {game}",
          "kit.menu_heading": "Leçons", "kit.menu_done": "{n} sur {total} terminées", "kit.menu_next": "Suivante",
          "kit.menu_more": "D'autres existent en : {names}. Choisissez une langue dans Options.",
          "kit.save_problem_title": "Ta progression n'a pas pu être chargée",
          "kit.save_unreadable": "Ta progression enregistrée est abîmée, alors ce jeu ne peut pas la lire. Elle est gardée telle quelle jusqu'à ce que tu choisisses de recommencer.",
          "kit.save_newer": "Ta progression a été enregistrée par une version plus récente de ce jeu. Joue sur un appareil qui a la nouvelle version, ou demande à ton enseignant de le mettre à jour.",
          "kit.save_play_without": "Jouer sans enregistrer", "kit.save_start_over": "Recommencer" },
    es: { "kit.keys_button": "Teclas del teclado", "kit.keys_title": "Teclado", "kit.keys_help": "? /", "kit.keys_help_does": "Esta lista", "kit.keys_close": "Cerrar",
          "kit.help": "Ayuda", "kit.help_auto": "Hasta que lo sepa", "kit.help_on": "Siempre", "kit.help_off": "Nunca",
          "kit.options": "Opciones", "kit.options_title": "Opciones", "kit.appearance": "Apariencia",
          "kit.theme_light": "Claro", "kit.theme_dark": "Oscuro", "kit.theme_auto": "Automático",
          "kit.theme_auto_hint": "(sigue el ajuste claro u oscuro de este dispositivo)", "kit.language": "Idioma",
          "kit.apply": "Aplicar", "kit.back": "Volver", "kit.menu": "Menú",
          "kit.get_title": "Úsalo en tu escuela",
          "kit.get_download": "Descarga {game} desde la {link}. El mismo zip funciona en:", "kit.get_download_link": "versión más reciente",
          "kit.get_kolibri": "**Kolibri**: súbelo a un canal en Kolibri Studio",
          "kit.get_scorm": "**Moodle** y otras plataformas de aprendizaje: agrégalo como paquete SCORM",
          "kit.get_rachel": "**RACHEL**: descomprímelo en la carpeta de módulos",
          "kit.get_standalone": "Para usarlo sin Kolibri ni internet, descarga {file}, descomprímelo y abre index.html.",
          "kit.get_code": "{link} está en GitHub.", "kit.get_code_link": "El código de {game}",
          "kit.menu_heading": "Lecciones", "kit.menu_done": "{n} de {total} terminadas", "kit.menu_next": "Siguiente",
          "kit.menu_more": "Hay más en: {names}. Elige un idioma en Opciones." },
    pt: { "kit.keys_button": "Teclas do teclado", "kit.keys_title": "Teclado", "kit.keys_help": "? /", "kit.keys_help_does": "Esta lista", "kit.keys_close": "Fechar",
          "kit.help": "Ajuda", "kit.help_auto": "Até eu saber", "kit.help_on": "Sempre", "kit.help_off": "Nunca",
          "kit.options": "Opções", "kit.options_title": "Opções", "kit.appearance": "Aparência",
          "kit.theme_light": "Claro", "kit.theme_dark": "Escuro", "kit.theme_auto": "Automático",
          "kit.theme_auto_hint": "(segue a configuração clara ou escura deste dispositivo)", "kit.language": "Idioma",
          "kit.apply": "Aplicar", "kit.back": "Voltar", "kit.menu": "Menu",
          "kit.get_title": "Use na sua escola",
          "kit.get_download": "Baixe {game} da {link}. O mesmo zip funciona em:", "kit.get_download_link": "versão mais recente",
          "kit.get_kolibri": "**Kolibri**: envie-o para um canal no Kolibri Studio",
          "kit.get_scorm": "**Moodle** e outras plataformas de aprendizagem: adicione-o como pacote SCORM",
          "kit.get_rachel": "**RACHEL**: descompacte-o na pasta de módulos",
          "kit.get_standalone": "Para usá-lo sem o Kolibri nem a internet, baixe {file}, descompacte-o e abra index.html.",
          "kit.get_code": "{link} está no GitHub.", "kit.get_code_link": "O código de {game}",
          "kit.menu_heading": "Lições", "kit.menu_done": "{n} de {total} concluídas", "kit.menu_next": "Próxima",
          "kit.menu_more": "Há mais em: {names}. Escolha um idioma em Opções." }
  };

  function cleanLanguage(code) {
    return String(code || "").replace(/_/g, "-").trim();
  }

  function base(code) { return code.split("-")[0].toLowerCase(); }

  /** The best match for `wanted` among the game's languages, or null: exact, then the same base language. */
  function matchLanguage(wanted) {
    wanted = cleanLanguage(wanted).toLowerCase();
    if (!wanted) return null;
    for (var i = 0; i < LANGS.length; i++) if (LANGS[i].toLowerCase() === wanted) return LANGS[i];
    for (var j = 0; j < LANGS.length; j++) if (LANGS[j].toLowerCase() === base(wanted)) return LANGS[j];
    for (var k = 0; k < LANGS.length; k++) if (base(LANGS[k]) === base(wanted)) return LANGS[k];
    return null;
  }

  function storedLanguage() {
    try { return window.localStorage.getItem(LANG_KEY); } catch (e) { return null; }
  }

  /** The learner's own choice first, then ?lang=, the platform's language, the browser's, the game's default. */
  function chooseLanguage(platformLanguage) {
    var m = /[?&]lang=([A-Za-z0-9_-]+)/.exec(location.search);
    var tries = [record._lang, storedLanguage(), m && m[1], platformLanguage]
      .concat(navigator.languages || [navigator.language]);
    for (var i = 0; i < tries.length; i++) {
      var found = matchLanguage(tries[i]);
      if (found) return found;
    }
    return DEFAULT;
  }

  /** The files to look a word up in, best first: fr-CA, then fr, then the default language. */
  function chain(code) {
    var out = [];
    // A build in en-GB alone still has en's words (and content) to fill the gaps: look in every language it has.
    var have = LANGS.concat(Object.keys(config.strings || {}).filter(function (c) { return LANGS.indexOf(c) < 0; }));
    function add(c) {
      for (var i = 0; i < have.length; i++) {
        if (have[i].toLowerCase() === String(c).toLowerCase() && out.indexOf(have[i]) < 0) out.push(have[i]);
      }
    }
    add(code);
    add(base(code));
    add(DEFAULT);
    return out;
  }

  function lookup(key) {
    var langs = chain(current);
    for (var i = 0; i < langs.length; i++) {
      var words = config.strings[langs[i]] || {};
      if (words[key] !== undefined) return words[key];
    }
    var kit = KIT_WORDS[current] || KIT_WORDS[base(current)] || KIT_WORDS.en;
    return kit[key] !== undefined ? kit[key] : KIT_WORDS.en[key];
  }

  /** "one", "few", "other"...: the plural form of n in the current language. */
  function pluralForm(n) {
    try {
      if (window.Intl && Intl.PluralRules) return new Intl.PluralRules(current).select(n);
    } catch (e) { /* an old browser or an unknown language */ }
    return n === 1 ? "one" : "other";
  }

  function fill(text, vars) {
    return String(text).replace(/\{(\w+)\}/g, function (all, name) {
      return vars && vars[name] !== undefined ? vars[name] : all;
    });
  }

  /** A word in the current language, with {names} filled in: t("found", {n: 3}).
   *  Plural sets choose by {n} (or {count}). A missing word shows its key. */
  function t(key, vars) {
    var v = lookup(key);
    if (v === undefined) return key;
    if (Array.isArray(v)) return v.map(function (line) { return fill(line, vars); }).join("\n\n");
    if (v && typeof v === "object") {
      var n = vars && (vars.n !== undefined ? vars.n : vars.count);
      v = v[pluralForm(Number(n))] || v.other || "";
    }
    return fill(v, vars);
  }

  /** A list of paragraphs (a value that's a list), as an array of text. */
  function lines(key, vars) {
    var v = lookup(key);
    if (v === undefined) return [];
    if (!Array.isArray(v)) return [t(key, vars)];
    return v.map(function (line) { return fill(line, vars); });
  }

  /** A number written the way the current language writes it: 1,234.5 or 1 234,5. */
  function number(n, decimals) {
    try {
      return new Intl.NumberFormat(current, { minimumFractionDigits: decimals || 0, maximumFractionDigits: decimals || 0 }).format(n);
    } catch (e) {
      return decimals ? Number(n).toFixed(decimals) : String(Math.round(n));
    }
  }

  function about(code) {
    var meta = (config.strings[code] || {})._language || {};
    return { code: code, name: meta.name || code, dir: meta.dir || (RTL.indexOf(base(code)) >= 0 ? "rtl" : "ltr") };
  }

  /** The game's languages, each with its name in its own language: [{code, name, dir}]. */
  function languages() { return LANGS.map(about); }

  function translatePage(root) {
    root = root || document;
    var els = root.querySelectorAll("[data-t]");
    for (var i = 0; i < els.length; i++) els[i].textContent = t(els[i].getAttribute("data-t"));
    // data-t-attr="placeholder:key,title:key2" for attributes
    var attrs = root.querySelectorAll("[data-t-attr]");
    for (var k = 0; k < attrs.length; k++) {
      attrs[k].getAttribute("data-t-attr").split(",").forEach(function (pair) {
        var p = pair.split(":");
        if (p.length === 2) attrs[k].setAttribute(p[0].trim(), t(p[1].trim()));
      });
    }
  }

  function titleKey() { return (config.package && config.package.title) || "title"; }

  /** Show the page in a language (its words, direction and title). */
  function applyLanguage(code) {
    current = code;
    var html = document.documentElement;
    html.lang = code;
    html.dir = about(code).dir;
    var title = t(titleKey());
    if (title && title !== titleKey()) document.title = title;
    translatePage();
    fillGetSections();
  }

  /** Change the language, and remember the learner's choice (in their save, so it can follow them). */
  // ---------------------------------------------------------- save problem
  // When what the platform kept can't be read (readRecord), the helper doesn't write over it:
  // the game starts with no save, nothing is saved, and the learner decides. A game with an
  // EduGame.on("saveproblem", fn) handler shows its own message; otherwise the helper shows one
  // (Play without saving, or Start over). EduGame.startOver() lets saving begin again, from new.

  var problem = null;        // {kind, text} from readRecord, until the learner starts over

  /** Every write of the record goes through here. While there's a problem, nothing is written. */
  function writeRecord() {
    if (problem) return Promise.resolve(false);
    return backend.write(record);
  }

  function problemError() {
    return new Error(problem.kind === "newer"
      ? "The saved progress is from a newer version of the game, so it isn't replaced."
      : "The saved progress couldn't be read, so it isn't replaced until the learner starts over (EduGame.startOver()).");
  }

  function keepCopy(p) {
    // A copy on this device, so a damaged save can still be looked at.
    try { window.localStorage.setItem("edugame:" + config.id + ":unreadable", p.text); } catch (e) { /* storage blocked */ }
  }

  function startOver() {
    return ready().then(function () {
      if (!problem) return false;
      problem = null;
      record = { _v: VERSION, _lang: record._lang };
      if (info) { info.saveProblem = null; info.save = null; }
      return writeRecord().then(function () { return true; });
    });
  }

  function showSaveProblem() {
    addStyle();
    var stay = make("button", { type: "button", className: "eg-primary", text: t("kit.save_play_without") });
    var kids = [make("h2", { id: "eg-problem-title", text: t("kit.save_problem_title") }),
                make("p", { text: t(problem.kind === "newer" ? "kit.save_newer" : "kit.save_unreadable") })];
    var buttons = [stay];
    var again = null;
    if (problem.kind !== "newer") {
      again = make("button", { type: "button", text: t("kit.save_start_over") });
      buttons.push(again);
    }
    var box = make("div", { className: "eg-overlay eg-problem", role: "alertdialog", "aria-modal": "true",
                            "aria-labelledby": "eg-problem-title" },
                   [make("div", { className: "eg-card" }, kids.concat([make("div", { className: "eg-actions" }, buttons)]))]);
    function close() { if (box.parentNode) box.parentNode.removeChild(box); }
    stay.addEventListener("click", close);
    if (again) again.addEventListener("click", function () { startOver().then(close, close); });
    document.body.appendChild(box);
    stay.focus();
  }

  function setLanguage(code) {
    var found = matchLanguage(code);
    if (!found) return Promise.reject(new Error("This game isn't in " + code + "."));
    applyLanguage(found);
    try { window.localStorage.setItem(LANG_KEY, found); } catch (e) { /* storage blocked */ }
    emit("languagechange", { language: found });
    return ready().then(function () {
      info.language = found;
      record._lang = found;
      return writeRecord();
    });
  }

  function defaultSettings() {
    var out = {};
    (config.settings || []).forEach(function (s) { out[s.key] = s["default"]; });
    return out;
  }

  // -------------------------------------------------------------- scores
  // scoring (from edugame-config.js): {fields: [{key, order, source, total}], rank_by,
  // counts, primary, levels, grade}. See edugame/scoring.py.

  var MAIN = "main";             // the board of a game without levels
  var fields = scoring ? scoring.fields : [];

  function round1(n) { return Math.round(n * 10) / 10; }

  /** A board's kept result as an object {key: value}, from the list that's saved. */
  function fromList(list) {
    if (!Array.isArray(list)) return null;
    var out = {};
    fields.forEach(function (f, i) { out[f.key] = list[i] === undefined ? null : list[i]; });
    return out;
  }

  /** The list that's saved, in fields order. */
  function toList(values) {
    return fields.map(function (f) { var v = values[f.key]; return v === undefined ? null : v; });
  }

  /** Compare two results by rank_by: below 0 if a is better, above 0 if b is. Missing values rank last. */
  function compare(a, b) {
    for (var i = 0; i < scoring.rank_by.length; i++) {
      var key = scoring.rank_by[i];
      var f = fields.filter(function (x) { return x.key === key; })[0];
      var av = a[key], bv = b[key];
      var aMissing = av === null || av === undefined, bMissing = bv === null || bv === undefined;
      if (aMissing || bMissing) {
        if (aMissing !== bMissing) return aMissing ? 1 : -1;
        continue;
      }
      if (av !== bv) return (f.order === "asc" ? av - bv : bv - av) < 0 ? -1 : 1;
    }
    return 0;
  }

  /** Add one finished round to a board's kept result, following scoring.counts. */
  function keep(old, round, plays) {
    var counts = scoring.counts, out = {}, newBest = !old || compare(round, old) < 0;
    fields.forEach(function (f) {
      var o = old ? old[f.key] : null, n = round[f.key];
      if (f.source === "plays") { out[f.key] = plays; return; }
      if (!old) { out[f.key] = n; return; }
      if (counts === "first") out[f.key] = o;
      else if (counts === "latest") out[f.key] = n;
      else if (counts === "best") out[f.key] = newBest ? n : o;
      else {  // total: every round added up, each field by its own rule
        if (n === null || n === undefined) out[f.key] = o;
        else if (o === null || o === undefined) out[f.key] = n;
        else if (f.total === "sum") out[f.key] = round1(o + n);
        else if (f.total === "average") out[f.key] = round1(o + (n - o) / plays);
        else if (f.total === "min") out[f.key] = Math.min(o, n);
        else if (f.total === "max") out[f.key] = Math.max(o, n);
        else if (f.total === "latest") out[f.key] = n;
        else out[f.key] = newBest ? n : o;
      }
    });
    return { values: out, newBest: newBest };
  }

  /** The values a game reported, checked: finish(12) or finish({acc: 97, wpm: 41}). */
  function roundValues(reported, seconds) {
    var values = typeof reported === "number" ? {} : reported;
    if (typeof reported === "number") values[scoring.primary] = reported;
    if (!values || typeof values !== "object") throw new Error("finish() needs a number, or a value for each score.");
    var out = {};
    fields.forEach(function (f) {
      if (f.source === "time") { out[f.key] = round1(seconds); return; }
      if (f.source === "plays") return;
      var v = values[f.key];
      if (v === undefined || v === null) {
        if (scoring.rank_by.indexOf(f.key) >= 0) throw new Error("finish() needs a value for " + f.key + ".");
        out[f.key] = null;
        return;
      }
      if (typeof v !== "number" || !isFinite(v)) throw new Error(f.key + " must be a number.");
      out[f.key] = v;
    });
    return out;
  }

  /** 0-100 for learning systems' gradebooks, from scoring.grade {field, full, zero}; null without one. */
  function percent(values) {
    var g = scoring && scoring.grade;
    if (!g || !values || typeof values[g.field] !== "number") return null;
    var p = (values[g.field] - g.zero) / (g.full - g.zero);
    return Math.round(Math.max(0, Math.min(1, p)) * 100);
  }

  /** Every board's kept result, as objects: {main: {score: 7, time: 41.5, plays: 3}}. */
  function results() {
    var out = {};
    Object.keys(record).forEach(function (k) {
      if (k.charAt(0) !== "_" && Array.isArray(record[k])) out[k] = fromList(record[k]);
    });
    return out;
  }

  function cleanBoard(board) {
    if (board === undefined || board === null || board === "" || board === MAIN) return MAIN;
    board = String(board);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(board)) throw new Error("A board (level) id is letters, digits, '.', '_', ':' or '-'.");
    return board;
  }

  /** What a platform kept, as {record, problem}. problem is null, or {kind, text} when there's
   *  something there the helper can't use: "unreadable" (damaged or cut off: not JSON, or not an
   *  object) or "newer" (from a newer kit). An object without "_v" (from before the kit) is used
   *  as it is, as it always was. Then nothing is written over it until the learner chooses to
   *  start over (see the "save problem" section). Nothing kept is not a problem: a new learner. */
  function readRecord(text) {
    if (text === null || text === undefined || text === "") return { record: { _v: VERSION }, problem: null };
    var data = text;
    if (typeof text === "string") {
      try { data = JSON.parse(text); } catch (e) { data = null; }
    }
    var raw = typeof text === "string" ? text : JSON.stringify(text);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { record: { _v: VERSION }, problem: { kind: "unreadable", text: raw } };
    }
    if (typeof data._v === "number" && data._v > VERSION) return { record: { _v: VERSION }, problem: { kind: "newer", text: raw } };
    return { record: data, problem: null };
  }

  function hasContent(rec) {
    return Object.keys(rec || {}).some(function (k) { return k !== "_v"; });
  }

  /** Kolibri itself (Learn), where scores mustn't be sent (see the top of this file). */
  function inKolibri() {
    // Kolibri gives HTML5 apps a "kolibri" object (its HTML5 API, with getVersion) and serves
    // them from addresses with /zipcontent/ in them.
    function isKolibri(w) {
      try { return !!(w && w.kolibri && typeof w.kolibri.getVersion === "function"); } catch (e) { return false; }
    }
    return isKolibri(window) || isKolibri(window.parent) || /\/zipcontent\//.test(location.pathname);
  }

  // ------------------------------------------------------------ backends
  // Each backend has: name, open() -> Promise of {record, language, player},
  // write(record) -> Promise, and optional complete(), start(), finish(), exit().

  function findScorm() {
    // The SCORM 1.2 API object is on this window or one of its parents.
    var w = window;
    for (var i = 0; i < 10 && w; i++) {
      try { if (w.API && typeof w.API.LMSInitialize === "function") return w.API; } catch (e) { return null; }
      if (w.parent === w) break;
      w = w.parent;
    }
    try { if (window.opener && window.opener.API) return window.opener.API; } catch (e2) { /* other origin */ }
    return null;
  }

  function scormBackend(api) {
    function get(name) { try { return api.LMSGetValue(name) || ""; } catch (e) { return ""; } }
    // Systems answer "true" or true; Kolibri's may answer nothing. Only "false" means no.
    function set(name, value) {
      try { var ok = api.LMSSetValue(name, String(value)); return ok !== false && ok !== "false"; } catch (e) { return false; }
    }
    function commit() { try { api.LMSCommit(""); } catch (e) { /* the system may not need it */ } }
    var finished = false;
    return {
      name: "scorm",
      open: function () {
        try { api.LMSInitialize(""); } catch (e) { /* already started */ }
        // A new resource starts "not attempted" in SCORM 1.2, but Kolibri answers "" (nothing set
        // yet): both mean the learner is starting, so the resource becomes "incomplete".
        var status = get("cmi.core.lesson_status");
        if (!status || status === "not attempted") set("cmi.core.lesson_status", "incomplete");
        // "suspend": the learner will come back, so keep suspend_data for next time. Without it,
        // some systems (Moodle) start a fresh attempt next time, and the save is gone.
        set("cmi.core.exit", "suspend");
        commit();
        var kept = readRecord(get("cmi.suspend_data"));
        return Promise.resolve({
          record: kept.record,
          problem: kept.problem,
          language: get("cmi.student_preference.language"),
          player: { name: get("cmi.core.student_name") }
        });
      },
      write: function (rec) {
        if (finished) return Promise.reject(new Error("The learning system's session has ended (the page is closing): save in EduGame.on(\"leave\")."));
        var ok = set("cmi.suspend_data", JSON.stringify(rec));
        commit();
        return ok ? Promise.resolve() : Promise.reject(new Error("The learning system didn't take the save."));
      },
      // The page is closing (after the game's "leave" handlers): end the SCORM session, which
      // saves for good in most systems.
      leave: function () {
        if (finished) return;
        finished = true;
        set("cmi.core.exit", "suspend");
        commit();
        try { api.LMSFinish(""); } catch (e) { /* closed already */ }
      },
      // "passed", never "completed": Kolibri ignores "completed".
      complete: function () { set("cmi.core.lesson_status", "passed"); commit(); },
      finish: function (round, kept, passed) {
        var p = inKolibri() ? null : percent(kept);
        if (p !== null) {
          set("cmi.core.score.min", 0);
          set("cmi.core.score.max", 100);
          // Keep the best percentage: learning systems grade by score.raw.
          var old = parseFloat(get("cmi.core.score.raw"));
          if (isNaN(old) || p > old) set("cmi.core.score.raw", p);
        }
        if (passed) set("cmi.core.lesson_status", "passed");
        commit();
        return Promise.resolve(null);
      }
    };
  }

  var localAtOpen = null;   // what this browser had kept when the page opened (see watchForLateScorm)

  function localBackend() {
    var key = "edugame:" + config.id;
    return {
      name: "local",
      open: function () {
        var text = null;
        try { text = window.localStorage.getItem(key); } catch (e) { /* storage blocked */ }
        var kept = readRecord(text);
        localAtOpen = readRecord(text).record || {};   // a copy: the game changes the record it gets
        return Promise.resolve({ record: kept.record, problem: kept.problem, language: null, player: null });
      },
      write: function (rec) {
        try { window.localStorage.setItem(key, JSON.stringify(rec)); return Promise.resolve(); } catch (e) {
          return Promise.reject(new Error("This browser won't keep the save (private browsing?)."));
        }
      }
    };
  }

  /** The Kolibri Games plugin serves games under .../play/<token>/ and its SDK at __kolibri_games__/sdk.js. */
  function looksLikeKolibriGames() {
    return window.parent !== window && /\/play\/[A-Za-z0-9_\-:.]+\//.test(location.pathname);
  }

  function loadScript(src, ms) {
    return new Promise(function (resolve) {
      var s = document.createElement("script");
      var timer = setTimeout(function () { resolve(false); }, ms);
      s.onload = function () { clearTimeout(timer); resolve(true); };
      s.onerror = function () { clearTimeout(timer); resolve(false); };
      s.src = src;
      document.head.appendChild(s);
    });
  }

  function kolibriGamesBackend(KG) {
    var hello = null;
    return {
      name: "kolibri-games",
      open: function () {
        return KG.ready().then(function (h) {
          hello = h;
          return KG.getState();
        }).then(function (state) {
          // The plugin keeps the scores itself; its summary says which results count.
          var kept = readRecord(state && typeof state === "object" ? state : null);
          var rec = kept.record;
          var summary = hello.summary || {};
          var boards = summary.boards || {};
          if (summary.counted) boards[MAIN] = summary.counted;
          Object.keys(boards).forEach(function (b) {
            if (boards[b] && boards[b].values) rec[b] = toList(boards[b].values);
          });
          return { record: rec, problem: kept.problem, language: hello.language, player: hello.player, settings: hello.settings,
                   rules: hello.rules, challenge: hello.challenge };
        });
      },
      write: function (rec) {
        // The plugin keeps the scores itself; it gets the game's save and the learner's choices.
        return KG.setState({ _v: VERSION, _save: rec._save, _lang: rec._lang, _options: rec._options });
      },
      start: function (board, resume) {
        return KG.start({ resume: !!resume, board: board === MAIN ? "" : board });
      },
      abandon: function () { return KG.abandon(); },
      finish: function (round, kept, passed) {
        var values = {};
        fields.forEach(function (f) { if (f.source === "game") values[f.key] = round[f.key]; });
        if (!passed) {
          // Not a result: keep the moves for coaches, and end the attempt without a score.
          return KG.move("not_passed", values).then(function () { return KG.abandon(); }).then(function () { return null; });
        }
        return KG.finish({ values: values });
      },
      move: function (type, data) { return KG.move(type, data); },
      scoreboard: function (board) { return KG.scoreboard({ board: board === MAIN ? "" : board }); },
      on: function (name, fn) { KG.on(name, fn); },
      exit: function () { KG.exit(); }
    };
  }

  /** Sugarizer, when the activity includes sugar-web (see docs/SUGARIZER.md). */
  function sugarizerBackend(requirejs) {
    var activity = null;
    return {
      name: "sugarizer",
      open: function () {
        return new Promise(function (resolve, reject) {
          requirejs(["sugar-web/activity/activity", "sugar-web/env"], function (act, env) {
            activity = act;
            activity.setup();
            env.getEnvironment(function (err, environment) {
              var user = (environment && environment.user) || {};
              var base = { record: { _v: VERSION }, language: user.language, player: { name: user.name } };
              if (err || !environment.objectId) return resolve(base);
              activity.getDatastoreObject().loadAsText(function (e2, metadata, text) {
                var kept = readRecord(e2 ? null : text);
                base.record = kept.record;
                base.problem = kept.problem;
                resolve(base);
              });
            });
          }, reject);
        });
      },
      write: function (rec) {
        return new Promise(function (resolve, reject) {
          var obj = activity.getDatastoreObject();
          obj.setDataAsText(JSON.stringify(rec));
          obj.save(function (err) { return err ? reject(err) : resolve(); });
        });
      },
      exit: function () { activity.close(); }
    };
  }

  function pickBackend() {
    if (looksLikeKolibriGames()) {
      return loadScript("__kolibri_games__/sdk.js", 4000).then(function (ok) {
        return ok && window.KolibriGames ? kolibriGamesBackend(window.KolibriGames) : pickOther();
      });
    }
    return pickOther();
  }

  /** Resolves with the SCORM API once it's there, or null after `ms`. */
  function waitForScorm(ms) {
    return new Promise(function (resolve) {
      var api = findScorm(), waited = 0;
      if (api || ms <= 0) return resolve(api);
      var timer = setInterval(function () {
        api = findScorm();
        waited += 100;
        if (api || waited >= ms) { clearInterval(timer); resolve(api); }
      }, 100);
    });
  }

  var inFrame = window.parent !== window;

  function pickOther() {
    // Inside a frame (Kolibri, Moodle), wait a moment for the SCORM connection.
    return waitForScorm(inFrame ? 1500 : 0).then(function (api) {
      if (api) return scormBackend(api);
      if (typeof window.requirejs === "function" && config.sugarizer) return sugarizerBackend(window.requirejs);
      return localBackend();
    });
  }

  /** Saving in the browser inside a frame: if a SCORM connection turns up later, move there. */
  function watchForLateScorm() {
    if (!inFrame || backend.name !== "local") return;
    waitForScorm(10000).then(function (api) {
      if (!api || backend.name !== "local") return;
      var late = scormBackend(api);
      late.open().then(function (opened) {
        backend = late;
        info.platform = late.name;
        if (hasContent(opened.record)) { record = opened.record; return; }  // the learner's record wins
        // The learner has nothing saved in the learning system yet. What this browser kept from
        // before may be another learner's (a shared computer), so only what changed since the
        // page opened goes across: the learner's own play while the connection was late.
        var mine = { _v: VERSION }, before = localAtOpen || {};
        Object.keys(record).forEach(function (k) {
          if (k !== "_v" && JSON.stringify(record[k]) !== JSON.stringify(before[k])) mine[k] = record[k];
        });
        record = mine;
        if (hasContent(record)) return late.write(record);
      });
    });
  }

  // ---------------------------------------------------------- leaving
  // When the page closes (pagehide), the helper first tells the game ("leave"), so its last
  // EduGame.save() reaches the platform, and only then lets the platform finish (SCORM:
  // LMSFinish, after which learning systems refuse saves). Saves made once the helper is
  // ready are written at once (see save()), so a save in a "leave" handler arrives in time.
  // Except in Kolibri Learn: it stops listening before it closes the game's page, so games
  // must save as the learner plays, not only here.

  var left = false;
  function leaving() {
    if (left || !backend) return;
    left = true;
    emit("leave");
    if (backend.leave) backend.leave();
  }

  // -------------------------------------------------------------- events
  // EduGame.on(name, fn): "languagechange", "themechange", "optionchange", "leave" from
  // the helper; anything else (like "timeup") comes from the platform.

  var handlers = {};
  var OWN_EVENTS = ["languagechange", "themechange", "optionchange", "leave", "saveproblem"];

  function emit(name, detail) {
    (handlers[name] || []).forEach(function (fn) { try { fn(detail); } catch (e) { console.error(e); } });
    announce(name, detail);
  }

  // --------------------------------------------------------------- theme
  // Light, dark or auto (follow the device). Kept on this device, not with the
  // learner: someone may want dark on their phone and light on a classroom screen.
  // The page gets data-theme="light" or "dark" on <html>; style both with CSS variables.

  var OPTIONS = config.options || {};

  // ---------------------------------------------------------------- a site
  // On a site made by "edugame pages" for a game with a menu, each page is one package
  // (or the menu) in one language. config.site says where the other pages are.
  var SITE = config.site || null;

  /** Go to another page of the site. In the one-page standalone copy, pages are #addresses. */
  function goTo(url) {
    if (SITE && SITE.mode === "hash" && url.charAt(0) === "#") {
      if (location.hash === url) location.reload();
      else location.hash = url;   // the hashchange below loads it
    } else {
      location.href = url;
    }
  }

  if (SITE && SITE.mode === "hash") window.addEventListener("hashchange", function () { location.reload(); });

  /** "Use it in your school": the helper fills any element with data-eg="get" on a site's pages (a menu), in the
   *  current language: where to download the game (the latest release, as site.links.release), what the zips work
   *  in, the standalone copy (site.links.standalone) and the game's code (site.links.code). Words: kit.get_*, which a
   *  game's lang/ files can replace. Without a release link (no --repo), the element is hidden. */
  function fillGetSections() {
    var boxes = document.querySelectorAll("[data-eg=get]");
    if (!boxes.length) return;
    var links = (SITE && SITE.links) || {}, game = t("title");
    function linked(key, url, vars) {
      var p = document.createElement("p"), parts = t(key, vars).split("{link}");
      p.appendChild(document.createTextNode(parts[0]));
      if (parts.length > 1) {
        var a = make("a", { href: url, text: t(key + "_link", { game: game }) });
        a.target = "_blank"; a.rel = "noopener";
        p.appendChild(a);
        p.appendChild(document.createTextNode(parts[1]));
      }
      return p;
    }
    for (var i = 0; i < boxes.length; i++) {
      var box = boxes[i];
      while (box.firstChild) box.removeChild(box.firstChild);
      box.hidden = !links.release;
      if (!links.release) continue;
      box.appendChild(make("h2", { text: t("kit.get_title") }));
      box.appendChild(linked("kit.get_download", links.release, { game: game }));
      var ul = document.createElement("ul");
      ["kit.get_kolibri", "kit.get_scorm", "kit.get_rachel"].forEach(function (key) {
        var bits = t(key).split("**"), li = document.createElement("li");
        if (bits.length >= 3) {
          li.appendChild(document.createTextNode(bits[0]));
          li.appendChild(make("b", { text: bits[1] }));
          li.appendChild(document.createTextNode(bits.slice(2).join("")));
        } else li.appendChild(document.createTextNode(t(key)));
        ul.appendChild(li);
      });
      box.appendChild(ul);
      if (links.standalone) box.appendChild(make("p", { text: t("kit.get_standalone", { file: links.standalone }) }));
      if (links.code) box.appendChild(linked("kit.get_code", links.code, { game: game }));
    }
  }

  /** On a site, a package is "done" once the game calls complete() on its page (kept in the shared save). */
  function markDone() {
    if (!SITE || !SITE.package) return;
    ready().then(function () {
      record._done = record._done || {};
      if (record._done[SITE.package]) return;
      record._done[SITE.package] = 1;
      return writeRecord();
    });
  }
  function siteInfo() {
    if (!SITE) return null;
    var done = (record && record._done) || {};
    SITE.packages.forEach(function (p) { p.done = !!done[p.id]; });
    return SITE;
  }

  /** Options' language on a site: remember the choice, then go to that language's page. */
  function goToLanguage(code) {
    var to = null;
    SITE.languages.forEach(function (l) { if (l.code === code) to = l; });
    if (!to) return;
    try { window.localStorage.setItem(LANG_KEY, code); } catch (e) { /* storage blocked */ }
    var go = function () { goTo(to.url); };
    ready().then(function () { record._lang = code; return writeRecord(); }).then(go, go);
  }
  var THEME_KEY = "edugame:" + config.id + ":theme";
  var THEMES = ["light", "dark", "auto"];
  var darkQuery = null;
  try { darkQuery = window.matchMedia("(prefers-color-scheme: dark)"); } catch (e) { /* old browser */ }

  function theme() {
    var saved = null;
    try { saved = window.localStorage.getItem(THEME_KEY); } catch (e) { /* storage blocked */ }
    if (THEMES.indexOf(saved) >= 0) return saved;
    return THEMES.indexOf(OPTIONS.theme) >= 0 ? OPTIONS.theme : "auto";
  }

  function applyTheme(choice) {
    var dark = choice === "dark" || (choice === "auto" && darkQuery && darkQuery.matches);
    document.documentElement.setAttribute("data-theme", dark ? "dark" : "light");
  }

  function setTheme(choice, remember) {
    if (THEMES.indexOf(choice) < 0) return;
    applyTheme(choice);
    if (remember !== false) {
      try { window.localStorage.setItem(THEME_KEY, choice); } catch (e) { /* storage blocked */ }
    }
    emit("themechange", { theme: choice });
  }

  applyTheme(theme());   // as early as possible, so the page doesn't flash the wrong theme
  if (darkQuery) {
    var follow = function () { if (theme() === "auto") applyTheme("auto"); };
    if (darkQuery.addEventListener) darkQuery.addEventListener("change", follow);
    else if (darkQuery.addListener) darkQuery.addListener(follow);
  }

  // -------------------------------------------------------- game options
  // A game can add its own choices to the Options panel:
  //   EduGame.addOption({key: "skin", label: "options.skin", default: "medium",
  //                      choices: [{value: "light", label: "skin.light", color: "#f3d2b9"}, ...],
  //                      keep: "device"})      // or "learner": in their save, so it follows them
  // EduGame.option("skin") reads it; "optionchange" tells the game it changed.

  var gameOptions = [];

  function optionKey(o) { return "edugame:" + config.id + ":option:" + o.key; }

  function option(key) {
    var o = gameOptions.filter(function (x) { return x.key === key; })[0];
    if (!o) return undefined;
    var v;
    if (o.keep === "learner") v = (record._options || {})[key];
    else { try { v = window.localStorage.getItem(optionKey(o)); } catch (e) { /* storage blocked */ } }
    var ok = o.choices.some(function (c) { return String(c.value) === String(v); });
    return ok ? o.choices.filter(function (c) { return String(c.value) === String(v); })[0].value : o["default"];
  }

  function setOption(key, value, remember) {
    var o = gameOptions.filter(function (x) { return x.key === key; })[0];
    if (!o) return;
    if (remember !== false) {
      if (o.keep === "learner") {
        record._options = record._options || {};
        record._options[key] = value;
        if (backend) writeRecord();
      } else {
        try { window.localStorage.setItem(optionKey(o), String(value)); } catch (e) { /* storage blocked */ }
      }
    }
    emit("optionchange", { key: key, value: value });
  }

  function addOption(o) {
    if (!o || !o.key || !Array.isArray(o.choices) || !o.choices.length) throw new Error("addOption() needs a key and choices.");
    gameOptions = gameOptions.filter(function (x) { return x.key !== o.key; }).concat([{
      key: o.key, label: o.label || o.key, choices: o.choices, keep: o.keep === "learner" ? "learner" : "device",
      "default": o["default"] !== undefined ? o["default"] : o.choices[0].value
    }]);
  }

  // Help that steps back as the learner learns: an option with three choices, kept with the learner.
  //   EduGame.addHelpOption();                      // "Help: Until I know it / Always / Never" in Options
  //   if (EduGame.helpOn(bestRight >= 9)) ...        // show the game's hints (true while not known yet)
  // "auto" (until I know it) is the default: helpOn(known) is then true until known is. A game can name its own
  // key and label: addHelpOption({key: "clockHelp", label: "option.clock_help"}).
  function addHelpOption(o) {
    o = o || {};
    addOption({
      key: o.key || "help", label: o.label || "kit.help", keep: "learner", "default": "auto",
      choices: [{ value: "auto", label: o.auto || "kit.help_auto" }, { value: "on", label: o.on || "kit.help_on" },
                { value: "off", label: o.off || "kit.help_off" }]
    });
  }

  function helpOn(known, key) {
    var choice = option(key || "help");
    if (choice === "on") return true;
    if (choice === "off") return false;
    return !known;
  }

  // ------------------------------------------------ the Options button and panel
  // By default the kit puts a header at the top of the page: the game's title, and
  // an Options button beside it. "options": {"header": false} in edugame.json leaves
  // it out; then any element with data-edugame-options opens the panel, and so does
  // EduGame.openOptions(). On the Kolibri Games games page, which shows the title
  // already, the header has only the button.
  // The panel lays over the page: Appearance, Language, and the game's own options.
  // Appearance and the game's options change as they're clicked; the language changes
  // on Apply. Back (or Escape) puts back what was there before.

  var STYLE = [
    ".eg-header{display:flex;align-items:center;justify-content:space-between;gap:.5rem 1rem;flex-wrap:wrap;",
    "padding:.5rem 1rem;border-bottom:1px solid var(--eg-line,rgba(127,127,127,.3))}",
    ".eg-header .eg-title{margin:0;font-size:1.25rem;line-height:1.3;font-weight:700}",
    ".eg-header.eg-no-title{justify-content:flex-end;border-bottom:0;padding-bottom:0}",
    ".eg-header.eg-no-title .eg-title{display:none}",
    ".eg-header .eg-buttons{display:flex;gap:.5rem;align-items:center}",
    ".eg-options-button,.eg-keys-button,.eg-menu-link{font:inherit;cursor:pointer;padding:.35rem .9rem;border-radius:8px;",
    "border:2px solid var(--eg-accent);background:transparent;color:inherit}",
    ".eg-menu-link{text-decoration:none;display:inline-block}",
    ".eg-menu-link:before{content:'\\2039\\00a0'}",
    ".eg-header .eg-menu-link+.eg-title{flex:1}",
    ".eg-menu-link:focus-visible{outline:3px solid var(--eg-accent);outline-offset:2px}",
    ".eg-keys-button{min-width:2.4em;padding:.35rem .6rem;font-weight:700}",
    ".eg-card input:focus-visible{outline:3px solid var(--eg-accent);outline-offset:2px}",
    // hover and the keyboard look the same: filled with the accent colour
    ".eg-options-button:hover,.eg-options-button:focus-visible,.eg-keys-button:hover,.eg-keys-button:focus-visible,",
    ".eg-menu-link:hover,.eg-menu-link:focus-visible,.eg-actions button:hover,.eg-actions button:focus-visible,",
    ".eg-keys-close:hover,.eg-keys-close:focus-visible{background:var(--eg-accent);color:#fff;outline:none}",
    ".eg-overlay{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:flex-start;justify-content:center;",
    "padding:5vh 16px;background:rgba(0,0,0,.45);overflow:auto}",
    ".eg-card{width:100%;max-width:28rem;padding:1rem 1.25rem;border-radius:12px;background:var(--eg-panel,#fff);",
    "color:var(--eg-text,#1d232b);box-shadow:0 10px 40px rgba(0,0,0,.35);font:16px/1.45 system-ui,sans-serif}",
    "[data-theme=dark] .eg-card{background:var(--eg-panel-dark,#20252c);color:var(--eg-text-dark,#e9edf1)}",
    ".eg-card h2{margin:.2rem 0 .6rem;font-size:1.3rem}",
    ".eg-card fieldset{border:2px solid rgba(127,127,127,.35);border-radius:8px;margin:.6rem 0;padding:.4rem .9rem .7rem}",
    ".eg-card legend{padding:0 .35rem;font-weight:700}",
    ".eg-card label{display:block;padding:.25rem 0;cursor:pointer}",
    ".eg-card small{opacity:.75}",
    ".eg-swatch{display:inline-block;width:1.1em;height:1.1em;margin-right:.4em;vertical-align:-.2em;border-radius:50%;border:2px solid rgba(127,127,127,.6)}",
    ".eg-actions{display:flex;gap:.6rem;justify-content:flex-end;margin-top:.8rem;flex-wrap:wrap}",
    ".eg-actions button{font:inherit;cursor:pointer;padding:.45rem 1.1rem;border-radius:8px;",
    "border:2px solid var(--eg-accent);background:transparent;color:inherit}",
    ".eg-actions .eg-primary{background:var(--eg-accent);color:#fff}",
    ".eg-actions .eg-primary:hover,.eg-actions .eg-primary:focus-visible{filter:brightness(.8)}",
    ".eg-card label{border-radius:6px;padding-left:.35rem;padding-right:.35rem}",
    ".eg-card label:hover,.eg-card label:focus-within{background:rgba(127,127,127,.18)}",
    ".eg-overlay[hidden]{display:none}",
    // the list of keys (EduGame.addKeys)
    ".eg-keys .eg-card{position:relative;max-width:34rem}",
    ".eg-keys h2{margin-right:2.5rem}",
    ".eg-keys-close{position:absolute;top:.6rem;right:.6rem;width:2em;font:inherit;font-size:1.1rem;line-height:1;cursor:pointer;",
    "padding:.2rem 0;border-radius:6px;border:2px solid var(--eg-accent);background:transparent;color:inherit}",
    "[dir=rtl] .eg-keys-close{right:auto;left:.6rem}",
    ".eg-keys dl{display:grid;grid-template-columns:auto 1fr;gap:.35rem 1rem;margin:0}",
    ".eg-keys dt{font-weight:700;white-space:nowrap}",
    ".eg-keys dd{margin:0}",
    ".eg-keys .eg-keys-part{grid-column:1/-1;font-size:1.05rem;margin-top:.6rem}",
    ".eg-keys .eg-keys-part:first-child{margin-top:0}",
    ".eg-key-hint{position:fixed;left:50%;bottom:12px;transform:translateX(-50%);z-index:2147482000;width:max-content;",
    "max-width:calc(100vw - 24px);white-space:pre-wrap;text-align:center;padding:.4rem .9rem;border-radius:8px;",
    "background:#000;color:#fff;font:15px/1.4 system-ui,sans-serif;pointer-events:none}",
    "[data-theme=dark] .eg-key-hint{background:#fff;color:#000}",
    // Colour starting points (docs/ACCESSIBILITY.md): Okabe-Ito answer colours, a pointing outline that shows on any
    // colour, text only screen readers read, and a flash that stops when the device asks for less motion
    ":root{--eg-good:#009E73;--eg-retry:#F0E442;--eg-bad:#D55E00;--eg-point:#fff;--eg-point-edge:#000}",
    "[data-theme=dark]{--eg-point:#000;--eg-point-edge:#fff}",
    ".eg-point{box-shadow:0 0 0 1.5px var(--eg-point-edge),0 0 0 4.5px var(--eg-point),0 0 0 6px var(--eg-point-edge)}",
    ".eg-point-edge,.eg-point-band{fill:none;pointer-events:none;vector-effect:non-scaling-stroke;stroke-linejoin:round}",
    ".eg-point-edge{stroke:var(--eg-point-edge);stroke-width:6px}",
    ".eg-point-band{stroke:var(--eg-point);stroke-width:3px}",
    ".eg-sr-only{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}",
    "@keyframes eg-flash{to{opacity:.35}}",
    ".eg-flash{animation:eg-flash .8s ease-in-out infinite alternate}",
    "@media (prefers-reduced-motion:reduce){.eg-flash{animation:none}}"
  ].join("");

  function addStyle() {
    if (document.getElementById("edugame-style")) return;
    var st = document.createElement("style");
    st.id = "edugame-style";
    st.textContent = ":root{--eg-accent:" + (config.color || "#3b6e8f") + "}" + STYLE;
    (document.head || document.documentElement).appendChild(st);
  }

  function make(tag, attrs, kids) {
    var el = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") el.textContent = attrs[k];
      else if (k === "className") el.className = attrs[k];
      else el.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (kid) { if (kid) el.appendChild(kid); });
    return el;
  }

  function addHeader() {
    addStyle();
    if (OPTIONS.header === false || document.querySelector(".eg-header")) return;
    var menu = SITE && SITE.package ? make("a", { className: "eg-menu-link", href: SITE.home, "data-t": "kit.menu", text: t("kit.menu") }) : null;
    var header = make("header", { className: "eg-header" + (looksLikeKolibriGames() ? " eg-no-title" : "") }, [
      menu,
      make("h1", { className: "eg-title", "data-t": titleKey(), text: t(titleKey()) }),
      make("div", { className: "eg-buttons" }, [
        make("button", { type: "button", className: "eg-options-button", "data-edugame-options": "", "data-t": "kit.options", text: t("kit.options") })
      ])
    ]);
    document.body.insertBefore(header, document.body.firstChild);
    if (keyParts.length) addKeysButton();
  }

  document.addEventListener("click", function (e) {
    var el = e.target;
    while (el && el !== document) {
      if (el.hasAttribute && el.hasAttribute("data-edugame-options")) { e.preventDefault(); openOptions(); return; }
      el = el.parentNode;
    }
  });

  var panel = null;

  function radios(name, items, chosen, onPick) {
    return items.map(function (item) {
      var input = make("input", { type: "radio", name: name, value: String(item.value) });
      input.checked = String(item.value) === String(chosen);
      input.addEventListener("change", function () { if (input.checked) onPick(item.value); });
      var kids = [input, document.createTextNode(" ")];
      if (item.swatch) {   // a colour to show beside the name (a game option's choice can have one)
        var dot = make("span", { className: "eg-swatch" });
        dot.style.background = item.swatch;
        kids.push(dot);
      }
      kids.push(document.createTextNode(item.label));
      if (item.hint) kids.push(document.createTextNode(" "), make("small", { text: item.hint }));
      return make("label", {}, kids);
    });
  }

  function openOptions() {
    if (panel) return;
    addStyle();
    var opener = document.activeElement;
    var before = { theme: theme(), language: current, options: {} };
    gameOptions.forEach(function (o) { before.options[o.key] = option(o.key); });
    var picked = { language: current };

    var appearance = make("fieldset", {}, [make("legend", { text: t("kit.appearance") })].concat(radios("eg-theme", [
      { value: "light", label: t("kit.theme_light") },
      { value: "dark", label: t("kit.theme_dark") },
      { value: "auto", label: t("kit.theme_auto"), hint: t("kit.theme_auto_hint") }
    ], before.theme, function (v) { setTheme(v, false); picked.theme = v; })));

    var langs = SITE ? SITE.languages.map(function (l) { return { code: l.code, name: l.name, dir: about(l.code).dir }; }) : languages();
    if (SITE) picked.language = before.language = SITE.language;
    var language = make("fieldset", {}, [make("legend", { text: t("kit.language") })].concat(langs.length > 1
      ? radios("eg-language", langs.map(function (l) { return { value: l.code, label: l.name }; }), picked.language,
               function (v) { picked.language = v; })
      : [make("p", { text: about(current).name })]));
    langs.forEach(function (l, i) {   // each language name is written in that language
      var label = language.querySelectorAll("label")[i];
      if (label) { label.setAttribute("lang", l.code); label.setAttribute("dir", l.dir); }
    });

    var own = gameOptions.map(function (o) {
      return make("fieldset", {}, [make("legend", { text: t(o.label) })].concat(radios("eg-opt-" + o.key,
        o.choices.map(function (c) { return { value: c.value, label: t(c.label), swatch: c.color }; }), before.options[o.key],
        function (v) { setOption(o.key, v, false); picked["opt:" + o.key] = v; })));
    });

    var apply = make("button", { type: "button", className: "eg-primary", text: t("kit.apply") });
    var back = make("button", { type: "button", text: t("kit.back") });
    var card = make("div", { className: "eg-card" }, [
      make("h2", { id: "eg-options-title", text: t("kit.options_title") }), appearance, language
    ].concat(own).concat([make("div", { className: "eg-actions" }, [apply, back])]));
    panel = make("div", { className: "eg-overlay", role: "dialog", "aria-modal": "true", "aria-labelledby": "eg-options-title" }, [card]);

    function close() {
      document.removeEventListener("keydown", onKey, true);
      if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
      panel = null;
      if (opener && opener.focus) opener.focus();
    }
    function cancel() {   // put back what was there before
      setTheme(before.theme, false);
      gameOptions.forEach(function (o) { if (option(o.key) !== before.options[o.key] || picked["opt:" + o.key] !== undefined) setOption(o.key, before.options[o.key], false); });
      close();
    }
    function onKey(e) {
      if (e.key === "Escape") { e.preventDefault(); cancel(); return; }
      // Enter on a choice applies, as in most dialogs (on a button, Enter presses that button as usual)
      if (e.key === "Enter" && !e.isComposing && e.target && e.target.type === "radio" && card.contains(e.target)) {
        e.preventDefault(); apply.click(); return;
      }
      if (e.key !== "Tab") return;
      // Keep the keyboard inside the panel while it's open.
      // Tab stops: each group's chosen radio button (or its first), then the buttons.
      var focusable = Array.prototype.filter.call(card.querySelectorAll("input, button"), function (el) {
        if (el.type !== "radio") return true;
        var group = card.querySelectorAll("input[name='" + el.name + "']");
        var chosen = card.querySelector("input[name='" + el.name + "']:checked");
        return chosen ? el === chosen : el === group[0];
      });
      if (!focusable.length) return;
      var first = focusable[0], last = focusable[focusable.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
    apply.addEventListener("click", function () {
      if (picked.theme) setTheme(picked.theme);
      gameOptions.forEach(function (o) { if (picked["opt:" + o.key] !== undefined) setOption(o.key, picked["opt:" + o.key]); });
      var changed = picked.language !== before.language;
      close();
      if (changed && SITE) goToLanguage(picked.language);
      else if (changed) setLanguage(picked.language);
    });
    back.addEventListener("click", cancel);
    panel.addEventListener("click", function (e) { if (e.target === panel) cancel(); });
    document.addEventListener("keydown", onKey, true);
    document.body.appendChild(panel);
    var firstChoice = card.querySelector("input:checked") || apply;
    firstChoice.focus();
  }

  // ------------------------------------------------------------- content
  // Content that's too big to load all at once (maps, lessons, word lists) lives
  // in JSON files in the folders edugame.json lists under "content". The build
  // turns each into a small script (file.json.js), so it also loads straight
  // from a folder:
  //   EduGame.load("words/fr.json")              one file, or null if it isn't there
  //   EduGame.loadLanguage("maps/us/lang")       maps/us/lang/<language>.json for the current
  //                                              language, with the default language filling gaps
  //   EduGame.loadLanguage("lessons/01", {merge: false})
  //                                              the nearest file only: fr-CA, then fr, then the default

  var contentCache = {};
  var contentWaiting = {};

  function contentLoaded(path, data) {
    contentCache[path] = data;
    (contentWaiting[path] || []).forEach(function (fn) { fn(data); });
    delete contentWaiting[path];
  }

  function load(path) {
    if (contentCache.hasOwnProperty(path)) return Promise.resolve(contentCache[path]);
    // The build lists the content files it put in; anything else isn't there (no need to ask, and see an error).
    if (Array.isArray(config.content) && config.content.indexOf(path) < 0) return Promise.resolve(null);
    return new Promise(function (resolve) {
      if (contentWaiting[path]) { contentWaiting[path].push(resolve); return; }
      contentWaiting[path] = [resolve];
      var s = document.createElement("script");
      s.src = path + ".js";
      s.onerror = function () { contentLoaded(path, null); };
      s.onload = function () { if (!contentCache.hasOwnProperty(path)) contentLoaded(path, null); };
      document.head.appendChild(s);
    });
  }

  function merged(a, b) {
    if (!b || typeof b !== "object" || Array.isArray(b) || !a || typeof a !== "object" || Array.isArray(a)) return b;
    var out = {};
    Object.keys(a).forEach(function (k) { out[k] = a[k]; });
    Object.keys(b).forEach(function (k) { out[k] = k in out ? merged(out[k], b[k]) : b[k]; });
    return out;
  }

  function loadLanguage(dir, opts) {
    opts = opts || {};
    var code = opts.language || current;
    var codes = chain(code).reverse();   // the default first, the closest last
    return Promise.all(codes.map(function (c) { return load(dir + "/" + c + ".json"); })).then(function (files) {
      if (opts.merge === false) {
        for (var i = files.length - 1; i >= 0; i--) if (files[i]) return files[i];
        return null;
      }
      return files.reduce(function (acc, f) { return f ? (acc ? merged(acc, f) : f) : acc; }, null);
    });
  }

  // ------------------------------------------------------------- the API

  function ready() {
    if (readyPromise) return readyPromise;
    readyPromise = pickBackend().then(function (b) {
      backend = b;
      return b.open().catch(function (err) {
        // A platform that fails to open shouldn't stop the game: save in this browser instead.
        console.warn("EduGame: " + b.name + " didn't open, saving in this browser.", err);
        backend = localBackend();
        return backend.open();
      });
    }).then(function (opened) {
      record = opened.record || { _v: VERSION };
      problem = opened.problem || null;
      if (problem) keepCopy(problem);
      var language = chooseLanguage(opened.language);
      applyLanguage(language);
      info = {
        save: record._save === undefined ? null : record._save,
        settings: opened.settings || defaultSettings(),
        language: language,
        languages: languages(),
        theme: theme(),
        platform: backend.name,
        player: opened.player || null,
        canExit: !!backend.exit,   // show a "back" button only when the platform has somewhere to go
        rules: opened.rules || null,
        challenge: opened.challenge || null,
        saveProblem: problem ? problem.kind : null   // "unreadable" or "newer": see startOver()
      };
      updateInfo();
      watchForLateScorm();
      window.addEventListener("pagehide", leaving);
      if (problem) {
        // After the game's ready() handlers have run (they may add on("saveproblem")).
        setTimeout(function () {
          if (!problem) return;
          if ((handlers.saveproblem || []).length) emit("saveproblem", { kind: problem.kind });
          else if (document.body) showSaveProblem();
        }, 0);
      }
      return info;
    });
    return readyPromise;
  }

  function save(data) {
    var text = JSON.stringify(data === undefined ? null : data);
    function write() {
      // The plugin keeps up to 64 KB; everywhere else the SCORM 1.2 limit applies, so games
      // behave the same on every platform.
      if (backend.name !== "kolibri-games" && text.length > MAX_SAVE) {
        throw new Error("The save is too big (" + text.length + " characters; at most " + MAX_SAVE + ").");
      }
      if (problem) {
        // Not an error the game must handle: it resolves false, and says why once.
        if (!problem.warned) { problem.warned = true; console.warn("EduGame: " + problemError().message); }
        return Promise.resolve(false);
      }
      record._save = data;
      return writeRecord();
    }
    // Once the helper is ready, write at once rather than a moment later (after a Promise step):
    // a save made as the page closes then still reaches the platform before it finishes.
    if (info) {
      try { return write(); } catch (e) { return Promise.reject(e); }
    }
    return ready().then(write);
  }

  /** info.results (every board), and best, bestSeconds and plays (the main board), for games with one score. */
  function updateInfo() {
    if (!info) return;
    info.results = scoring ? results() : {};
    var main = info.results[MAIN] || {};
    var timeField = fields.filter(function (f) { return f.source === "time"; })[0];
    var playsField = fields.filter(function (f) { return f.source === "plays"; })[0];
    info.best = scoring && main[scoring.primary] !== undefined ? main[scoring.primary] : null;
    info.bestSeconds = timeField && main[timeField.key] !== undefined ? main[timeField.key] : null;
    info.plays = playsField && main[playsField.key] ? main[playsField.key] : 0;
  }

  var round = null;  // {board, startedAt} between start() and finish()

  /** Tell the page what happened ("edugame:start", "edugame:finish", "edugame:complete").
   *  Nothing in a game zip listens; a GitHub Pages site built with "edugame pages" counts them. */
  function announce(name, detail) {
    try { document.dispatchEvent(new CustomEvent("edugame:" + name, { detail: detail || {} })); } catch (e) { /* old browser */ }
  }

  /** A round begins. opts.board: the level. opts.resume: on the Kolibri Games games page,
   *  carry on an attempt the learner left unfinished (the result says resumed: true). */
  function start(opts) {
    opts = opts || {};
    return ready().then(function () {
      var board = cleanBoard(opts.board);
      round = { board: board, startedAt: now() };
      announce("start", { board: board });
      return backend.start ? backend.start(board, opts.resume) : null;
    });
  }

  /** The round ends without a result (the learner gave up, or it wasn't a real round). */
  function abandon() {
    return ready().then(function () {
      round = null;
      return backend.abandon ? backend.abandon() : null;
    });
  }

  function finish(reported, opts) {
    if (!scoring) return Promise.reject(new Error("Saved Games have no scores: use EduGame.save()."));
    opts = opts || {};
    return ready().then(function () {
      var board = cleanBoard(opts.board !== undefined ? opts.board : round && round.board);
      var seconds = round ? (now() - round.startedAt) / 1000 : 0;
      round = null;
      var values = roundValues(reported, seconds);
      var passed = opts.passed !== false;
      var old = fromList(record[board]);
      var playsField = fields.filter(function (f) { return f.source === "plays"; })[0];
      var plays = ((old && playsField && old[playsField.key]) || 0) + 1;
      var kept = old, newBest = false;
      if (passed) {
        var k = keep(old, values, plays);
        kept = k.values;
        newBest = k.newBest;
      } else if (old && playsField) {
        kept = {};
        Object.keys(old).forEach(function (k) { kept[k] = old[k]; });
        kept[playsField.key] = plays;
      }
      if (kept) record[board] = toList(kept);
      var platform = backend.finish ? backend.finish(values, kept, passed) : Promise.resolve(null);
      // The plugin keeps scores itself; everywhere else they're kept in the record.
      var saved = backend.name === "kolibri-games" ? Promise.resolve() : writeRecord();
      announce("finish", { board: board, passed: passed });
      return Promise.all([platform, saved]).then(function (out) {
        updateInfo();
        return {
          score: values[scoring.primary],
          values: values,
          seconds: seconds,
          board: board,
          passed: passed,
          kept: kept,
          best: kept ? kept[scoring.primary] : null,
          newBest: newBest,
          platform: out[0]
        };
      });
    });
  }

  function move(type, data) {
    return ready().then(function () { return backend.move ? backend.move(type, data) : null; });
  }

  function scoreboard(opts) {
    return ready().then(function () {
      return backend.scoreboard ? backend.scoreboard(cleanBoard(opts && opts.board)) : null;
    });
  }

  function on(name, fn) {
    if (OWN_EVENTS.indexOf(name) >= 0) {
      (handlers[name] = handlers[name] || []).push(fn);
      return;
    }
    ready().then(function () { if (backend.on) backend.on(name, fn); });
  }

  function complete() {
    announce("complete");
    markDone();
    ready().then(function () { if (backend.complete) backend.complete(); });
  }

  function exit() {
    if (backend && backend.exit) backend.exit();
  }

  // ------------------------------------------------------- accessibility
  // Small helpers for keyboard and screen-reader play (docs/ACCESSIBILITY.md).

  // say(text): screen readers read the text out (a hidden "live region"). {urgent: true} interrupts what they're
  // reading. Saying the same text twice reads it twice; things said at the same moment are read together.
  var sayAreas = {}, sayWaiting = {};
  function say(text, opts) {
    var urgent = !!(opts && opts.urgent), area = sayAreas[urgent ? "a" : "p"];
    if (!area) {
      area = document.createElement("div");
      area.className = "eg-say";
      area.setAttribute("aria-live", urgent ? "assertive" : "polite");
      area.setAttribute("role", urgent ? "alert" : "status");
      area.style.cssText = "position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0";
      (document.body || document.documentElement).appendChild(area);
      sayAreas[urgent ? "a" : "p"] = area;
    }
    var which = urgent ? "a" : "p", line = text == null ? "" : String(text);
    if (sayWaiting[which] !== undefined) { if (line) sayWaiting[which] += (sayWaiting[which] ? " " : "") + line; return; }
    sayWaiting[which] = line;
    area.textContent = "";
    setTimeout(function () { area.textContent = sayWaiting[which]; sayWaiting[which] = undefined; }, 30);
  }

  function focusables(root) {
    return Array.prototype.filter.call(root.querySelectorAll(
      "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])"), function (el) {
      return !el.disabled && el.getClientRects().length > 0;
    });
  }

  // dialog(el, {close, focus, onClose, show, hide}): a panel over the page. open() shows it (the hidden attribute,
  // or show(el)), marks it as a dialog, and gives it the keyboard: Tab stays inside it, Escape closes it, a click on
  // el itself (its backdrop) closes it, and close() gives the keyboard back to whatever had it before.
  //   close   an element inside that closes it (a × button)      focus   what gets the keyboard first
  //   onClose called after it closes                               show / hide  your own way to show and hide it
  function dialog(el, opts) {
    opts = opts || {};
    var opener = null, isOpen = false, card = opts.card || el;
    if (!card.getAttribute("role")) card.setAttribute("role", "dialog");
    card.setAttribute("aria-modal", "true");
    function onKey(e) {
      if (!isOpen || e.defaultPrevented) return;
      if (e.key === "Escape") { e.preventDefault(); close(); return; }
      if (e.key !== "Tab") return;
      var list = focusables(card);
      if (!list.length) { e.preventDefault(); return; }
      var first = list[0], last = list[list.length - 1], at = document.activeElement;
      if (!card.contains(at)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && at === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && at === last) { e.preventDefault(); first.focus(); }
    }
    function onClick(e) { if (isOpen && e.target === el) close(); }
    function open() {
      if (isOpen) return;
      opener = document.activeElement;
      if (opts.show) opts.show(el); else el.hidden = false;
      isOpen = true;
      document.addEventListener("keydown", onKey, true);
      var f = (typeof opts.focus === "string" ? card.querySelector(opts.focus) : opts.focus) || focusables(card)[0] || card;
      if (f === card && !card.hasAttribute("tabindex")) card.setAttribute("tabindex", "-1");
      f.focus();
    }
    function close() {
      if (!isOpen) return;
      isOpen = false;
      document.removeEventListener("keydown", onKey, true);
      if (opts.hide) opts.hide(el); else el.hidden = true;
      if (opener && opener.focus && document.body.contains(opener)) opener.focus();
      if (opts.onClose) opts.onClose();
    }
    el.addEventListener("click", onClick);
    if (opts.close) opts.close.addEventListener("click", close);
    return { open: open, close: close, isOpen: function () { return isOpen; } };
  }

  // arrowNav(container, selector, {numbers, start}): the arrow keys move the keyboard between the buttons matching
  // selector inside container, to the nearest one in that direction (for any grid, however it wraps); Home and End
  // go to the first and last. From outside the buttons an arrow goes to the first one, or to `start` (a selector:
  // ".next"). numbers: true makes 1-9 press the button with that data-number (by the key's place, so they work
  // without Shift on a French keyboard). Keys inside a dialog, a form field or the Options panel are left alone.
  function arrowNav(container, selector, opts) {
    opts = opts || {};
    function nearest(from, list, dx, dy) {
      var a = from.getBoundingClientRect(), ax = a.left + a.width / 2, ay = a.top + a.height / 2, best = null, bestScore = 1e9;
      for (var i = 0; i < list.length; i++) {
        if (list[i] === from) continue;
        var c = list[i].getBoundingClientRect(), x = c.left + c.width / 2 - ax, y = c.top + c.height / 2 - ay;
        var along = x * dx + y * dy, across = Math.abs(x * dy) + Math.abs(y * dx);
        if (along < 4) continue;
        if (along + 2 * across < bestScore) { bestScore = along + 2 * across; best = list[i]; }
      }
      return best;
    }
    function onKey(e) {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      var tg = e.target;
      if (tg && /^(INPUT|SELECT|TEXTAREA)$/.test(tg.tagName)) return;
      if (up(tg, function (n) { return n.getAttribute("aria-modal") === "true" || (n.className && String(n.className).indexOf("eg-overlay") >= 0); })) return;
      if (!container.offsetParent && container.getClientRects().length === 0) return;   // not on screen
      var items = Array.prototype.filter.call(container.querySelectorAll(selector), function (b) { return b.getClientRects().length > 0; });
      if (!items.length) return;
      if (opts.numbers) {
        var digit = /^(Digit|Numpad)([1-9])$/.exec(e.code || "") || (/^[1-9]$/.test(e.key) ? [0, 0, e.key] : null);
        if (digit) {
          for (var i = 0; i < items.length; i++) {
            if (items[i].getAttribute("data-number") === digit[2]) { e.preventDefault(); items[i].click(); return; }
          }
          return;
        }
      }
      var dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
      if (!dir && e.key !== "Home" && e.key !== "End") return;
      var cur = document.activeElement, inList = items.indexOf(cur) >= 0;
      if (!inList && cur && cur !== document.body && !container.contains(cur) && !dir) return;   // Home/End elsewhere: as usual
      e.preventDefault();
      if (e.key === "Home") items[0].focus();
      else if (e.key === "End") items[items.length - 1].focus();
      else if (!inList) ((opts.start && container.querySelector(opts.start)) || items[0]).focus();
      else { var to = nearest(cur, items, dir[0], dir[1]); if (to) to.focus(); }
    }
    document.addEventListener("keydown", onKey);
    return { stop: function () { document.removeEventListener("keydown", onKey); } };
  }

  // addKeys(part): a game's keys. The kit puts a ⌨ button beside Options, opens the list of keys with it and with ?
  // and /, and can run keys and show a hint (docs/ACCESSIBILITY.md).
  //   part = { id, title: word key for its heading, when: fn (the part is in use now; default always),
  //            hint: word key of a line shown for a few seconds the first time one of its keys is pressed
  //                  (or a function giving the word key, or nothing when no hint is wanted now),
  //            keys: [ { keys: ["Tab"], label: "keys.k_tab", does: "keys.t_tab" },          the game handles it
  //                    { keys: [".", ">", ";"], label, does, run: fn(e), when: fn },      the kit runs it
  //                    { help: true } ] }                     where the kit's "? /  This list" row goes (default: last)
  // A key is e.key ("Escape", "f": letters in either case); a digit also matches its key's place ("Digit0",
  // "Numpad0"), so it works without Shift on a French keyboard. A row with hint: false never shows the hint.
  // Parts show in the order they were added; headings only when more than one part is in use. Adding a part with an
  // id already added replaces it.
  var keyParts = [], keysPanel = null, keysBox = null, hintShown = {}, hintTimer = null;
  function addKeys(part) {
    keyParts = keyParts.filter(function (p) { return !part.id || p.id !== part.id; });
    keyParts.push(part);
    if (document.querySelector(".eg-header")) addKeysButton();
  }
  function addKeysButton() {
    var box = document.querySelector(".eg-header .eg-buttons");
    if (!box || box.querySelector(".eg-keys-button")) return;
    var b = make("button", { type: "button", className: "eg-keys-button", "aria-haspopup": "dialog",
                             "data-t-attr": "title:kit.keys_button,aria-label:kit.keys_button",
                             title: t("kit.keys_button"), "aria-label": t("kit.keys_button"), text: "\u2328\uFE0E" });
    b.addEventListener("click", openKeys);
    box.insertBefore(b, box.firstChild);
  }
  function partOn(p) { return !p.when || p.when(); }
  function rowOn(r) { return !r.when || r.when(); }
  function openKeys() {
    addStyle();
    if (keysPanel && keysPanel.isOpen()) return;
    if (keysBox && keysBox.parentNode) keysBox.parentNode.removeChild(keysBox);   // made again: the parts in use change
    keysBox = make("div", { className: "eg-overlay eg-keys", hidden: "" });
    document.body.appendChild(keysBox);
    var parts = keyParts.filter(partOn), list = make("dl", {}), help = false;
    parts.forEach(function (p) {
      if (parts.length > 1 && p.title) list.appendChild(make("dt", { className: "eg-keys-part", role: "heading", "aria-level": "3", text: t(p.title) }));
      var placed = false;
      (p.keys || []).forEach(function (r) {
        if (r.help) { placed = true; list.appendChild(make("dt", { text: t("kit.keys_help") })); list.appendChild(make("dd", { text: t("kit.keys_help_does") })); return; }
        if (!rowOn(r) || !r.label) return;
        list.appendChild(make("dt", { text: t(r.label) }));
        list.appendChild(make("dd", { text: r.does ? t(r.does) : "" }));
      });
      if (!placed && p === parts[parts.length - 1] && !help) { list.appendChild(make("dt", { text: t("kit.keys_help") })); list.appendChild(make("dd", { text: t("kit.keys_help_does") })); }
      help = help || placed;
    });
    var close = make("button", { type: "button", className: "eg-keys-close", "aria-label": t("kit.keys_close"), text: "\u00d7" });
    var card = make("div", { className: "eg-card", "aria-labelledby": "eg-keys-title" },
                    [close, make("h2", { id: "eg-keys-title", text: t("kit.keys_title") }), list]);
    keysBox.appendChild(card);
    keysPanel = dialog(keysBox, { card: card, close: close });
    keysPanel.open();
  }
  function closeKeys() { if (keysPanel) keysPanel.close(); }
  function keyMatches(r, e) {
    for (var i = 0; i < (r.keys || []).length; i++) {
      var k = r.keys[i];
      if (k === e.key || (k.length === 1 && e.key && k.toLowerCase() === e.key.toLowerCase())) return true;
      if (/^[0-9]$/.test(k) && (e.code === "Digit" + k || e.code === "Numpad" + k)) return true;
      if (k === e.code) return true;
    }
    return false;
  }
  function showKeyHint(word) {
    var el = document.querySelector(".eg-key-hint");
    if (!el) { addStyle(); el = make("div", { className: "eg-key-hint", "aria-hidden": "true" }); document.body.appendChild(el); }
    el.textContent = t(word);
    el.hidden = false;
    clearTimeout(hintTimer);
    hintTimer = setTimeout(function () { el.hidden = true; }, 8000);
  }
  document.addEventListener("keydown", function (e) {
    if (!keyParts.length || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
    var tg = e.target;
    if (tg && /^(INPUT|SELECT|TEXTAREA)$/.test(tg.tagName)) return;
    if (up(tg, function (n) { return n.getAttribute("aria-modal") === "true" || (n.className && String(n.className).indexOf("eg-overlay") >= 0); })) return;
    if (e.key === "?" || e.key === "/") { e.preventDefault(); openKeys(); return; }
    var parts = keyParts.filter(partOn);
    for (var i = 0; i < parts.length; i++) {
      var rows = (parts[i].keys || []).filter(function (r) { return !r.help && rowOn(r) && keyMatches(r, e); });
      if (!rows.length) continue;
      var hint = typeof parts[i].hint === "function" ? parts[i].hint() : parts[i].hint;
      if (hint && !hintShown[parts[i].id || i] && rows[0].hint !== false) { hintShown[parts[i].id || i] = true; showKeyHint(hint); }
      if (rows[0].run) { e.preventDefault(); rows[0].run(e); }
      return;
    }
  });

  window.EduGame = {
    version: VERSION,
    MAX_SAVE: MAX_SAVE,
    config: config,
    ready: ready,
    save: save,
    complete: complete,
    start: start,
    finish: finish,
    move: move,
    scoreboard: scoreboard,
    abandon: abandon,
    on: on,
    // languages
    t: t,
    lines: lines,
    number: number,
    translatePage: translatePage,
    language: function () { return current; },
    languages: languages,
    setLanguage: setLanguage,
    // a site of pages
    site: siteInfo,
    goTo: goTo,
    // appearance and options
    theme: theme,
    setTheme: setTheme,
    addOption: addOption,
    option: option,
    addHelpOption: addHelpOption,
    helpOn: helpOn,
    openOptions: openOptions,
    // accessibility
    say: say,
    dialog: dialog,
    arrowNav: arrowNav,
    addKeys: addKeys,
    openKeys: openKeys,
    closeKeys: closeKeys,
    keysOpen: function () { return !!(keysPanel && keysPanel.isOpen()); },
    showKeyHint: showKeyHint,
    // content
    load: load,
    loadLanguage: loadLanguage,
    _content: contentLoaded,   // called by the build's content scripts
    exit: exit,
    startOver: startOver,
    // for tests and the test page
    _compare: function (a, b) { return compare(a, b); },
    _keep: function (old, r, plays) { return keep(old, r, plays); },
    _percent: function (values) { return percent(values); }
  };

  // ---------------------------------------------------------------- forms
  // Kolibri runs games in a sandboxed frame without "allow-forms", where the browser never
  // submits a form: Enter and submit buttons do nothing, and "submit" listeners never run. So
  // the helper sends forms' submit events itself, on every platform, the same way. (The page
  // never leaves: a game handles "submit" and calls preventDefault, as it would anyway.)
  var TYPING = /^(text|search|url|tel|email|password|number|date|datetime-local|month|week|time)$/;

  function up(el, test) {
    for (; el && el.nodeType === 1; el = el.parentNode) if (test(el)) return el;
    return null;
  }

  function sendSubmit(form, e, noValidate) {
    e.preventDefault();
    if (!noValidate && !form.noValidate && form.checkValidity && !form.checkValidity()) {
      if (form.reportValidity) form.reportValidity();
      return;
    }
    var ev;
    try { ev = new Event("submit", { bubbles: true, cancelable: true }); } catch (x) {
      ev = document.createEvent("Event");
      ev.initEvent("submit", true, true);
    }
    form.dispatchEvent(ev);
  }

  document.addEventListener("click", function (e) {
    var b = up(e.target, function (el) { return el.tagName === "BUTTON" || el.tagName === "INPUT"; });
    if (!b || !b.form || b.disabled) return;
    var type = (b.getAttribute("type") || (b.tagName === "BUTTON" ? "submit" : "text")).toLowerCase();
    if (type === "submit" || type === "image") sendSubmit(b.form, e, b.hasAttribute("formnovalidate"));
  }, true);

  document.addEventListener("keydown", function (e) {
    if ((e.key !== "Enter" && e.keyCode !== 13) || e.isComposing || e.defaultPrevented) return;
    var input = e.target;
    if (!input || input.tagName !== "INPUT" || !input.form) return;
    if (!TYPING.test((input.getAttribute("type") || "text").toLowerCase())) return;
    sendSubmit(input.form, e, false);
  }, false);

  // The header with the Options button, as soon as the page is there.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addHeader);
  else addHeader();
})();
