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

"""The background task that makes a read-along book: it runs the Talking Pages builder on the book's text (its
EPUB, the copy without audio kept the first time, or another format converted by Calibre) and one of its recordings,
checks the result, keeps the book without audio as ORIGINAL_EPUB, and puts the read-along book in place of the
EPUB."""

import os
import re
import shutil
import subprocess
from uuid import uuid4

from flask_babel import lazy_gettext as N_
from sqlalchemy.exc import SQLAlchemyError

from cps import app, config, db, logger
from cps.file_helper import get_temp_dir
from cps.kobo_sync_status import remove_synced_book
from cps.services.worker import CalibreTask, STAT_ENDED, STAT_CANCELLED
from cps.ub import init_db_thread

log = logger.create()

# How far along the builder is, from the lines it prints.
STEPS = [(re.compile(r' words in \d+ documents$'), 0.05), (re.compile(r'^Aligning '), 0.15), (re.compile(r'reads book words'), 0.3),
         (re.compile(r'chunk\(s\)'), 0.4), (re.compile(r'^\s*narrated: '), 0.8), (re.compile(r'^\s*glossary'), 0.85),
         (re.compile(r'^Done: '), 0.9)]


class TaskReadAlong(CalibreTask):
    def __init__(self, book_id, audio_format, task_message):
        super(TaskReadAlong, self).__init__(task_message)
        self.book_id = book_id
        self.audio_format = audio_format
        self.process = None

    def run(self, worker_thread):
        from cps.readalong import builder_command, converter, text_source, ORIGINAL
        command = builder_command()
        if command is None:
            return self._handleError(N_("Talking Pages isn't installed on this server."))
        with app.app_context():
            local_db = db.CalibreDB(app)
            try:
                book = local_db.get_book(self.book_id)
                audio = local_db.get_book_format(self.book_id, self.audio_format.upper())
                source = text_source(book) if book else None
                if not book or not audio or not source:
                    return self._handleError(N_("The book's text or its recording is missing."))
                kind, fmt = source
                folder = os.path.join(config.get_book_path(), book.path)
                text = local_db.get_book_format(self.book_id, fmt)
                text_path = os.path.join(folder, text.name + '.' + fmt.lower())
                audio_path = os.path.join(folder, audio.name + '.' + self.audio_format.lower())
                epub = local_db.get_book_format(self.book_id, 'EPUB')
                name = epub.name if epub else text.name
            finally:
                local_db.session.close()

        work = os.path.join(get_temp_dir(), 'readalong-' + str(uuid4()))
        os.makedirs(work)
        try:
            # The builder goes by the file's extension, and the original can be ORIGINAL_EPUB.
            source_epub = os.path.join(work, 'source.epub')
            if kind == 'convert':
                if not converter():
                    return self._handleError(N_("Converting this book needs Calibre, which isn't installed."))
                if self._run([converter(), text_path, source_epub, '--epub-version', '3'], 'convert') is None:
                    return
                if not os.path.isfile(source_epub):
                    return self._handleError(N_("Calibre couldn't convert the book to an EPUB."))
            else:
                shutil.copyfile(text_path, source_epub)
            self.progress = max(self.progress, 0.02)
            out = os.path.join(work, 'book.epub')
            lines = self._run(command + ['build', source_epub, audio_path, '-o', out], 'build')
            if lines is None:
                return
            narrated = next((line for line in lines if line.startswith('Done: ')), '')
            if not os.path.isfile(out) or narrated.startswith('Done: 0 '):
                return self._handleError(N_("Talking Pages couldn't match the recording to the book's words: %(why)s",
                                            why=self._last(lines)))
            problems = self._run(command + ['check', out], 'check')
            if problems is None:
                return
            self.progress = 0.95
            # Keep the book without audio first, so it is never lost if the rest fails.
            if kind in ('epub', 'convert'):
                if not self._keep(source_epub, os.path.join(folder, name + '.' + ORIGINAL.lower()), name, ORIGINAL):
                    return
            self._replace(out, os.path.join(folder, name + '.epub'), name)
        finally:
            shutil.rmtree(work, ignore_errors=True)

    def _run(self, command, step):
        """Run the builder, following its progress. Its lines, or None when it failed or was stopped."""
        log.info('Read-along for book %d: %s', self.book_id, ' '.join(command))
        if os.name == 'posix' and shutil.which('nice'):
            command = ['nice', '-n', '10'] + command        # keep the library quick for readers meanwhile
        try:
            self.process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                            universal_newlines=True, encoding='utf-8', errors='replace')
        except OSError as ex:
            if step == 'convert':
                self._handleError(N_("Calibre couldn't start: %(error)s", error=ex))
            else:
                self._handleError(N_("Talking Pages couldn't start: %(error)s", error=ex))
            return None
        lines = []
        for line in self.process.stdout:
            line = line.rstrip('\n')
            lines.append(line)
            log.debug(line)
            if step == 'build':
                for pattern, at in STEPS:
                    if pattern.search(line) and at > self.progress:
                        self.progress = at
            if self.stat in (STAT_ENDED, STAT_CANCELLED):
                self.process.terminate()
                self.process.wait()
                return None
        code = self.process.wait()
        if code != 0:
            if step == 'convert':
                self._handleError(N_("Calibre couldn't convert the book: %(error)s", error=self._last(lines)))
            else:
                self._handleError(N_("Talking Pages failed: %(error)s", error=self._last(lines)))
            return None
        if step == 'check' and not any(line.startswith('No problems') for line in lines):
            self._handleError(N_("The read-along book has problems: %(error)s", error=self._last(lines)))
            return None
        return lines

    @staticmethod
    def _last(lines):
        said = [line.strip() for line in lines if line.strip() and not line.startswith(('Traceback', '  File'))]
        return said[-1] if said else ''

    def _keep(self, new_file, path, name, fmt):
        """Put a file in the book's folder (in one step, so readers never get half a file) and make sure the book
        lists it as a format. False when the database couldn't be changed."""
        staged = path + '.readalong-new'
        shutil.copyfile(new_file, staged)
        os.replace(staged, path)
        with app.app_context():
            local_db = db.CalibreDB(app)
            try:
                data = local_db.get_book_format(self.book_id, fmt)
                if data:
                    data.uncompressed_size = os.path.getsize(path)
                else:
                    local_db.session.add(db.Data(name=name, book_format=fmt, book=self.book_id,
                                                 uncompressed_size=os.path.getsize(path)))
                local_db.session.commit()
                return True
            except SQLAlchemyError as ex:
                local_db.session.rollback()
                log.error('Database error: %s', ex)
                self._handleError(N_("Oops! Database Error: %(error)s.", error=ex))
                return False
            finally:
                local_db.session.close()

    def _replace(self, new_epub, epub_path, name):
        """Put the read-along book in place of the EPUB (or add it, for a converted book)."""
        if not self._keep(new_epub, epub_path, name, 'EPUB'):
            return
        # Kobo readers that synced the old EPUB get the new one.
        ub_session = init_db_thread()
        try:
            remove_synced_book(self.book_id, True, ub_session)
        finally:
            ub_session.close()
        self._handleSuccess()

    @property
    def name(self):
        return N_("Make read-along")

    @property
    def is_cancellable(self):
        return True

    def __str__(self):
        return "Make read-along of book {}".format(self.book_id)
