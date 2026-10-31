"""Google Flow image models: routing past the account pool, model and reference checks.
The browser steps themselves are checked live (MuseStudio evidence 2026-10-31-flow-probe)."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from muse2api.app import create_app
from muse2api.drivers.base import DriverCapabilities, ImageRequest, MediaResult, MuseDriver
from muse2api.drivers.flow.driver import FLOW_MODELS, MAX_REFERENCES, FlowDriver, aspect_of
from muse2api.drivers.flow.settings import FlowSettings
from muse2api.drivers.mock import MockDriver
from muse2api.errors import InvalidRequest

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16
DATA_URI = "data:image/png;base64,iVBORw0KGgoAAAAAAAAAAAAAAAAAAAA="


class FakeFlow(MuseDriver):
    name = "flow"
    requires_account = False
    capabilities = DriverCapabilities(image=True)

    def __init__(self) -> None:
        self.calls: list[ImageRequest] = []

    async def chat_stream(self, account, req):  # pragma: no cover - never called
        yield ""

    async def generate_image(self, account, req: ImageRequest) -> list[MediaResult]:
        self.calls.append(req)
        return [MediaResult(data=PNG, mime="image/png", kind="image")]


@pytest.mark.parametrize(("size", "aspect"), [
    ("16:9", "16:9"), ("9:16", "9:16"), ("1920x1080", "16:9"), ("1024x1024", "1:1"),
    ("1080x1440", "3:4"), (None, "16:9"), ("bogus", "16:9"),
])
def test_aspect_of_maps_sizes_to_flow_buttons(size, aspect) -> None:
    assert aspect_of(size) == aspect


def test_flow_models_route_to_the_flow_driver_without_an_account(settings, auth) -> None:
    flow = FakeFlow()
    app = create_app(settings, MockDriver(delay=0), image_drivers=dict.fromkeys(FLOW_MODELS, flow))
    with TestClient(app) as client:
        # No muse.ai account exists, yet the Flow image succeeds; more references than muse.ai takes.
        r = client.post("/v1/images/generations", headers=auth,
                        json={"model": "flow-image-pro", "prompt": "Conan", "size": "16:9",
                              "image": [DATA_URI] * 6, "response_format": "b64_json"})
    assert r.status_code == 200, r.text
    assert [c.model for c in flow.calls] == ["flow-image-pro"]
    assert len(flow.calls[0].reference_images) == 6


def test_a_flow_model_is_refused_when_the_flow_driver_is_off(client, auth) -> None:
    r = client.post("/v1/images/generations", headers=auth, json={"model": "flow-image", "prompt": "x"})
    assert r.status_code == 400
    assert "MUSE2API_FLOW_ENABLED" in r.json()["error"]["message"]


async def test_the_flow_driver_refuses_other_models_and_too_many_references() -> None:
    driver = FlowDriver(FlowSettings(_env_file=None, enabled=True))
    with pytest.raises(InvalidRequest):
        await driver.generate_image(None, ImageRequest(prompt="x", model="muse-image"))
    from muse2api.drivers.base import InputImage

    too_many = [InputImage(PNG)] * (MAX_REFERENCES + 1)
    with pytest.raises(InvalidRequest):
        await driver.generate_image(None, ImageRequest(prompt="x", model="flow-image", reference_images=too_many))
