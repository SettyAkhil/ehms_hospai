"""Hospital mailbox for the insurance desk: send to insurers / TPAs over SMTP and pull their
replies over IMAP into the matching insurance case.

Privacy rules:
  * the mailbox password is stored encrypted (Fernet, key derived from SESSION_PEPPER) and is
    never returned by any endpoint;
  * the inbox is read-only and only messages that belong to a case are kept: a message is
    stored only if its subject carries a case tag like [CLM-2026-E12345] or it replies to a
    message this system sent. Everything else is counted and ignored, never saved.
"""
import base64
import email
import hashlib
import imaplib
import json
import os
import re
import smtplib
import ssl
from email import policy
from email.message import EmailMessage
from email.utils import formatdate, make_msgid, parsedate_to_datetime
from functools import wraps

from cryptography.fernet import Fernet, InvalidToken
from flask import g, jsonify, request

from shared.audit import log_audit_event
from shared.hospital import current_hospital_id
from shared.session_auth import require_permissions, require_session, resolve_user_permissions
from utils.database import get_connection, tables_exist


def _require_any_permission(*allowed_permissions):
    """Allow access if the authenticated user holds at least one of the listed permissions."""
    def decorator(view):
        @wraps(view)
        @require_session
        def wrapper(*args, **kwargs):
            user_permissions = resolve_user_permissions(g.current_user)
            if not any(p in user_permissions for p in allowed_permissions):
                return (
                    jsonify(
                        {
                            "error": "Forbidden",
                            "required_any_permission": list(allowed_permissions),
                        }
                    ),
                    403,
                )
            return view(*args, **kwargs)

        return wrapper

    return decorator

CASE_TAG = re.compile(r"(?:\[(CLM-[A-Za-z0-9-]+)\]|\b(CLM-\d{4}-[A-Za-z0-9]+)\b)")
MAX_ATTACHMENT_BYTES = 15 * 1024 * 1024


def _extract_case_id(subject):
    tag = CASE_TAG.search(str(subject or ""))
    return (tag.group(1) or tag.group(2)) if tag else None
_ready = False


def normalize_msg_id(mid, raw_bytes=None):
    """Normalize RFC 5322 Message-ID to canonical '<local-part@domain>' format."""
    s = str(mid or "").strip()
    if not s:
        if raw_bytes:
            h = hashlib.sha256(raw_bytes).hexdigest()[:24]
            return f"<noid-{h}@local>"
        return ""
    inner = s.strip("<>").strip()
    if not inner:
        if raw_bytes:
            h = hashlib.sha256(raw_bytes).hexdigest()[:24]
            return f"<noid-{h}@local>"
        return ""
    return f"<{inner}>"


# ---------------------------------------------------------------- storage
def ensure_mail_tables(owner=False):
    global _ready
    if _ready:
        return
    with get_connection(admin=owner) as conn:
        cur = conn.cursor()
        if not owner and tables_exist(cur, "insurance_mails"):
            _ready = True      # created at startup by init_database; the runtime role cannot alter tables
            return
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS insurance_mail_settings (
                hospital_id INTEGER PRIMARY KEY,
                config JSONB NOT NULL,
                password_enc TEXT,
                updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                updated_by TEXT
            )
            """
        )
        cur.execute(
            """
            CREATE TABLE IF NOT EXISTS insurance_mails (
                id BIGSERIAL PRIMARY KEY,
                hospital_id INTEGER NOT NULL,
                case_id TEXT NOT NULL,
                direction TEXT NOT NULL,
                message_id TEXT NOT NULL,
                in_reply_to TEXT,
                from_addr TEXT,
                to_addr TEXT,
                cc_addr TEXT,
                subject TEXT,
                body TEXT,
                attachments JSONB,
                sent_at TIMESTAMP,
                created_by TEXT,
                created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                UNIQUE (hospital_id, message_id)
            )
            """
        )
        cur.execute("CREATE INDEX IF NOT EXISTS ix_ins_mail_case ON insurance_mails (hospital_id, case_id)")
        # Clean up any existing duplicate records by (hospital_id, message_id) or trimmed brackets, keeping earliest id
        try:
            cur.execute(
                """
                DELETE FROM insurance_mails a USING insurance_mails b
                WHERE a.id > b.id AND a.hospital_id = b.hospital_id
                  AND TRIM(BOTH '<>' FROM TRIM(a.message_id)) = TRIM(BOTH '<>' FROM TRIM(b.message_id))
                """
            )
            cur.execute(
                """
                DELETE FROM insurance_mails a USING insurance_mails b
                WHERE a.id > b.id AND a.hospital_id = b.hospital_id
                  AND a.case_id = b.case_id
                  AND a.direction = b.direction
                  AND COALESCE(a.from_addr, '') = COALESCE(b.from_addr, '')
                  AND COALESCE(a.subject, '') = COALESCE(b.subject, '')
                  AND COALESCE(a.body, '') = COALESCE(b.body, '')
                """
            )
            cur.execute("CREATE UNIQUE INDEX IF NOT EXISTS ux_ins_mail_hosp_msgid ON insurance_mails (hospital_id, message_id)")
        except Exception:
            pass
        conn.commit()
    _ready = True


_EPHEMERAL_INSURANCE_PEPPER = os.urandom(32)


def _fernet():
    pepper_str = os.getenv("SESSION_PEPPER")
    if pepper_str:
        pepper = pepper_str.encode()
    elif os.getenv("APP_ENV", "").strip().lower() == "production":
        raise RuntimeError("SESSION_PEPPER must be set in production for insurance mail encryption")
    else:
        pepper = _EPHEMERAL_INSURANCE_PEPPER
    key = base64.urlsafe_b64encode(hashlib.sha256(b"insurance-mail|" + pepper).digest())
    return Fernet(key)


def _encrypt(plain):
    return _fernet().encrypt(plain.encode()).decode()


def _decrypt(token):
    try:
        return _fernet().decrypt(token.encode()).decode()
    except (InvalidToken, AttributeError):
        return ""


def _load_settings(hospital_id):
    ensure_mail_tables()
    with get_connection() as conn:
        cur = conn.cursor()
        cur.execute("SELECT config, password_enc FROM insurance_mail_settings WHERE hospital_id = ?", (hospital_id,))
        row = cur.fetchone()
    if not row:
        return None, ""
    cfg = row[0] if isinstance(row[0], dict) else json.loads(row[0])
    return cfg, _decrypt(row[1] or "")


def _public(cfg, has_password):
    if not cfg:
        return {"configured": False}
    return {
        "configured": True,
        "fromAddress": cfg.get("fromAddress"),
        "fromName": cfg.get("fromName"),
        "username": cfg.get("username"),
        "smtpHost": cfg.get("smtpHost"),
        "smtpPort": cfg.get("smtpPort"),
        "smtpSecurity": cfg.get("smtpSecurity"),
        "imapHost": cfg.get("imapHost"),
        "imapPort": cfg.get("imapPort"),
        "imapSecurity": cfg.get("imapSecurity"),
        "imapFolder": cfg.get("imapFolder", "INBOX"),
        "passwordSet": bool(has_password),
        "lastTest": cfg.get("lastTest"),
    }


# ---------------------------------------------------------------- SMTP / IMAP
def _smtp_connect(cfg, password, timeout=10):
    host, port = cfg["smtpHost"], int(cfg.get("smtpPort") or 587)
    security = (cfg.get("smtpSecurity") or "starttls").lower()
    ctx = ssl.create_default_context()
    if security == "ssl":
        server = smtplib.SMTP_SSL(host, port, timeout=timeout, context=ctx)
    else:
        server = smtplib.SMTP(host, port, timeout=timeout)
        server.ehlo()
        if security == "starttls":
            server.starttls(context=ctx)
            server.ehlo()
    login_user = (cfg.get("username") or cfg.get("fromAddress") or "").strip()
    if login_user and password:
        server.login(login_user, password)
    return server


def _imap_connect(cfg, password, timeout=10):
    host, port = cfg["imapHost"], int(cfg.get("imapPort") or 993)
    security = (cfg.get("imapSecurity") or "ssl").lower()
    if security == "ssl":
        box = imaplib.IMAP4_SSL(host, port, ssl_context=ssl.create_default_context(), timeout=timeout)
    else:
        box = imaplib.IMAP4(host, port, timeout=timeout)
        if security == "starttls":
            box.starttls(ssl.create_default_context())
    box.login(cfg.get("username") or cfg["fromAddress"], password)
    return box


def _body_text(msg):
    part = msg.get_body(preferencelist=("plain", "html"))
    if part is None:
        return ""
    text = part.get_content()
    if part.get_content_type() == "text/html":
        text = re.sub(r"<(script|style).*?</\1>", "", text, flags=re.S | re.I)
        text = re.sub(r"<br\s*/?>|</p>|</div>", "\n", text, flags=re.I)
        text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\n{3,}", "\n\n", text).strip()


def parse_inbound(raw_bytes, known_outbound_ids):
    """Turn one raw RFC822 message into a record, or None when it does not belong to a case."""
    msg = email.message_from_bytes(raw_bytes, policy=policy.default)
    subject = str(msg.get("Subject") or "")
    refs = " ".join(filter(None, [str(msg.get("In-Reply-To") or ""), str(msg.get("References") or "")]))
    case_id = _extract_case_id(subject)
    if not case_id:
        for mid in re.findall(r"<[^>]+>", refs):
            norm_ref = normalize_msg_id(mid)
            if norm_ref in known_outbound_ids:
                case_id = known_outbound_ids[norm_ref]
                break
            bare_ref = norm_ref.strip("<>")
            if bare_ref in known_outbound_ids:
                case_id = known_outbound_ids[bare_ref]
                break
    if not case_id:
        return None
    try:
        sent_at = parsedate_to_datetime(str(msg.get("Date"))).replace(tzinfo=None)
    except Exception:
        sent_at = None
    return {
        "case_id": case_id,
        "message_id": normalize_msg_id(msg.get("Message-ID"), raw_bytes=raw_bytes),
        "in_reply_to": normalize_msg_id(msg.get("In-Reply-To")) or None,
        "from": str(msg.get("From") or ""),
        "to": str(msg.get("To") or ""),
        "cc": str(msg.get("Cc") or ""),
        "subject": subject,
        "body": _body_text(msg),
        "attachments": [a.get_filename() or "attachment" for a in msg.iter_attachments()],
        "sent_at": sent_at,
    }


def _actor():
    return (getattr(g, "current_user", None) or {}).get("username")


def _norm_core_body(b):
    s = re.sub(r"<[^>]+>", " ", str(b or ""))
    s = re.sub(r"(?m)^>.*$", "", s)
    s = re.sub(r"(?is)on\s+.*?wrote:.*$", "", s)
    s = re.sub(r"(?is)confidentiality notice:?.*$", "", s)
    s = re.sub(r"(?is)regards,?.*$", "", s)
    s = re.sub(r"[^a-zA-Z0-9\s]", " ", s).lower()
    return re.sub(r"\s+", " ", s).strip()


def _is_duplicate_content(case_id, body, existing_bodies_by_case):
    cb = _norm_core_body(body)
    if not cb:
        return False
    for eb in existing_bodies_by_case.get(case_id, ()):
        if cb == eb:
            return True
        if len(cb) >= 60 and len(eb) >= 60 and (cb in eb or eb in cb):
            return True
    return False


def _row_to_mail(r):
    d = dict(r)
    norm_mid = normalize_msg_id(d["message_id"])
    return {
        "id": norm_mid,
        "messageId": norm_mid,
        "caseId": d["case_id"],
        "direction": d["direction"],
        "from": d["from_addr"],
        "to": d["to_addr"],
        "cc": d["cc_addr"],
        "subject": d["subject"],
        "body": d["body"],
        "attachments": d["attachments"] if isinstance(d["attachments"], list) else json.loads(d["attachments"] or "[]"),
        "at": d["sent_at"].isoformat() if d.get("sent_at") else (d["created_at"].isoformat() if d.get("created_at") else None),
        "by": d.get("created_by"),
    }


# ---------------------------------------------------------------- routes
def register_mail_routes(bp):
    @bp.get("/api/insurance-mail/settings")
    @_require_any_permission("billing.read", "billing.claims.write", "patients.insurance.write")
    def mail_settings_get():
        cfg, pw = _load_settings(current_hospital_id())
        return jsonify(_public(cfg, bool(pw)))

    @bp.put("/api/insurance-mail/settings")
    @_require_any_permission("billing.claims.write", "patients.insurance.write")
    def mail_settings_put():
        body = request.get_json(force=True, silent=True) or {}
        required = ["fromAddress", "smtpHost"]
        missing = [k for k in required if not str(body.get(k) or "").strip()]
        if missing:
            return jsonify({"error": "Required: " + ", ".join(missing)}), 400
        if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", body["fromAddress"].strip()):
            return jsonify({"error": "From address is not a valid email address"}), 400
        hospital_id = current_hospital_id()
        old_cfg, old_pw = _load_settings(hospital_id)
        cfg = {
            "fromAddress": body["fromAddress"].strip(),
            "fromName": (body.get("fromName") or "Insurance Desk").strip(),
            # Omitted -> the from address; explicitly blank -> no login (internal relay).
            "username": (str(body["username"]).strip() if "username" in body else body["fromAddress"].strip()),
            "smtpHost": body["smtpHost"].strip(),
            "smtpPort": int(body.get("smtpPort") or 587),
            "smtpSecurity": (body.get("smtpSecurity") or "starttls").lower(),
            "imapHost": (body.get("imapHost") or "").strip(),
            "imapPort": int(body.get("imapPort") or 993),
            "imapSecurity": (body.get("imapSecurity") or "ssl").lower(),
            "imapFolder": (body.get("imapFolder") or "INBOX").strip(),
        }
        if cfg["smtpSecurity"] not in ("ssl", "starttls", "none") or cfg["imapSecurity"] not in ("ssl", "starttls", "none"):
            return jsonify({"error": "security must be ssl, starttls or none"}), 400
        new_pw = body.get("password")
        if isinstance(new_pw, str):
            is_gmail = "gmail.com" in cfg["smtpHost"].lower() or "gmail.com" in cfg["imapHost"].lower()
            if is_gmail and len(new_pw.replace(" ", "")) == 16:
                new_pw = new_pw.replace(" ", "")
        password = new_pw if new_pw else old_pw  # blank keeps the stored password
        ensure_mail_tables()
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                """INSERT INTO insurance_mail_settings (hospital_id, config, password_enc, updated_by)
                   VALUES (?, ?::jsonb, ?, ?)
                   ON CONFLICT (hospital_id) DO UPDATE
                   SET config = EXCLUDED.config, password_enc = EXCLUDED.password_enc,
                       updated_at = CURRENT_TIMESTAMP, updated_by = EXCLUDED.updated_by""",
                (hospital_id, json.dumps(cfg), _encrypt(password) if password else None, _actor()),
            )
            conn.commit()
        log_audit_event("update", "insurance_mail_settings", str(hospital_id), {"host": cfg["smtpHost"], "from": cfg["fromAddress"]})
        return jsonify(_public(cfg, bool(password)))

    @bp.post("/api/insurance-mail/test")
    @_require_any_permission("billing.claims.write", "patients.insurance.write")
    def mail_test():
        """Checks the saved settings: SMTP login, and IMAP login if an IMAP host is set."""
        hospital_id = current_hospital_id()
        cfg, password = _load_settings(hospital_id)
        if not cfg:
            return jsonify({"error": "Save the mailbox settings first"}), 400
        test_to = str((request.get_json(silent=True) or {}).get("to") or "").strip()
        result = {"smtp": {"ok": False}, "imap": {"ok": None}}
        server = None
        try:
            server = _smtp_connect(cfg, password, timeout=8)
            result["smtp"] = {"ok": True}
            if test_to:
                if not re.match(r"^[^\s@]+@[^\s@]+\.[^\s@]+$", test_to):
                    result["smtp"] = {"ok": False, "error": "The test address is not a valid email address"}
                else:
                    try:
                        msg = EmailMessage()
                        msg["From"] = '"%s" <%s>' % (cfg.get("fromName") or "Insurance Desk", cfg["fromAddress"])
                        msg["To"] = test_to
                        msg["Subject"] = "Test email from the hospital insurance desk"
                        msg["Date"] = formatdate(localtime=False)
                        msg["Message-ID"] = make_msgid(domain=cfg["fromAddress"].split("@")[-1])
                        msg.set_content("This is a test message. The insurance mailbox is linked and can send email.")
                        server.send_message(msg, to_addrs=[test_to])
                        result["testSent"] = test_to
                    except Exception as e:  # noqa: BLE001
                        result["smtp"] = {"ok": False, "error": "Connected, but the test email was refused: %s" % str(e)[:260]}
        except smtplib.SMTPAuthenticationError as e:
            result["smtp"] = {"ok": False, "error": "SMTP authentication failed: %s" % str(e)[:260]}
        except (TimeoutError, OSError, ssl.SSLError) as e:
            result["smtp"] = {"ok": False, "error": "SMTP connection failed or timed out: %s" % str(e)[:260]}
        except Exception as e:  # noqa: BLE001 - report any connection problem to the user
            result["smtp"] = {"ok": False, "error": str(e)[:300]}
        finally:
            if server is not None:
                try:
                    server.quit()
                except Exception:  # noqa: BLE001
                    pass
        if cfg.get("imapHost"):
            box = None
            try:
                box = _imap_connect(cfg, password, timeout=8)
                status, _ = box.select(cfg.get("imapFolder") or "INBOX", readonly=True)
                result["imap"] = {"ok": status == "OK"}
            except imaplib.IMAP4.error as e:
                result["imap"] = {"ok": False, "error": "IMAP authentication/folder failed: %s" % str(e)[:260]}
            except (TimeoutError, OSError, ssl.SSLError) as e:
                result["imap"] = {"ok": False, "error": "IMAP connection failed or timed out: %s" % str(e)[:260]}
            except Exception as e:  # noqa: BLE001
                result["imap"] = {"ok": False, "error": str(e)[:300]}
            finally:
                if box is not None:
                    try:
                        box.logout()
                    except Exception:  # noqa: BLE001
                        pass
        cfg["lastTest"] = {"at": formatdate(localtime=False), "smtp": result["smtp"]["ok"], "imap": result["imap"]["ok"]}
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute("UPDATE insurance_mail_settings SET config = ?::jsonb WHERE hospital_id = ?", (json.dumps(cfg), hospital_id))
            conn.commit()
        return jsonify(result)

    @bp.post("/api/insurance-mail/send")
    @_require_any_permission("billing.claims.write", "patients.insurance.write")
    def mail_send():
        body = request.get_json(force=True, silent=True) or {}
        case_id = str(body.get("caseId") or "").strip()
        to = [a.strip() for a in re.split(r"[;,]", str(body.get("to") or "")) if a.strip()]
        cc = [a.strip() for a in re.split(r"[;,]", str(body.get("cc") or "")) if a.strip()]
        subject = str(body.get("subject") or "").strip()
        text = str(body.get("body") or "")
        html_body = str(body.get("html") or "").strip()
        if not case_id or not CASE_TAG.fullmatch("[" + case_id + "]"):
            return jsonify({"error": "caseId is required (like CLM-2026-12345)"}), 400
        addr = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]+$")
        if not to or not all(addr.match(a) for a in to + cc):
            return jsonify({"error": "Enter valid recipient email addresses"}), 400
        if not subject or not text.strip():
            return jsonify({"error": "Subject and message are required"}), 400
        hospital_id = current_hospital_id()
        cfg, password = _load_settings(hospital_id)
        if not cfg:
            return jsonify({"error": "The hospital mailbox is not connected"}), 409
        # The case tag is what lets the insurer's reply find its way back to this case.
        if "[" + case_id + "]" not in subject:
            subject = "[%s] %s" % (case_id, subject)
        msg = EmailMessage()
        msg["From"] = '"%s" <%s>' % (cfg.get("fromName") or "Insurance Desk", cfg["fromAddress"])
        msg["To"] = ", ".join(to)
        if cc:
            msg["Cc"] = ", ".join(cc)
        msg["Subject"] = subject
        msg["Date"] = formatdate(localtime=False)
        domain = cfg["fromAddress"].split("@")[-1]
        message_id = normalize_msg_id(make_msgid(domain=domain))
        msg["Message-ID"] = message_id
        msg["X-HospAI-Case"] = case_id
        msg.set_content(text)
        if html_body:
            msg.add_alternative(html_body, subtype="html")
            inline_images = body.get("inlineImages") or []
            if inline_images:
                html_part = msg.get_payload()[-1]
                for img in inline_images:
                    cid = str(img.get("cid") or "").strip().strip("<>")
                    if not cid:
                        continue
                    try:
                        img_data = base64.b64decode(img.get("contentBase64") or "", validate=True)
                    except Exception:  # noqa: BLE001
                        continue
                    img_name = os.path.basename(str(img.get("name") or "inline.png"))
                    img_type = str(img.get("type") or "image/png")
                    maintype, _, subtype = img_type.partition("/")
                    if maintype == "image":
                        html_part.add_related(
                            img_data,
                            maintype="image",
                            subtype=subtype or "png",
                            cid=f"<{cid}>",
                            disposition="inline",
                            filename=img_name,
                        )
        total, names = 0, []
        for att in body.get("attachments") or []:
            try:
                data = base64.b64decode(att.get("contentBase64") or "", validate=True)
            except Exception:  # noqa: BLE001
                return jsonify({"error": "Attachment %s is not valid" % att.get("name")}), 400
            total += len(data)
            if total > MAX_ATTACHMENT_BYTES:
                return jsonify({"error": "Attachments are over 15 MB in total"}), 413
            name = os.path.basename(str(att.get("name") or "attachment"))
            ctype = str(att.get("type") or "application/octet-stream")
            maintype, _, subtype = ctype.partition("/")
            msg.add_attachment(data, maintype=maintype or "application", subtype=subtype or "octet-stream", filename=name)
            names.append(name)
        sent_at_dt = __import__("datetime").datetime.now(__import__("datetime").timezone.utc).replace(tzinfo=None)
        smtp_response = "250 Accepted by SMTP server"
        try:
            server = _smtp_connect(cfg, password, timeout=15)
            try:
                refused = server.send_message(msg, to_addrs=to + cc)
                if refused:
                    refused_str = "; ".join(f"{addr}: {err[0]} {err[1]!r}" for addr, err in refused.items())
                    return jsonify({"error": f"SMTP server refused recipient(s): {refused_str[:260]}"}), 502
            finally:
                try:
                    server.quit()
                except Exception:
                    pass
        except smtplib.SMTPAuthenticationError as e:
            return jsonify({"error": f"SMTP authentication failed: {str(e)[:260]}"}), 502
        except (TimeoutError, OSError, ssl.SSLError) as e:
            return jsonify({"error": f"SMTP connection failed or timed out: {str(e)[:260]}"}), 502
        except Exception as e:  # noqa: BLE001
            return jsonify({"error": "The mail server refused the message: %s" % str(e)[:300]}), 502
        ensure_mail_tables()
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                """INSERT INTO insurance_mails
                   (hospital_id, case_id, direction, message_id, from_addr, to_addr, cc_addr, subject, body, attachments, sent_at, created_by)
                   VALUES (?, ?, 'out', ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?)
                   ON CONFLICT (hospital_id, message_id) DO NOTHING""",
                (hospital_id, case_id, message_id, cfg["fromAddress"], ", ".join(to), ", ".join(cc), subject, text, json.dumps(names), sent_at_dt, _actor()),
            )
            conn.commit()
        log_audit_event("send", "insurance_mail", case_id, {"to": to, "subject": subject, "attachments": names, "messageId": message_id})
        return jsonify({
            "ok": True,
            "messageId": message_id,
            "subject": subject,
            "from": cfg["fromAddress"],
            "attachments": names,
            "deliveryStatus": "Sent",
            "smtpResponse": smtp_response,
            "sentAt": sent_at_dt.isoformat() + "Z",
        })

    @bp.post("/api/insurance-mail/sync")
    @_require_any_permission("billing.claims.write", "patients.insurance.write")
    def mail_sync():
        """Read the inbox (read-only) and keep only replies that belong to an insurance case."""
        hospital_id = current_hospital_id()
        cfg, password = _load_settings(hospital_id)
        if not cfg or not cfg.get("imapHost"):
            return jsonify({"error": "Add the IMAP server in the mailbox settings to receive replies"}), 409
        days = max(1, min(60, int((request.get_json(silent=True) or {}).get("days") or 14)))
        ensure_mail_tables()
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute("SELECT message_id, case_id, direction, body FROM insurance_mails WHERE hospital_id = ?", (hospital_id,))
            all_known = cur.fetchall()
            known_ids = {normalize_msg_id(r[0]): r[1] for r in all_known if r[0]}
            have = {normalize_msg_id(r[0]) for r in all_known if r[0]}
            have_bare = {r[0].strip("<>").strip() for r in all_known if r[0] and r[0].strip("<>").strip()}
            existing_bodies_by_case = {}
            for r in all_known:
                if (r[2] or "in").lower() == "in" and r[1] and r[3]:
                    cb = _norm_core_body(r[3])
                    if cb:
                        existing_bodies_by_case.setdefault(r[1], []).append(cb)
        scanned = ignored = 0
        new_rows = []
        try:
            box = _imap_connect(cfg, password, timeout=20)
            box.select(cfg.get("imapFolder") or "INBOX", readonly=True)
            since = (__import__("datetime").date.today() - __import__("datetime").timedelta(days=days)).strftime("%d-%b-%Y")
            status, data = box.search(None, "SINCE", since)
            ids = (data[0].split() if status == "OK" and data and data[0] else [])[-200:]
            matching_nums = []
            if ids:
                # Batch-fetch headers first so scanning 100+ inbox messages takes <1s instead of 30s+
                msg_set = b",".join(ids)
                h_status, h_parts = box.fetch(msg_set, "(BODY.PEEK[HEADER.FIELDS (SUBJECT MESSAGE-ID IN-REPLY-TO REFERENCES)])")
                if h_status == "OK" and h_parts:
                    for item in h_parts:
                        if not isinstance(item, tuple) or len(item) < 2:
                            continue
                        seq_match = re.match(rb"(\d+)\s+\(", item[0])
                        if not seq_match:
                            continue
                        seq_num = seq_match.group(1)
                        scanned += 1
                        hdr = email.message_from_bytes(item[1], policy=policy.default)
                        subj = str(hdr.get("Subject") or "")
                        mid = normalize_msg_id(hdr.get("Message-ID") or "")
                        bare_mid = mid.strip("<>")
                        refs = " ".join(filter(None, [str(hdr.get("In-Reply-To") or ""), str(hdr.get("References") or "")]))
                        matched_case = _extract_case_id(subj) is not None or any(
                            normalize_msg_id(m_id) in known_ids or m_id.strip("<>") in known_ids
                            for m_id in re.findall(r"<[^>]+>", refs)
                        )
                        if not matched_case:
                            ignored += 1
                            continue
                        if mid and (mid in have or bare_mid in have_bare):
                            continue
                        matching_nums.append(seq_num)
            for num in matching_nums:
                status, parts = box.fetch(num, "(BODY.PEEK[])")  # PEEK: never marks mail as read
                if status != "OK" or not parts or not isinstance(parts[0], tuple):
                    continue
                rec = parse_inbound(parts[0][1], known_ids)
                if not rec:
                    ignored += 1
                    continue
                bare_rec_mid = rec["message_id"].strip("<>")
                if rec["message_id"] in have or bare_rec_mid in have_bare:
                    continue
                if _is_duplicate_content(rec["case_id"], rec["body"], existing_bodies_by_case):
                    have.add(rec["message_id"])
                    have_bare.add(bare_rec_mid)
                    continue
                new_rows.append(rec)
                have.add(rec["message_id"])
                have_bare.add(bare_rec_mid)
                known_ids[rec["message_id"]] = rec["case_id"]
                cb = _norm_core_body(rec["body"])
                if cb:
                    existing_bodies_by_case.setdefault(rec["case_id"], []).append(cb)
            box.logout()
        except imaplib.IMAP4.error as e:
            return jsonify({"error": "IMAP authentication or folder error: %s" % str(e)[:260]}), 502
        except (TimeoutError, OSError, ssl.SSLError) as e:
            return jsonify({"error": "IMAP connection failed or timed out: %s" % str(e)[:260]}), 502
        except Exception as e:  # noqa: BLE001
            return jsonify({"error": "Could not read the mailbox: %s" % str(e)[:300]}), 502
        saved = []
        if new_rows:
            with get_connection() as conn:
                cur = conn.cursor()
                for r in new_rows:
                    cur.execute(
                        """INSERT INTO insurance_mails
                           (hospital_id, case_id, direction, message_id, in_reply_to, from_addr, to_addr, cc_addr, subject, body, attachments, sent_at, created_by)
                           VALUES (?, ?, 'in', ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, 'mailbox-sync')
                           ON CONFLICT (hospital_id, message_id) DO NOTHING
                           RETURNING id""",
                        (hospital_id, r["case_id"], r["message_id"], r["in_reply_to"], r["from"], r["to"], r["cc"],
                         r["subject"], r["body"], json.dumps(r["attachments"]), r["sent_at"]),
                    )
                    inserted_row = cur.fetchone()
                    if inserted_row:
                        saved.append({
                            "id": r["message_id"],
                            "messageId": r["message_id"],
                            "caseId": r["case_id"],
                            "from": r["from"],
                            "subject": r["subject"],
                            "body": r["body"],
                            "attachments": r["attachments"],
                            "at": r["sent_at"].isoformat() if r["sent_at"] else None
                        })
                conn.commit()
        log_audit_event("sync", "insurance_mail", None, {"scanned": scanned, "new": len(saved), "ignored": ignored})
        return jsonify({"scanned": scanned, "ignored": ignored, "new": saved})

    @bp.get("/api/insurance-mail/messages")
    @_require_any_permission("billing.read", "billing.claims.write", "patients.insurance.write")
    def mail_messages():
        case_id = request.args.get("caseId")
        ensure_mail_tables()
        clauses, params = ["hospital_id = ?"], [current_hospital_id()]
        if case_id:
            clauses.append("case_id = ?")
            params.append(case_id)
        with get_connection() as conn:
            cur = conn.cursor()
            cur.execute(
                "SELECT * FROM insurance_mails WHERE %s ORDER BY COALESCE(sent_at, created_at) DESC LIMIT 500" % " AND ".join(clauses),
                tuple(params),
            )
            rows = cur.fetchall()
        seen_mids = set()
        seen_sigs = set()
        seen_bodies_by_case = {}
        deduped = []
        for r in rows:
            m = _row_to_mail(r)
            mid = normalize_msg_id(m.get("messageId") or m.get("id"))
            sig = (
                m.get("caseId"),
                m.get("direction"),
                (m.get("subject") or "").strip().lower(),
                (m.get("body") or "").strip().replace("\r\n", "\n"),
            )
            if mid and mid in seen_mids:
                continue
            if sig in seen_sigs:
                continue
            if (m.get("direction") or "in").lower() == "in" and _is_duplicate_content(m.get("caseId"), m.get("body"), seen_bodies_by_case):
                continue
            if mid:
                seen_mids.add(mid)
            seen_sigs.add(sig)
            if (m.get("direction") or "in").lower() == "in" and m.get("caseId"):
                cb = _norm_core_body(m.get("body"))
                if cb:
                    seen_bodies_by_case.setdefault(m.get("caseId"), []).append(cb)
            deduped.append(m)
        return jsonify({"messages": deduped})
