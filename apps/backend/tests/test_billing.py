from types import SimpleNamespace

from app.routers.billing import apply_subscription_event


def org(**kw):
    base = dict(stripe_customer_id=None, stripe_subscription_id=None, subscription_status="trialing")
    base.update(kw)
    return SimpleNamespace(**base)


def test_checkout_completed_activates_and_links_customer():
    o = org()
    apply_subscription_event(o, "checkout.session.completed", {"customer": "cus_1", "subscription": "sub_1", "payment_status": "paid"})
    assert (o.stripe_customer_id, o.stripe_subscription_id, o.subscription_status) == ("cus_1", "sub_1", "active")


def test_unpaid_checkout_does_not_activate():
    o = org()
    apply_subscription_event(o, "checkout.session.completed", {"customer": "cus_1", "payment_status": "unpaid"})
    assert o.subscription_status == "trialing"


def test_subscription_status_mapping_and_cancellation():
    o = org(subscription_status="active")
    apply_subscription_event(o, "customer.subscription.updated", {"id": "sub_2", "status": "past_due"})
    assert o.subscription_status == "past_due" and o.stripe_subscription_id == "sub_2"
    apply_subscription_event(o, "customer.subscription.updated", {"id": "sub_2", "status": "active"})
    assert o.subscription_status == "active"
    apply_subscription_event(o, "customer.subscription.deleted", {"id": "sub_2"})
    assert o.subscription_status == "canceled"


def test_unknown_stripe_status_leaves_state_alone():
    o = org(subscription_status="active")
    apply_subscription_event(o, "customer.subscription.updated", {"id": "s", "status": "something_new"})
    assert o.subscription_status == "active"
