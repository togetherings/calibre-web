# Sign in with Kolibri (OpenID Connect)

Calibre-Web can let people sign in with their Kolibri accounts through OpenID Connect, with Kolibri as the
provider. People click **Sign in with Kolibri** on Calibre-Web's login page and sign in on Kolibri's own sign-in
page, with a password, with their name only, or with pictures, whatever their Kolibri facility allows. Signing out
of Calibre-Web signs out of Kolibri too, so the next person on a shared computer doesn't get the last person's
account.

The code is in `cps/oidc_login.py`. It works with any OpenID Connect provider. These steps are for Kolibri on an
Internet-in-a-Box (IIAB), where Kolibri is at `/kolibri/` and Calibre-Web at `/books/`. They were tested with
Kolibri 0.19.5 and the provider plugin from Kolibri's repository, on plain HTTP.

## 1. Add the provider plugin to Kolibri

Install `kolibri-oidc-provider-plugin` into the Python environment Kolibri runs in, then:

```bash
kolibri plugin enable kolibri_oidc_provider_plugin
kolibri manage migrate
kolibri manage creatersakey
```

**Until the plugin is fixed:** it sends people to Kolibri's sign-in page at `/user/`, without IIAB's `/kolibri/`,
which isn't found. In the plugin's `settings.py`, change the `OIDC_LOGIN_URL` line to:

```python
OIDC_LOGIN_URL = "/" + (OPTIONS["Deployment"]["URL_PATH_PREFIX"].strip("/") + "/").lstrip("/") + "auth/"
```

(Kolibri's own `/kolibri/` address would lose the return address: it adds it without encoding it, so everything
after its first `&` is lost.)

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

Admin > Edit Basic Configuration > Feature Configuration > **Allow sign-in with OpenID Connect (like Kolibri)**:

| Setting | On IIAB |
|---|---|
| Provider name on the login button | `Kolibri` |
| Provider address on this server | `http://127.0.0.1:8009/kolibri/` |
| Provider address for browsers | `/kolibri/` |
| Client ID | `calibre-web` |
| Client secret | the one `oidccreateclient` printed |

## Accounts

- The first sign-in makes a Calibre-Web account with the person's Kolibri username.
- New accounts get the roles new users get (Admin > Edit UI Configuration), **without** admin, upload, edit, delete,
  or changing a password. Kolibri doesn't say who is a learner, coach, or admin, so an admin gives teachers upload and
  edit by hand.
- A Kolibri name that is already an ordinary Calibre-Web account (like `admin`) can't sign in this way.
- Accounts made by the older Kolibri name-and-password sign-in, if any, are taken over by the same person.
