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

import mimetypes
import os
import posixpath
import shutil
import sys
import zipfile
from urllib.parse import quote

from flask import Blueprint, Response, abort, flash, redirect, request, url_for
from flask_babel import gettext as _
from lxml import etree

from . import calibre_db, config, constants, logger
from .cw_login import current_user
from .services.worker import WorkerThread
from .usermanagement import login_required_if_no_ano, user_login_required

log = logger.create()

readalong = Blueprint('readalong', __name__)

# The recording to use when a book has several: an m4b keeps its chapters, which help find each chapter's text.
AUDIO_ORDER = ['m4b', 'm4a', 'mp3', 'opus', 'ogg', 'flac', 'wav']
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
    found = [data.format.lower() for data in book.data if data.format.lower() in constants.EXTENSIONS_AUDIO]
    return sorted(found, key=lambda f: AUDIO_ORDER.index(f) if f in AUDIO_ORDER else len(AUDIO_ORDER))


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
        return {'can_read': False, 'can_make': False, 'audio_formats': [], 'is_readalong': False}
    path = epub_file(book)
    is_readalong = bool(path) and has_overlays(path)
    audio = audio_formats(book)
    return {
        'is_readalong': is_readalong,
        'can_read': is_readalong and current_user.role_viewer(),
        'can_make': bool(path) and bool(audio) and can_make() and builder_command() is not None,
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
    return redirect(url_for('static', filename='talking-pages/index.html') + '?book=' + quote(folder, safe='/'))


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
    if not epub_file(book):
        flash(_("A read-along book needs the book as an EPUB first."), category="error")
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
