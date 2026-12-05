from __future__ import annotations

from ..config import Settings
from .base import MuseDriver


def create_driver(settings: Settings) -> MuseDriver:
    """Instantiate the driver selected by ``MUSE2API_DRIVER``. Imports are lazy so that
    optional heavy dependencies of one driver never affect the others."""
    if settings.driver == "mock":
        from .mock import MockDriver  # noqa: PLC0415 - lazy: avoid optional deps

        return MockDriver()
    if settings.driver == "browser":
        from .browser.driver import BrowserDriver  # noqa: PLC0415 - lazy: avoid optional deps

        return BrowserDriver(settings)
    if settings.driver == "http":
        from .http.driver import HttpDriver  # noqa: PLC0415 - lazy: avoid optional deps

        return HttpDriver(settings)
    message = f"unknown driver: {settings.driver}"
    raise ValueError(message)


def create_image_drivers() -> dict[str, MuseDriver]:
    """Image models served apart from the main driver: Google Flow when
    ``MUSE2API_FLOW_ENABLED`` is set (one driver for all ``flow-*`` models)."""
    from .flow.settings import FlowSettings

    flow_settings = FlowSettings()
    if not flow_settings.enabled:
        return {}
    from .flow.driver import FLOW_MODELS, FlowDriver

    flow = FlowDriver(flow_settings)
    return dict.fromkeys(FLOW_MODELS, flow)
