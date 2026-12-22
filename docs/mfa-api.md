# MFA (TOTP) API Contract

All TOTP secrets are encrypted at rest with `SETTINGS_ENCRYPTION_KEY` (Fernet). Enforcement is controlled by `MFA_REQUIRED_ROLES` (comma-separated, e.g. `ROLE_ADMIN,ROLE_DOCTOR`). Setting `MFA_REQUIRED_ROLES=` empty disables mandatory enrollment without redeploying.

---

## 1. Login Response When MFA Applies (`POST /api/auth/login`)

- **Already enrolled (`enabled = true`):**
  ```json
  { "mfa_required": true, "mfa_token": "<signed-5min-token>" }
  ```
- **Not enrolled, role in `MFA_REQUIRED_ROLES`:**
  ```json
  { "mfa_enroll_required": true, "mfa_token": "<signed-5min-token>" }
  ```
No session cookie is issued until MFA verification completes.

---

## 2. Enroll TOTP (`POST /api/auth/mfa/enroll`)
Authenticated via session cookie **or** `{"mfa_token": "<enroll-token>"}`.

- **Response (`200`):**
  ```json
  { "secret": "BASE32SECRET...", "otpauth_uri": "otpauth://totp/HospAI:..." }
  ```

---

## 3. Verify & Enable TOTP (`POST /api/auth/mfa/verify-enable`)
Request body:
```json
{ "code": "123456", "mfa_token": "<optional-enroll-token>" }
```
- **Response (`200`):**
  ```json
  {
    "enabled": true,
    "recovery_codes": ["A1B2-C3D4", "..."]
  }
  ```
  *(10 one-time recovery codes, shown once. If `mfa_token` was supplied, the session cookie is also set.)*

---

## 4. Challenge at Login (`POST /api/auth/mfa/challenge`)
Rate limited (`10 per minute`). Accepts either a 6-digit TOTP code or a one-time recovery code.
```json
{ "mfa_token": "<challenge-token>", "code": "123456" }
```
- **Response (`200`):** Standard login payload + sets session cookie.
- **Response (`401`):** `{ "error": "Invalid MFA code" }`

---

## 5. Admin Disable MFA (`POST /api/auth/mfa/disable`)
Requires `admin.settings.write` permission.
```json
{ "user_id": 12 }
```
- **Response (`200`):** `{ "disabled": true }`
