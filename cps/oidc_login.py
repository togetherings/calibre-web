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

"""Sign in with an OpenID Connect provider, such as Kolibri with its OpenID Connect provider plugin.

Admin > Edit Basic Configuration > Feature Configuration > "Sign in with Kolibri accounts" > "Kolibri's sign-in page"
turns it on (the other choice there, name and password, is cps/kolibri_login.py: only one is ever on). The login page
then has a "Sign in with Kolibri" button. The code works with any OpenID Connect provider. It uses the authorization code flow:

1. /login/oidc sends the browser to the provider's sign-in page, with a random state and nonce kept in the session.
2. The provider sends the browser back to /login/oidc/authorized with a code.
3. Calibre-Web exchanges the code for tokens at the provider's token endpoint (server to server, with the client
   secret), checks the ID token's issuer, audience, expiry, and nonce, and reads the person's details from the
   userinfo endpoint with the access token.

Two addresses, shared with the name-and-password sign-in, because on Internet-in-a-Box Kolibri is reached differently
by the browser and by the server:
- "Kolibri address on this server" (like http://127.0.0.1:8009/kolibri/): discovery, token, and userinfo.
- "Kolibri address for browsers" (like /kolibri/): the sign-in and sign-out pages. Endpoints from discovery that
  start with the server address are rewritten to start with this one.

The ID token comes straight from the token endpoint over that server-to-server connection, so, as OpenID Connect
Core 3.1.3.7 allows, its signature isn't checked; its claims are. The provider must be one you run yourself.

Accounts: the first sign-in makes a Calibre-Web account named after the provider's username (preferred_username,
or nickname, which is what Kolibri sends), marked with the provider's ID for that person ("oidc:<sub>"; it is never a
valid password hash, so it can't sign in with a password). People get the roles new users get, without admin,
upload, edit, delete, or password change; an admin gives teachers more by hand. A name that's already an ordinary
Calibre-Web account is never taken over: that sign-in is refused. Accounts made by the Kolibri sign-in
(cps/kolibri_login.py: "kolibri:<facility>:<user id>") are taken over when the user id is the same person's.

Signing out of Calibre-Web also signs out of the provider (its end-session endpoint, with the ID token as a hint),
so the next person on a shared computer doesn't get the last person's account.
"""

import base64
import json
import secrets
import time
from urllib.parse import urlencode, urljoin

import requests
from flask import Blueprint, abort, flash, redirect, request, session as flask_session, url_for
from flask_babel import gettext as _
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, OperationalError

from . import config, constants, logger, ub
from .cw_login import current_user, login_user

log = logger.create()

oidc = Blueprint('oidc', __name__)

MARK = 'oidc:'
KOLIBRI_MARK = 'kolibri:'
_discovery = {}


def enabled():
    return bool(config.config_oidc_login and config.config_kolibri_url and config.config_oidc_client_id)


def label():
    return 'Kolibri'


def _server_base():
    return (config.config_kolibri_url or '').rstrip('/') + '/'


def _browser_base():
    base = (config.config_kolibri_link or '').strip() or _server_base()
    return base.rstrip('/') + '/'


def check_setup():
    """When an admin chooses Kolibri's sign-in page: can Calibre-Web reach Kolibri's OpenID Connect plugin, and is
    there a client ID and secret? A message if not (the settings are then not saved), None if all is well."""
    _discovery.clear()
    if not config.config_oidc_client_id or not config.config_oidc_client_secret_e:
        return _("Enter the client ID and secret Kolibri gave when Calibre-Web was added to it.")
    try:
        doc = discovery()
        if not doc.get('authorization_endpoint') or not doc.get('token_endpoint'):
            raise ValueError('not an OpenID Connect discovery document')
    except (requests.RequestException, ValueError) as ex:
        log.error('OpenID Connect sign-in: %s: %s', _server_base(), ex)
        return _("Kolibri's OpenID Connect plugin can't be reached at %(url)s. Install it (see "
                 "docs/sign-in-with-kolibri.md), check Kolibri's address, or choose name and password.",
                 url=_server_base() + '.well-known/openid-configuration')
    return None


def discovery():
    """The provider's discovery document, fetched over the server address (kept for 10 minutes)."""
    base = _server_base()
    cached = _discovery.get(base)
    if cached and cached[0] > time.time():
        return cached[1]
    r = requests.get(base + '.well-known/openid-configuration', timeout=10)
    r.raise_for_status()
    doc = r.json()
    _discovery.clear()
    _discovery[base] = (time.time() + 600, doc)
    return doc


def for_browser(endpoint):
    """An endpoint from discovery, as the browser reaches it."""
    server, browser = _server_base(), _browser_base()
    if endpoint.startswith(server):
        return browser + endpoint[len(server):]
    # Discovery documents may name the provider by the address it was asked on, with or without the slash.
    if endpoint.startswith(server.rstrip('/')):
        return browser.rstrip('/') + endpoint[len(server.rstrip('/')):]
    return endpoint


def _callback():
    return url_for('oidc.authorized', _external=True)


def _claims(id_token):
    try:
        payload = id_token.split('.')[1]
        return json.loads(base64.urlsafe_b64decode(payload + '=' * (-len(payload) % 4)))
    except (IndexError, ValueError):
        return None


def _is_kolibri_user_for(user, sub):
    password = str(user.password or '')
    return password.startswith(KOLIBRI_MARK) and password.rsplit(':', 1)[-1] == sub


def is_oidc_user(user):
    return bool(user) and str(user.password or '').startswith(MARK)


def account_for(who):
    """The Calibre-Web account for this person, made the first time. None (with a message flashed) if there isn't
    one they may use."""
    sub = str(who.get('sub') or '')
    name = (who.get('preferred_username') or who.get('nickname') or '').strip()
    if not sub or not name:
        flash(_("%(provider)s didn't say who you are.", provider=label()), category="error")
        return None
    mark = MARK + sub
    user = ub.session.query(ub.User).filter(ub.User.password == mark).first()
    if user:
        return user
    same_name = ub.session.query(ub.User).filter(func.lower(ub.User.name) == name.lower()).first()
    if same_name:
        if _is_kolibri_user_for(same_name, sub):
            same_name.password = mark                      # made by the Kolibri sign-in: same person
            ub.session_commit()
            return same_name
        log.warning('OpenID Connect sign-in: %s is already a Calibre-Web account; not signing in %s', name, sub)
        flash(_("%(name)s is already a Calibre-Web account. Sign in with its Calibre-Web password, or ask an "
                "admin.", name=name), category="error")
        return None
    user = ub.User()
    user.name = name
    user.password = mark
    user.email = 'oidc-%s@oidc.invalid' % sub                # unique; .invalid never receives mail
    user.kindle_mail = ''
    user.role = (config.config_default_role | constants.ROLE_VIEWER) & ~(
        constants.ROLE_ADMIN | constants.ROLE_PASSWD | constants.ROLE_UPLOAD | constants.ROLE_EDIT |
        constants.ROLE_DELETE_BOOKS)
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
        log.error('OpenID Connect sign-in: could not make an account for %s: %s', name, ex)
        flash(_("Could not make an account for %(name)s.", name=name), category="error")
        return None
    log.info('OpenID Connect sign-in: made an account for %s', name)
    return user


@oidc.route('/login/oidc')
def login():
    if not enabled():
        abort(404)
    try:
        doc = discovery()
    except (requests.RequestException, ValueError) as ex:
        log.error('OpenID Connect sign-in: %s can\'t be reached: %s', _server_base(), ex)
        flash(_("Could not login: %(message)s", message=_("%(provider)s can't be reached", provider=label())),
              category="error")
        return redirect(url_for('web.login'))
    state, nonce = secrets.token_urlsafe(24), secrets.token_urlsafe(24)
    flask_session['oidc_state'] = state
    flask_session['oidc_nonce'] = nonce
    flask_session['oidc_next'] = request.args.get('next', '')
    query = urlencode({'response_type': 'code', 'client_id': config.config_oidc_client_id,
                       'redirect_uri': _callback(), 'scope': 'openid profile email', 'state': state, 'nonce': nonce})
    return redirect(for_browser(doc['authorization_endpoint']) + '?' + query)


@oidc.route('/login/oidc/authorized')
def authorized():
    from .web import handle_login_user
    if not enabled():
        abort(404)
    state = flask_session.pop('oidc_state', None)
    nonce = flask_session.pop('oidc_nonce', None)
    back = redirect(url_for('web.login'))
    if request.args.get('error'):
        flash(_("Could not login: %(message)s", message=request.args.get('error_description') or
                request.args.get('error')), category="error")
        return back
    if not state or request.args.get('state') != state or not request.args.get('code'):
        flash(_("Could not login: %(message)s", message=_("the sign-in expired. Please try again.")),
              category="error")
        return back
    try:
        doc = discovery()
        r = requests.post(doc['token_endpoint'], timeout=10, data={
            'grant_type': 'authorization_code', 'code': request.args['code'], 'redirect_uri': _callback(),
            'client_id': config.config_oidc_client_id, 'client_secret': config.config_oidc_client_secret_e or ''})
        tokens = r.json() if r.status_code == 200 else {}
        claims = _claims(tokens.get('id_token', ''))
        problem = None
        if not claims:
            problem = 'no ID token (%s)' % r.status_code
        elif claims.get('iss') != doc.get('issuer'):
            problem = 'issuer %s, not %s' % (claims.get('iss'), doc.get('issuer'))
        elif config.config_oidc_client_id not in (claims.get('aud') if isinstance(claims.get('aud'), list)
                                                  else [claims.get('aud')]):
            problem = 'audience %s' % claims.get('aud')
        elif float(claims.get('exp', 0)) < time.time() - 60:
            problem = 'expired'
        elif claims.get('nonce') != nonce:
            problem = 'nonce'
        if problem:
            log.error('OpenID Connect sign-in refused: %s', problem)
            flash(_("Could not login: %(message)s", message=_("the sign-in couldn't be checked.")),
                  category="error")
            return back
        who = requests.get(doc['userinfo_endpoint'], timeout=10,
                           headers={'Authorization': 'Bearer ' + tokens.get('access_token', '')}).json()
        if str(who.get('sub')) != str(claims.get('sub')):
            log.error('OpenID Connect sign-in refused: userinfo is for someone else')
            return back
    except (requests.RequestException, ValueError, KeyError) as ex:
        log.error('OpenID Connect sign-in: %s', ex)
        flash(_("Could not login: %(message)s", message=_("%(provider)s can't be reached", provider=label())),
              category="error")
        return back
    user = account_for(who)
    if not user:
        return back
    next_url = flask_session.pop('oidc_next', '')
    response = handle_login_user(user, False, _(u"You are now logged in as: '%(nickname)s'", nickname=user.name),
                                 "success")
    flask_session['oidc_id_token'] = tokens.get('id_token', '')
    if next_url:
        from .redirect import get_redirect_location
        response = redirect(get_redirect_location(next_url, "web.index"))
    return response


def logout_redirect():
    """Where to send the browser after signing out of Calibre-Web: the provider's sign-out page, when the person
    signed in through it. None otherwise."""
    id_token = flask_session.pop('oidc_id_token', None)
    if not id_token or not enabled():
        return None
    try:
        endpoint = discovery().get('end_session_endpoint')
    except (requests.RequestException, ValueError):
        return None
    if not endpoint:
        return None
    return for_browser(endpoint) + '?' + urlencode({'id_token_hint': id_token})
