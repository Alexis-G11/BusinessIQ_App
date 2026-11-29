# Supabase email templates

Paste these in Supabase → **Authentication** → **Emails** → **Templates**. Each template has a **Subject** and a **Message body** (HTML).

Before you start:
- Authentication → **URL Configuration** → **Site URL** must be your app's address (`http://localhost:8081` while testing, your Vercel address when live). The buttons below use it.
- Authentication → **Sign In / Providers** → **Email**: check **Email OTP Length** is **6**.

## Reset Password

**Subject:** `Your BusinessIQ password reset code`

```html
<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#0C110D">
  <h2 style="margin:0 0 16px">Reset your password</h2>
  <p>We received a request to reset the password for {{ .Email }}. Enter this code on the BusinessIQ reset page:</p>
  <p style="font-size:32px;font-weight:bold;letter-spacing:8px;background:#E8F5EC;color:#0E7A3E;padding:16px 20px;border-radius:8px;text-align:center;margin:20px 0">{{ .Token }}</p>
  <p>
    <a href="{{ .SiteURL }}/forgot-password?step=code&email={{ .Email }}"
       style="display:inline-block;background:#0E7A3E;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">Reset password</a>
  </p>
  <p style="color:#5B6576;font-size:13px">The code expires in one hour. If you didn't ask for this, you can ignore this email; your password stays the same.</p>
</div>
```

The button only opens the page where the code is entered. It does not sign anyone in.

## Confirm signup

**Subject:** `Confirm your BusinessIQ account`

```html
<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#0C110D">
  <h2 style="margin:0 0 16px">Confirm your email</h2>
  <p>Thanks for creating a BusinessIQ account. Confirm that {{ .Email }} is your email address:</p>
  <p>
    <a href="{{ .ConfirmationURL }}"
       style="display:inline-block;background:#0E7A3E;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">Confirm email</a>
  </p>
  <p style="color:#5B6576;font-size:13px">After confirming, sign in with the email and password you chose. If you didn't create an account, ignore this email.</p>
</div>
```

The app confirms the address, then opens the sign-in page. It never signs in from this link.

## Magic Link (the "Email me a sign-in link" option)

**Subject:** `Your BusinessIQ sign-in link`

```html
<div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#0C110D">
  <h2 style="margin:0 0 16px">Sign in to BusinessIQ</h2>
  <p>Use this button to sign in as {{ .Email }}. It works once and expires in one hour.</p>
  <p>
    <a href="{{ .ConfirmationURL }}"
       style="display:inline-block;background:#0E7A3E;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:8px;font-weight:bold">Sign in</a>
  </p>
  <p style="color:#5B6576;font-size:13px">If you didn't ask for this, ignore this email.</p>
</div>
```

This one does sign in, because the person asked for a sign-in link.
