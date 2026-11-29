import unittest

from app.schemas.auth import SignUpRequest
from app.schemas.organizations import OrganizationCreate


class OrganizationDefaultTests(unittest.TestCase):
    def test_signup_defaults_to_rwanda_launch_configuration(self):
        request = SignUpRequest(
            full_name="Rwanda Owner",
            phone_number="+250788123456",
            email="owner@example.com",
            password="Business12345",
            business_name="Example Shop",
        )
        self.assertEqual(request.country, "RW")
        self.assertEqual(request.currency, "rwf")
        self.assertEqual(request.timezone, "Africa/Kigali")

    def test_additional_business_defaults_to_rwanda_launch_configuration(self):
        organization = OrganizationCreate(name="Second Shop")
        self.assertEqual(organization.country, "RW")
        self.assertEqual(organization.currency, "rwf")
        self.assertEqual(organization.timezone, "Africa/Kigali")

    def test_explicit_business_locale_is_preserved(self):
        organization = OrganizationCreate(
            name="London Shop",
            country="GB",
            currency="GBP",
            timezone="Europe/London",
        )
        self.assertEqual(organization.country, "GB")
        self.assertEqual(organization.currency, "gbp")
        self.assertEqual(organization.timezone, "Europe/London")


if __name__ == "__main__":
    unittest.main()


def test_signup_no_longer_requires_a_business():
    from app.schemas.auth import SignUpRequest

    request = SignUpRequest(
        full_name="Ada Owner",
        phone_number="+447700900123",
        email="ada@example.com",
        password="Business12345",
    )
    assert request.business_name is None


def test_worldwide_currencies_with_correct_decimals():
    import pytest

    from app.money import currency_exponent
    from app.schemas.organizations import OrganizationCreate

    assert OrganizationCreate(name="Tokyo Shop", currency="JPY").currency == "jpy"
    assert currency_exponent("JPY") == 0 and currency_exponent("BRL") == 2
    with pytest.raises(ValueError):
        OrganizationCreate(name="Kuwait Shop", currency="KWD")


def test_supabase_signup_without_business_name(monkeypatch):
    """Sign-up no longer collects a business; the Supabase call must not assume one."""
    from app.routers import auth as auth_router
    from app.schemas.auth import SignUpRequest

    sent = {}

    class FakeAuth:
        def sign_up(self, credentials):
            sent.update(credentials)
            return "ok"

    class FakeClient:
        auth = FakeAuth()

    monkeypatch.setattr(auth_router, "create_client", lambda *a, **k: FakeClient())
    payload = SignUpRequest(email="new@example.com", password="Str0ngPassw0rd", full_name="  Ada Owner ", phone_number="+14155550100")
    assert auth_router._create_supabase_user(payload, "new@example.com") == "ok"
    assert sent["options"]["data"]["full_name"] == "Ada Owner"
    assert sent["options"]["data"]["business_name"] is None


def test_http_libraries_never_log_headers():
    import logging
    import app.main  # noqa: F401  (applies logging config)

    for name in ("httpcore", "hpack", "httpx"):
        assert logging.getLogger(name).getEffectiveLevel() >= logging.WARNING
