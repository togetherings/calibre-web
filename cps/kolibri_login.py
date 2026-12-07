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

"""Sign in with a Kolibri account.

When it's chosen (Admin > Edit Basic Configuration > Feature Configuration > "Sign in with Kolibri accounts" > "Name
and password on this login page"), the login page also takes Kolibri usernames and passwords. The other choice there,
Kolibri's own sign-in page (cps/oidc_login.py), is recommended; only one is ever on. Calibre-Web asks the Kolibri server on the same machine whether they're right, through
Kolibri's own sign-in address, and the first time makes a Calibre-Web account with the same name:
- learners get the roles new users get (Admin > Edit UI Configuration > Default Settings for New Users), but never
  upload, edit, or delete books;
- coaches and admins get them too, and can always upload and edit books.
Calibre-Web admins can change these roles afterwards, as for any account. Nobody becomes a Calibre-Web admin.
Passwords stay in Kolibri: Calibre-Web never stores them, and these accounts can't change a password here.

Passwords are only ever set in Kolibri. A learner who has never had one, in a facility that now requires them, is
sent to Kolibri's sign-in page, where Kolibri asks them to make one.

Only names that aren't Calibre-Web accounts already (or that came from Kolibri) sign in this way, so a Kolibri user
can never sign in as an existing Calibre-Web account like Admin. Learners without passwords sign in with their name
only, if their Kolibri facility allows it.
"""

import requests
from sqlalchemy.exc import IntegrityError, OperationalError

from . import config, constants, logger, ub

log = logger.create()

# Marks an account that came from Kolibri. It's never a valid password hash, so the account can't sign in with a
# Calibre-Web password.
MARK = 'kolibri:'
STAFF = {'coach', 'classroom_coach', 'facility_coach', 'admin', 'superuser'}


def is_kolibri_user(user):
    # Accounts the "Sign in with Kolibri" button made (cps/oidc_login.py, "oidc:<Kolibri user id>") count too.
    return bool(user) and str(user.password or '').startswith((MARK, 'oidc:'))


PASSWORD_NOT_SET = 'password_not_set'
UNREACHABLE = 'unreachable'


def check(username, password):
    """Ask Kolibri. Gives (who, None) when it signs them in, and (None, why) when it doesn't: why is None for a
    wrong name or password, PASSWORD_NOT_SET for a learner who has never had a password (made while their facility
    let learners sign in without one, which it no longer does), or UNREACHABLE."""
    base = (config.config_kolibri_url or '').rstrip('/') + '/'
    try:
        with requests.Session() as s:
            s.get(base + 'api/auth/session/current/', timeout=10)
            token = s.cookies.get('kolibri_csrftoken') or s.cookies.get('csrftoken') or ''
            r = s.post(base + 'api/auth/session/', json={'username': username, 'password': password},
                       headers={'X-CSRFToken': token, 'Referer': base}, timeout=10)
            if r.status_code != 200:
                return None, PASSWORD_NOT_SET if 'PASSWORD_NOT_SPECIFIED' in r.text else None
            who = r.json()
            try:
                s.delete(base + 'api/auth/session/current/', headers={'X-CSRFToken': s.cookies.get(
                    'kolibri_csrftoken', token), 'Referer': base}, timeout=5)    # leave no Kolibri session behind
            except requests.RequestException:
                pass
    except (requests.RequestException, ValueError) as ex:
        log.error('Kolibri sign-in: %s can\'t be reached: %s', base, ex)
        return None, UNREACHABLE
    if not who.get('user_id') or not who.get('username'):
        return None, None
    return who, None


def link():
    """Kolibri's address for people's browsers."""
    return config.config_kolibri_link or '/kolibri/'


def local_user(who, user):
    """The Calibre-Web account for this Kolibri user, made the first time."""
    mark = MARK + str(who.get('facility_id', '')) + ':' + str(who['user_id'])
    if user is not None:
        if user.password not in (mark, 'oidc:' + str(who['user_id'])):
            log.warning('Kolibri sign-in: %s is another Kolibri user than the one who first signed in', who['username'])
            return None
        return user
    kinds = set(who.get('kind') or [])
    role = (config.config_default_role | constants.ROLE_VIEWER) & ~(constants.ROLE_ADMIN | constants.ROLE_PASSWD)
    if kinds & STAFF:
        role |= constants.ROLE_UPLOAD | constants.ROLE_EDIT
    else:
        role &= ~(constants.ROLE_UPLOAD | constants.ROLE_EDIT | constants.ROLE_DELETE_BOOKS)
    user = ub.User()
    user.name = who['username']
    user.password = mark
    user.email = 'kolibri-%s@kolibri.invalid' % who['user_id']    # unique; .invalid never receives mail
    user.kindle_mail = ''
    user.role = role
    user.sidebar_view = config.config_default_show
    user.locale = config.config_default_locale
    user.default_language = config.config_default_language
    user.allowed_tags = config.config_allowed_tags
    user.denied_tags = config.config_denied_tags
    user.allowed_column_value = config.config_allowed_column_value
    user.denied_column_value = config.config_denied_column_value
    ub.session.add(user)
    try:
        ub.session.commit()
    except (IntegrityError, OperationalError) as ex:
        ub.session.rollback()
        log.error('Kolibri sign-in: could not make an account for %s: %s', who['username'], ex)
        return None
    log.info('Kolibri sign-in: made an account for %s (%s)', who['username'], ', '.join(sorted(kinds)))
    return user
