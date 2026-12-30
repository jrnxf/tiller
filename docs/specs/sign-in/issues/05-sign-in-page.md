# The redeem, the cookie and the sign-in page

Status: built in PR 588.

Wave 2. Spec: [sign-in and pairing](../spec.md), sections 5.3 (items 5 to 7 and the note on the fragment), 5.5 and 5.6, and "done when" items 2 and 3. The owner's pick: section 6.1.2.

## What

1. `POST /v1/pair/redeem`, a public path. It takes the body of issue 03 and calls the redeem of issue 01. It answers 429 `pairing_limit` past the limit, and 400 `pairing_invalid` for a wrong, used or ended code.
2. A device redeem with `client: "browser"` answers `Set-Cookie: __Host-tiller_session=<credential>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000`. Other clients get the credential in the JSON body.
3. The sign-in page in the web app: the name of the hub (`GET /v1/info`), a field "Pairing code" and the button "Sign in". A page of the hub with no valid cookie shows it.
4. When the URL holds a code in its fragment, the page fills the field and sends it at once. The page then removes the fragment from the URL and the history.
5. The field takes a full pasted link too, and reads the code from its fragment.
6. The name of the device comes from the user agent: "Safari on iPhone", "Chrome on Mac". An installed web app (display mode `standalone`) on an iPhone is "Home Screen app on iPhone".
7. Sign out: `DELETE /v1/devices/current` removes the credential and clears the cookie. The settings screen gets a "Sign out" row. This issue builds that path. Issue 07 builds the other device paths.

## Why

A browser and the installed web app pair with a one-time link or a typed code (spec section 6.1.2). The installed web app on iOS does not share storage with Safari, so the typed code is the way in on the phone (spec section 2.4). The code sits in the fragment, so no server log, `Referer` or link preview sees it.

## Acceptance check

The security rules of the spec that this issue builds, word for word:

- "**A secret never goes in a URL that a server sees.** A credential goes in the `Authorization` header or in a cookie. The pairing code goes in the fragment of the link, which the browser does not send."
- The cookie, spec section 5.5: "`HttpOnly`: a script of the page cannot read it. So a script that agent HTML injects cannot take it." "`SameSite=Strict`: a request from another site carries no cookie. The `Origin` check of today stays on each request that changes state." "`__Host-`: the cookie must be `Secure`, with `Path=/` and no `Domain`. So no other host of the domain can set it." "The hub, not the cookie, decides when the credential ends".
- The redeem, spec section 5.3: "A `GET` that redeems would also let a link preview bot use the code before the owner opens it." So the redeem is a `POST` only.

Checks:

- `tiller pair` prints a link. A browser opens it, gets the cookie, and the console works. The same link fails a second time with `pairing_invalid`. ("Done when" item 2.)
- A typed code signs in a page with no fragment, in a WebKit browser test, as the installed web app does. ("Done when" item 3.)
- The `Set-Cookie` header of a browser redeem holds exactly these attributes, from spec section 5.5: the name `__Host-tiller_session`, `Path=/`, `Secure`, `HttpOnly`, `SameSite=Strict` and `Max-Age=34560000` (400 days, the cap of Chromium), and no `Domain`. A test reads the header and fails on a missing, a changed or an extra attribute.
- `document.cookie` on the signed-in page holds no `__Host-tiller_session`.
- No request of the sign-in flow holds the code in its URL. The test reads the request log of the browser.
- `bun preflight` passes.

## Tests

1. Browser test, Chromium: "a pairing link signs in the browser and works a second time". Score 85: the first step of the owner on each device after the deploy, and a lower level cannot prove the cookie and the fragment together.
2. Browser test, WebKit: "a typed code does not sign in the installed web app". Score 70: the one way in on the phone, which no unit test can prove.
   The typed-code test runs in Chromium. WebKit is not in CI.
3. "the session cookie is set without HttpOnly or with a Domain"
4. "a redeem with GET uses the code"
5. "the sign-in page leaves the code in the address bar"

## Files

New: `platform/http/routes/access.ts` (the redeem; issue 07 adds the other paths), `web/src/routes/sign-in.tsx`, a browser test in `e2e/`. Changed: `web/src/router.tsx` (the sign-in route and the gate), `web/src/api/client.ts` (a 401 `signin_required` shows the sign-in page), `web/src/routes/settings.tsx` (Sign out).

## Dependencies

Issue 01 (the redeem). Issue 03 (the schemas). Issue 04 (the public paths and the cookie check).
