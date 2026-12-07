# Sign in with Kolibri (OpenID Connect)

Calibre-Web can let people sign in with their Kolibri accounts through OpenID Connect, with Kolibri as the
provider. People click **Sign in with Kolibri** on Calibre-Web's login page and sign in on Kolibri's own sign-in
page, with a password, with their name only, or with pictures, whatever their Kolibri facility allows. Signing out
of Calibre-Web signs out of Kolibri too, so the next person on a shared computer doesn't get the last person's
account.

The code is in `cps/oidc_login.py`. It works with any OpenID Connect provider. These steps are for Kolibri on an
Internet-in-a-Box (IIAB), where Kolibri is at `/kolibri/` and Calibre-Web at `/books/`. They were tested with
Kolibri 0.19.5 and the provider plugin from Kolibri's repository, unchanged, behind nginx set up as IIAB sets it up, on
plain HTTP.

## 1. Add the provider plugin to Kolibri

Install `kolibri-oidc-provider-plugin` into the Python environment Kolibri runs in, then:

```bash
kolibri plugin enable kolibri_oidc_provider_plugin
kolibri manage migrate
kolibri manage creatersakey
```

**Until the plugin is fixed:** it sends people to Kolibri's sign-in page at `/user/`, without IIAB's `/kolibri/`,
which isn't found. Leave the plugin as it is and have nginx send them on instead, keeping the return address. Put
this in its own file, `/etc/nginx/conf.d/kolibri-oidc-nginx.conf` (IIAB includes everything in that folder in the
box's web server, and re-running IIAB's Kolibri install doesn't touch this file):

```nginx
# Kolibri's OpenID Connect provider plugin sends people to /user/, without /kolibri:
# send them on to Kolibri's sign-in page, with the return address.
location = /user/ {
    return 302 /kolibri/auth/$is_args$args;
}
```

Then `sudo nginx -t && sudo systemctl reload nginx`. If Kolibri is at another address, change `/kolibri/` to match.
(It goes to `/kolibri/auth/` rather than Kolibri's own `/kolibri/`, which would lose the return address: it adds it
without encoding it, so everything after its first `&` is lost.)

Restart Kolibri.

## 2. Add Calibre-Web to Kolibri

Register Calibre-Web with **every address people use to open it** (`box`, `box.lan`, the IP address...): the
sign-in return address must match exactly.

```bash
kolibri manage oidccreateclient --name=calibre-web --clientid=calibre-web --redirect-uri="http://box/books/login/oidc/authorized
http://box.lan/books/login/oidc/authorized"
```

It prints the client secret. Then, in `kolibri shell`:

```python
from oidc_provider.models import Client
c = Client.objects.get(client_id="calibre-web")
c.client_type = "confidential"     # Calibre-Web keeps the secret on the server: no "Request for Permission" page
c.post_logout_redirect_uris = ["http://box/books/login"]    # where signing out returns to
c.save()
```

Why "confidential": the plugin registers every app as "public", and the provider library always shows public apps a
"Request for Permission" page (in English). The plugin's setting to skip that page uses a script that Kolibri's own
security policy blocks, so the page stays blank.

## 3. Turn it on in Calibre-Web

Admin > Edit Basic Configuration > Feature Configuration > **Sign in with Kolibri accounts** > **Kolibri's sign-in
page (recommended, needs Kolibri's OpenID Connect plugin)**:

| Setting | On IIAB |
|---|---|
| Kolibri address on this server | `http://127.0.0.1:8009/kolibri/` |
| Kolibri address for browsers | `/kolibri/` |
| Client ID | `calibre-web` |
| Client secret | the one `oidccreateclient` printed |

When you save, Calibre-Web checks that it can reach Kolibri's OpenID Connect plugin. If it can't, it says so and
keeps the settings as they were.

The other choice, **Name and password on this login page**, works with Kolibri as installed, without the plugin:
people type their Kolibri name and password into Calibre-Web's login form. Only one of the two is ever on. Accounts
made by either are the same accounts, so a box can start with name and password and move to Kolibri's sign-in page
later.

## Accounts

- The first sign-in makes a Calibre-Web account with the person's Kolibri username.
- New accounts get the roles new users get (Admin > Edit UI Configuration), **without** admin, upload, edit, delete,
  or changing a password. Kolibri doesn't say who is a learner, coach, or admin, so an admin gives teachers upload and
  edit by hand.
- A Kolibri name that is already an ordinary Calibre-Web account (like `admin`) can't sign in this way.
- Accounts made by the name-and-password choice are taken over by the same person, and the other way round.
