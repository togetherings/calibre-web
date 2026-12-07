# -*- coding: utf-8 -*-

#  This file is part of the Calibre-Web (https://github.com/janeczku/calibre-web)
#    Copyright (C) 2026 togetherings
#
#  This program is free software: you can redistribute it and/or modify
#  it under the terms of the GNU General Public License as published by
#  the Free Software Foundation, either version 3 of the License, or
#  (at your option) any later version.
#
#  This program is distributed in the hope that it will be useful,
#  but WITHOUT ANY WARRANTY; without even the implied warranty of
#  MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
#  GNU General Public License for more details.
#
#  You should have received a copy of the GNU General Public License
#  along with this program. If not, see <http://www.gnu.org/licenses/>.

"""Read-along books with Talking Pages (https://github.com/togetherings/talking-pages).

A read-along book is an ordinary EPUB 3 book with Media Overlays: its text, its narration, and when each word is
read. A user who can edit books and upload files adds a recording to a book as one more format (MP3, M4B, ...),
then chooses "Make read-along" on the book's edit page. The Talking Pages builder (a separate program, run in the
background) makes the read-along book, and it takes the place of the book's EPUB. The book's page then has a
"Read along" button, which opens the Talking Pages reader (cps/static/talking-pages) on the book's files, served
straight from its EPUB.
"""

import json
import mimetypes
import os
import posixpath
import shutil
import sys
import zipfile
from urllib.parse import quote

from flask import Blueprint, Response, abort, flash, redirect, request, url_for
from flask_babel import gettext as _
from flask_wtf.csrf import generate_csrf
from lxml import etree
from markupsafe import escape
from sqlalchemy import and_

from . import calibre_db, config, constants, logger, ub
from .cw_login import current_user
from .services.worker import WorkerThread
from .usermanagement import login_required_if_no_ano, user_login_required

log = logger.create()

readalong = Blueprint('readalong', __name__)

# The recording to use when a book has several: an m4b keeps its chapters, which help find each chapter's text.
# Videos work too: the builder takes only their sound.
AUDIO_ORDER = ['m4b', 'm4a', 'mp3', 'opus', 'ogg', 'flac', 'wav', 'mp4', 'webm', 'mkv']
# The book's text when it has no EPUB: formats Calibre's converter reads, the most reliable first (PDF is page
# layout, not flowing text, so it's last). Converting needs Calibre (Admin > Edit Basic Configuration >
# External binaries); without it, only books with an EPUB can be made read-along books.
CONVERT_ORDER = ['docx', 'odt', 'fb2', 'rtf', 'htmlz', 'html', 'txt', 'azw3', 'mobi', 'azw', 'kepub', 'prc', 'lit',
                 'pdf']
# Where the book's text is kept without audio: Calibre's own name for the untouched copy it keeps when it changes a
# book. The book page shows it as "EPUB (without audio)", and it downloads as an .epub.
ORIGINAL = 'ORIGINAL_EPUB'
CONTAINER_NS = {'c': 'urn:oasis:names:tc:opendocument:xmlns:container'}
TYPES = {'.xhtml': 'application/xhtml+xml', '.html': 'application/xhtml+xml', '.htm': 'application/xhtml+xml',
         '.opf': 'application/oebps-package+xml', '.ncx': 'application/x-dtbncx+xml',
         '.smil': 'application/smil+xml', '.pls': 'application/pls+xml', '.xml': 'application/xml',
         '.css': 'text/css', '.ogg': 'audio/ogg', '.opus': 'audio/ogg', '.mp3': 'audio/mpeg',
         '.m4a': 'audio/mp4', '.mp4': 'audio/mp4', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'}


def builder_command():
    """The Talking Pages builder: in Calibre-Web's own Python environment, or anywhere on the PATH. None if it
    isn't installed."""
    here = os.path.join(os.path.dirname(sys.executable), 'talking-pages')
    if os.path.isfile(here) and os.access(here, os.X_OK):
        return [here]
    found = shutil.which('talking-pages')
    return [found] if found else None


def epub_file(book):
    """The path of a book's EPUB, or None."""
    for data in book.data:
        if data.format.upper() == 'EPUB':
            path = os.path.join(config.get_book_path(), book.path, data.name + '.epub')
            return path if os.path.isfile(path) else None
    return None


def audio_formats(book):
    found = [data.format.lower() for data in book.data
             if data.format.lower() in constants.EXTENSIONS_AUDIO | constants.EXTENSIONS_VIDEO]
    return sorted(found, key=lambda f: AUDIO_ORDER.index(f) if f in AUDIO_ORDER else len(AUDIO_ORDER))


def converter():
    """Calibre's ebook-convert, as Calibre-Web found it (its own Convert feature uses the same), or None."""
    path = config.config_converterpath
    return path if path and os.path.isfile(path) and os.access(path, os.X_OK) else None


def text_source(book):
    """Where the read-along book's text comes from:
    ('epub', 'EPUB'): its EPUB, without audio (a new upload wins over the copy kept before; it is kept as
        ORIGINAL_EPUB);
    ('original', 'ORIGINAL_EPUB'): the book's text without audio, kept when it was first made a read-along book;
    ('readalong', 'EPUB'): its EPUB is a read-along book already, made before originals were kept (the builder takes
        the old narration out first);
    ('convert', 'DOCX' ...): no EPUB, but a format Calibre's converter reads (the converted EPUB is kept as
        ORIGINAL_EPUB);
    None: nothing to make one from (or only formats that need Calibre, which isn't installed)."""
    formats = {data.format.upper() for data in book.data}
    path = epub_file(book)
    if path and not has_overlays(path):
        return ('epub', 'EPUB')
    if ORIGINAL in formats:
        return ('original', ORIGINAL)
    if path:
        return ('readalong', 'EPUB')
    if converter():
        for fmt in CONVERT_ORDER:
            if fmt.upper() in formats:
                return ('convert', fmt.upper())
    return None


def needs_calibre(book):
    """No EPUB, Calibre isn't installed, but it has a format Calibre could convert."""
    formats = {data.format.upper() for data in book.data}
    return 'EPUB' not in formats and ORIGINAL not in formats and not converter() and \
        any(fmt.upper() in formats for fmt in CONVERT_ORDER)


_overlays = {}


def has_overlays(path):
    """Does this EPUB have Media Overlays? (Remembered until the file changes.)"""
    try:
        stamp = os.path.getmtime(path)
    except OSError:
        return False
    if path in _overlays and _overlays[path][0] == stamp:
        return _overlays[path][1]
    found = False
    try:
        with zipfile.ZipFile(path) as z:
            container = etree.fromstring(z.read('META-INF/container.xml'))
            rootfile = container.find('.//c:rootfile', CONTAINER_NS)
            opf = etree.fromstring(z.read(rootfile.get('full-path')))
            found = any(el.get('media-overlay') for el in opf.iter('{http://www.idpf.org/2007/opf}item'))
    except Exception as ex:
        log.debug('Could not read %s: %s', path, ex)
    _overlays[path] = (stamp, found)
    return found


def info(book):
    """What the book's pages need: can this user read it along, or make it a read-along book?"""
    if config.config_use_google_drive:
        return {'can_read': False, 'can_make': False, 'needs_calibre': False, 'text_format': None, 'audio_formats': [],
                'is_readalong': False}
    path = epub_file(book)
    is_readalong = bool(path) and has_overlays(path)
    audio = audio_formats(book)
    source = text_source(book)
    may = bool(audio) and can_make() and builder_command() is not None
    return {
        'is_readalong': is_readalong,
        'can_read': is_readalong and current_user.role_viewer(),
        'can_make': may and source is not None,
        'needs_calibre': may and source is None and needs_calibre(book),
        'text_format': ('EPUB' if source and source[1] == ORIGINAL else source[1]) if source else None,
        'audio_formats': audio,
    }


def can_make():
    return current_user.role_upload() and (current_user.role_edit() or current_user.role_admin())


# ---------------------------------------------------------------- reading
@readalong.route('/readalong/<int:book_id>')
@login_required_if_no_ano
def read(book_id):
    if not current_user.role_viewer():
        abort(403)
    book = calibre_db.get_filtered_book(book_id)
    path = epub_file(book) if book and not config.config_use_google_drive else None
    if not path or not has_overlays(path):
        flash(_("This book has no read-along yet."), category="error")
        return redirect(url_for('web.show_book', book_id=book_id) if book else url_for('web.index'))
    folder = url_for('readalong.book_file', book_id=book_id, path='')
    reader = url_for('static', filename='talking-pages/index.html') + '?book=' + quote(folder, safe='/')
    if current_user.is_anonymous:
        return redirect(reader)                  # guests share one account: their place stays in their browser
    return Response(PAGE.format(
        lang=escape(current_user.locale or 'en'), title=escape(book.title), reader=escape(reader),
        cmi=json.dumps(load_progress(book_id)).replace('</', '<\\/'),
        name=json.dumps(current_user.name).replace('</', '<\\/'),
        language=json.dumps(current_user.locale or '').replace('</', '<\\/'),
        save=json.dumps(url_for('readalong.progress', book_id=book_id)), csrf=json.dumps(generate_csrf()),
        keys=json.dumps(SCORM_KEYS)),
        mimetype='text/html')


# ---------------------------------------------------------------- each user's place, speed and words
# The reader saves through SCORM 1.2, the standard learning systems (Kolibri, Moodle) use: it looks for a SCORM
# "API" object in the page around it. This page gives it one, kept in Calibre-Web's bookmark table for this user
# and book (format "READALONG"), so a learner's place follows their account to any device.
SCORM_KEYS = {'cmi.suspend_data': 4096, 'cmi.core.lesson_status': 32, 'cmi.core.exit': 32,
              'cmi.core.score.raw': 16, 'cmi.core.score.min': 16, 'cmi.core.score.max': 16}
PROGRESS = 'READALONG'

PAGE = """<!DOCTYPE html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>html, body {{ margin: 0; height: 100%; overflow: hidden; }} iframe {{ border: 0; width: 100%; height: 100%; display: block; }}</style>
<script>
(function () {{
  // A SCORM 1.2 API for the Talking Pages reader in the frame below.
  var cmi = {cmi}, saveUrl = {save}, csrf = {csrf}, sent = JSON.stringify(cmi), error = "0";
  var fixed = {{ "cmi.core.student_name": {name}, "cmi.core.student_id": "", "cmi.student_preference.language": {language} }};
  var keys = {keys};
  function send(keepalive) {{
    var body = JSON.stringify(cmi);
    if (body === sent) return;
    sent = body;
    try {{
      fetch(saveUrl, {{ method: "POST", credentials: "same-origin", keepalive: !!keepalive, body: body,
        headers: {{ "Content-Type": "application/json", "X-CSRFToken": csrf }} }});
    }} catch (e) {{ /* the next save tries again */ }}
  }}
  window.API = {{
    LMSInitialize: function () {{ return "true"; }},
    LMSFinish: function () {{ send(true); return "true"; }},
    LMSGetValue: function (name) {{
      error = "0";
      if (name in fixed) return fixed[name];
      return name in cmi ? cmi[name] : "";
    }},
    LMSSetValue: function (name, value) {{
      value = String(value);
      if (!(name in keys) || value.length > keys[name]) {{ error = "405"; return "false"; }}
      cmi[name] = value;
      error = "0";
      return "true";
    }},
    LMSCommit: function () {{ send(false); return "true"; }},
    LMSGetLastError: function () {{ return error; }},
    LMSGetErrorString: function (code) {{ return code === "405" ? "Incorrect data type" : code === "0" ? "No error" : "General error"; }},
    LMSGetDiagnostic: function () {{ return ""; }}
  }};
  window.addEventListener("pagehide", function () {{ send(true); }});
}})();
</script>
</head>
<body><iframe src="{reader}" title="{title}" allow="autoplay"></iframe></body>
</html>
"""


def load_progress(book_id):
    row = ub.session.query(ub.Bookmark).filter(and_(ub.Bookmark.user_id == int(current_user.id),
                                                    ub.Bookmark.book_id == book_id,
                                                    ub.Bookmark.format == PROGRESS)).first()
    try:
        values = json.loads(row.bookmark_key) if row else {}
    except ValueError:
        values = {}
    return {k: str(v) for k, v in values.items() if k in SCORM_KEYS} if isinstance(values, dict) else {}


@readalong.route('/readalong/<int:book_id>/progress', methods=['POST'])
@user_login_required
def progress(book_id):
    if current_user.is_anonymous or not current_user.role_viewer():
        abort(403)
    if not calibre_db.get_filtered_book(book_id):
        abort(404)
    values = request.get_json(silent=True)
    if not isinstance(values, dict) or any(k not in SCORM_KEYS or not isinstance(v, str) or len(v) > SCORM_KEYS[k]
                                           for k, v in values.items()):
        abort(400)
    row = ub.session.query(ub.Bookmark).filter(and_(ub.Bookmark.user_id == int(current_user.id),
                                                    ub.Bookmark.book_id == book_id,
                                                    ub.Bookmark.format == PROGRESS)).first()
    if row is None:
        row = ub.Bookmark(user_id=current_user.id, book_id=book_id, format=PROGRESS)
        ub.session.add(row)
    row.bookmark_key = json.dumps(values)
    ub.session_commit()
    return '', 204


@readalong.route('/readalong/<int:book_id>/book/', defaults={'path': ''})
@readalong.route('/readalong/<int:book_id>/book/<path:path>')
@login_required_if_no_ano
def book_file(book_id, path):
    """A file from inside the book's EPUB, as the reader asks for it."""
    if not current_user.role_viewer() or config.config_use_google_drive:
        abort(403)
    book = calibre_db.get_filtered_book(book_id)
    epub = epub_file(book) if book else None
    if not epub or not path:
        abort(404)
    name = posixpath.normpath(path)
    try:
        with zipfile.ZipFile(epub) as z:
            if name not in z.namelist():
                abort(404)
            data = z.read(name)
    except zipfile.BadZipFile:
        abort(404)
    ext = posixpath.splitext(name)[1].lower()
    kind = TYPES.get(ext) or mimetypes.guess_type(name)[0] or 'application/octet-stream'
    response = Response(data, mimetype=kind)
    response.headers['Cache-Control'] = 'private, max-age=300'
    response.headers['X-Content-Type-Options'] = 'nosniff'
    # A book's own pages never run as pages of this site: the reader reads them as data.
    response.headers['Content-Security-Policy'] = "default-src 'none'; sandbox"
    response.last_modified = os.path.getmtime(epub)
    return response.make_conditional(request)


# ---------------------------------------------------------------- making a read-along book
@readalong.route('/readalong/<int:book_id>/make', methods=['POST'])
@user_login_required
def make(book_id):
    from .tasks.readalong import TaskReadAlong
    if not can_make():
        abort(403)
    book = calibre_db.get_filtered_book(book_id, allow_show_archived=True)
    if not book:
        abort(404)
    back = redirect(url_for('edit-book.show_edit_book', book_id=book_id))
    audio = request.form.get('audio_format', '').lower()
    if config.config_use_google_drive:
        flash(_("Read-along books can't be made for books on Google Drive."), category="error")
        return back
    if not text_source(book):
        flash(_("A read-along book needs the book as an EPUB, or as another e-book format with Calibre installed to "
                "convert it."), category="error")
        return back
    if audio not in audio_formats(book):
        flash(_("Choose a recording of this book."), category="error")
        return back
    if builder_command() is None:
        flash(_("Talking Pages isn't installed on this server."), category="error")
        return back
    WorkerThread.add(current_user.name, TaskReadAlong(book_id, audio, book.title))
    flash(_("Making the read-along book of %(title)s in the background. It replaces the book's EPUB when it's "
            "done. See Tasks for how it's going.", title=book.title), category="success")
    return back
