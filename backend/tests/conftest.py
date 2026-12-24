import pytest


@pytest.fixture(autouse=True)
def _never_touch_the_real_keychain(monkeypatch):
    monkeypatch.setenv("JOBPILOT_KEY_STORE", "file")
