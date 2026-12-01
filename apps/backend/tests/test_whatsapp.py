"""WhatsApp helpers that need no database."""
import hashlib
import hmac

from app.config import settings
from app.services import whatsapp as wa


def test_signature_check(monkeypatch):
    monkeypatch.setattr(settings, "whatsapp_app_secret", "s3cret")
    body = b'{"entry":[]}'
    good = "sha256=" + hmac.new(b"s3cret", body, hashlib.sha256).hexdigest()
    assert wa.valid_signature(body, good)
    assert not wa.valid_signature(body + b" ", good)
    assert not wa.valid_signature(body, None)
    assert not wa.valid_signature(body, good.replace("sha256=", "sha1="))


def test_money_and_amounts():
    assert wa.to_cents(1500, 0) == 150000          # RWF has no decimals
    assert wa.to_cents(1499.6, 0) == 150000
    assert wa.to_cents(12.345, 2) == 1234 or wa.to_cents(12.345, 2) == 1235
    assert wa.money(150000, "rwf", 0) == "RWF 1,500"
    assert wa.money(123456, "usd", 2) == "USD 1,234.56"


def test_text_helpers():
    assert wa.digits("+250 788-000 111") == "250788000111"
    assert wa.mask("250788000111") == "+250 ••• ••• 111"
    assert wa.whatsapp_markdown("## Hi\n**bold** text") == "Hi\n*bold* text"
    assert wa.code_hash("123456") != wa.code_hash("123457")


def test_product_scoring_prefers_the_named_product():
    assert wa._score("cooking oil", "Cooking Oil 5L") > wa._score("cooking oil", "Olive Oil 1L")
    assert wa._score("sugar", "White sugar 1kg") > 0.5
    assert wa._score("sugar", "Cooking Oil 5L") < 0.4


def test_whatsapp_off_until_fully_configured(monkeypatch):
    for k in ("whatsapp_token", "whatsapp_phone_number_id", "whatsapp_verify_token", "whatsapp_app_secret"):
        monkeypatch.setattr(settings, k, "x")
    assert settings.whatsapp_enabled
    monkeypatch.setattr(settings, "whatsapp_app_secret", " ")
    assert not settings.whatsapp_enabled
