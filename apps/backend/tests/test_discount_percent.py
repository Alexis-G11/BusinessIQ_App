from decimal import Decimal

import pytest
from fastapi import HTTPException

from app.services.sales_service import percent_discount


def test_percent_discount_rounds_to_what_the_currency_shows():
    assert percent_discount(1_000_000, Decimal("10"), 0) == 100_000      # RWF 10,000 at 10% = RWF 1,000
    assert percent_discount(1_234_567, Decimal("12.5"), 0) == 154_300    # whole francs
    assert percent_discount(1_999, Decimal("15"), 2) == 300               # USD 19.99 at 15% = USD 3.00
    assert percent_discount(500_000, Decimal("100"), 0) == 500_000


def test_percent_discount_must_be_0_to_100():
    with pytest.raises(HTTPException):
        percent_discount(1000, Decimal("101"), 0)
