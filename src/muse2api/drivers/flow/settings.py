"""Settings of the Google Flow image driver (``MUSE2API_FLOW_*``), kept apart from the main
settings so the muse.ai driver and its configuration are untouched."""

from __future__ import annotations

from pydantic_settings import BaseSettings, SettingsConfigDict


class FlowSettings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="MUSE2API_FLOW_", env_file=".env", extra="ignore")

    enabled: bool = False
    # A Chrome started by the operator with --remote-debugging-port and its own profile, signed
    # in to Google once by hand; the driver never signs in.
    cdp_port: int = 19220
    site_url: str = "https://flow.google.com"
    image_timeout: float = 300.0
    # Upload and composer steps; each waits at most this long for the page to react.
    step_timeout: float = 30.0
