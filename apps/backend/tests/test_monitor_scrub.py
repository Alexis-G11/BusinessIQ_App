from app.services.monitor import scrub, scrub_where


def test_scrub_removes_personal_and_financial_details():
    msg = scrub(
        "insert failed for jane@example.com paid RWF 1,500,000 phone +250798978475 "
        "token eyJhbGciOiJ.eyJzdWIiOiIx.sig key sk-ant-abcdefghijk "
        "[SQL: INSERT INTO sales VALUES ('Rice')] [parameters: ('Rice', 150000)]"
    )
    for leaked in ("jane", "1,500", "798978475", "eyJ", "sk-ant", "Rice", "SQL", "150000"):
        assert leaked not in msg
    assert "<email>" in msg and "<token>" in msg


def test_scrub_hides_database_passwords_and_ids():
    msg = scrub("connect postgresql://postgres.abc:SuperSecret@aws-0.pooler.supabase.com:6543/postgres failed")
    assert "SuperSecret" not in msg
    assert scrub_where("/api/v1/products/02a9bfa3-4027-417c-8d67-8aaaaaaaaaaa?search=rice") == "/api/v1/products/<id>"


def test_scrub_keeps_messages_short():
    assert len(scrub("x" * 5000)) <= 300
    assert scrub("") == "(no message)"
