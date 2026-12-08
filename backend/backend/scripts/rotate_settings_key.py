"""One-off key rotation script for admin-stored secrets encrypted with SETTINGS_ENCRYPTION_KEY.

Usage:
    python scripts/rotate_settings_key.py --old-key <OLD_FERNET_KEY> --new-key <NEW_FERNET_KEY> [--dry-run]
"""
import argparse
import os
import sys

from cryptography.fernet import Fernet, InvalidToken

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))


def rotate_secrets(old_key: str, new_key: str, dry_run: bool = False) -> dict:
    """Re-encrypt stored Fernet secrets from old_key to new_key."""
    from utils.database import get_connection, tables_exist

    old_fernet = Fernet(old_key.strip().encode())
    new_fernet = Fernet(new_key.strip().encode())

    targets = [
        ("whatsapp_settings", "id", "auth_token_encrypted"),
        ("user_mfa", "id", "totp_secret_encrypted"),
    ]

    rotated = 0
    skipped = 0
    errors = 0

    with get_connection() as conn:
        cur = conn.cursor()
        for table, id_col, secret_col in targets:
            if not tables_exist(cur, table):
                continue
            cur.execute(
                f"SELECT {id_col}, {secret_col} FROM {table} "
                f"WHERE {secret_col} IS NOT NULL AND {secret_col} != ''"
            )
            rows = cur.fetchall()
            for row in rows:
                row_id = row[id_col] if isinstance(row, dict) else row[0]
                ciphertext = row[secret_col] if isinstance(row, dict) else row[1]
                try:
                    plaintext = old_fernet.decrypt(str(ciphertext).encode())
                except InvalidToken:
                    # Might already be encrypted with new_key
                    try:
                        new_fernet.decrypt(str(ciphertext).encode())
                        skipped += 1
                        continue
                    except InvalidToken:
                        errors += 1
                        continue
                new_ciphertext = new_fernet.encrypt(plaintext).decode()
                if not dry_run:
                    cur.execute(
                        f"UPDATE {table} SET {secret_col} = ? WHERE {id_col} = ?",
                        (new_ciphertext, row_id),
                    )
                rotated += 1
        if not dry_run:
            conn.commit()

    return {"rotated": rotated, "skipped": skipped, "errors": errors, "dry_run": dry_run}


def main() -> int:
    parser = argparse.ArgumentParser(description="Rotate SETTINGS_ENCRYPTION_KEY for stored DB secrets.")
    parser.add_argument("--old-key", required=True, help="Previous Fernet key")
    parser.add_argument("--new-key", required=True, help="New Fernet key")
    parser.add_argument("--dry-run", action="store_true", help="Decrypt and validate without writing changes")
    args = parser.parse_args()

    result = rotate_secrets(args.old_key, args.new_key, dry_run=args.dry_run)
    print(f"Rotation complete: {result}")
    return 1 if result["errors"] > 0 else 0


if __name__ == "__main__":
    raise SystemExit(main())
