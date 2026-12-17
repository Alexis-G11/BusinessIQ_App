from fastapi.testclient import TestClient

from app.main import app

BASE = {"full_name": "Test User", "phone_number": "+250788123456", "email": "t@example.com"}


def test_rejected_forms_send_one_plain_sentence_not_a_list():
    c = TestClient(app)
    r = c.post("/api/v1/auth/signup", json={**BASE, "password": "Password123"})
    assert r.status_code == 422 and r.json()["detail"] == "This password is too common; choose another one."
    r = c.post("/api/v1/auth/signup", json={**BASE, "password": "Short1a"})
    assert r.json()["detail"] == "Password must be at least 10 characters."
    r = c.post("/api/v1/auth/signup", json={**BASE, "email": "nope", "password": "Kigali@2026!"})
    assert r.json()["detail"] == "Enter a valid email address."
    assert isinstance(r.json()["errors"], list)   # the details are still there for tools


def test_passwords_with_symbols_pass_the_checks():
    from app.schemas.auth import SignUpRequest
    for pw in ["Kigali@2026!", "Pass#word123", "Abc$%^&*12345", "Mon€y2026Rw", 'Ab1"quote\'x9z']:
        SignUpRequest(password=pw, **BASE)
