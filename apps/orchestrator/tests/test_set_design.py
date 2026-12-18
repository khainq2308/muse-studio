"""Set design of a location (P2 of docs/research/2026-12-11-set-design-workflow.md): wall-by-wall layout,
floor plan, cameras and their views, and how a shot taken from a camera draws its first frame."""
from __future__ import annotations

import pytest
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from tests.test_reference_images import DONE, FakeImageProvider, _bible, _Pool, _run, _setup, _shots
from muse_orchestrator.core.database import get_db
from muse_orchestrator.main import app
from muse_orchestrator.models.domain import Asset, Base
from muse_orchestrator.services.set_design import (
    SetCamera,
    SetDesign,
    behind_camera_issues,
    camera_fit,
    camera_view_items,
    camera_sentence,
    carry_set,
    floor_plan_prompt,
    position_text,
    remap_set_assets,
    set_asset_ids,
    set_view_prompt,
    suggest_camera,
    walls_layout,
)


@pytest.fixture()
async def env(tmp_path):
    # As in test_reference_images: a file database, so the worker and the API use separate connections.
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'set_design.sqlite3'}", future=True)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(bind=engine, class_=AsyncSession, expire_on_commit=False)

    async def override_get_db():
        async with maker() as session:
            yield session

    previous_pool = getattr(app.state, "arq_pool", None)
    pool = _Pool()
    app.state.arq_pool = pool
    app.dependency_overrides[get_db] = override_get_db
    try:
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://testserver") as client:
            yield client, maker, pool
    finally:
        app.dependency_overrides.clear()
        app.state.arq_pool = previous_pool
        await engine.dispose()

LIBRARY = SetDesign(walls={
    "north": "one tall window; the oak desk with a green desk lamp",
    "west": "tall bookshelves; ONE leather armchair",
    "north_east": "stone fireplace",
    "east": "framed pictures and a small side table",
    "south": "the single wooden entrance door",
})


def _camera(facing: str, **fields) -> SetCamera:
    return SetCamera(id="cam_0000000a", label="C2", facing=facing, **fields)


# --- words (pure) -------------------------------------------------------------------------------


def test_the_layout_is_said_in_compass_order() -> None:
    assert walls_layout(LIBRARY) == (
        "NORTH wall: one tall window; the oak desk with a green desk lamp. NORTH-EAST corner: stone fireplace. "
        "EAST wall: framed pictures and a small side table. SOUTH wall: the single wooden entrance door. "
        "WEST wall: tall bookshelves; ONE leather armchair"
    )


def test_a_reverse_camera_says_what_is_ahead_beside_and_behind_it() -> None:
    # The P0 sentence that turned the view around (3/3 against 1/4 without it).
    sentence = camera_sentence(LIBRARY, _camera("south", position="near the middle of the NORTH wall"))
    assert sentence.startswith(
        "Camera C2 stands near the middle of the NORTH wall and looks SOUTH, at eye level, with a normal lens.")
    assert "Straight ahead is the SOUTH wall: the single wooden entrance door." in sentence
    assert "On the screen-left is the EAST wall: framed pictures and a small side table." in sentence
    assert "On the screen-right is the WEST wall: tall bookshelves; ONE leather armchair." in sentence
    assert "Close to the camera at the left edge, partly visible: the NORTH-EAST corner: stone fireplace." in sentence
    assert sentence.endswith("Behind the camera, not visible: the NORTH wall: one tall window; the oak desk with a green desk lamp.")


def test_a_diagonal_camera_puts_the_two_walls_of_its_corner_ahead() -> None:
    sentence = camera_sentence(LIBRARY, _camera("north_east", height="high", lens="wide"))
    assert "looks NORTH-EAST, from high up, looking slightly down, with a wide lens." in sentence
    assert "Straight ahead is the NORTH-EAST corner: stone fireplace." in sentence
    assert "Ahead on the screen-left is the NORTH wall" in sentence
    assert "Ahead on the screen-right is the EAST wall" in sentence
    # Nothing stands in the south-west corner, so nothing is said behind the camera.
    assert "Behind the camera" not in sentence


SHOP = SetDesign(walls={
    "south": "the entrance door; a coat rack on the east side of the door; a sea map on the west side of the door",
    "west": "a long counter with the stove at the north end and the fridge at the south end",
    "north": "a round window; a north-east facing shelf of violins",
})


def test_compass_words_inside_a_wall_are_said_as_the_camera_sees_them() -> None:
    # 2026-12-17: facing SOUTH, "on the east side of the door" came out on the right of the door.
    south = camera_sentence(SHOP, _camera("south"))
    assert ("Straight ahead is the SOUTH wall: the entrance door; a coat rack on the screen-left (east) side of "
            "the door; a sea map on the screen-right (west) side of the door.") in south
    assert ("On the screen-right is the WEST wall: a long counter with the stove at the near (north) end and the "
            "fridge at the far (south) end.") in south
    west = camera_sentence(SHOP, _camera("west"))
    assert "the stove at the screen-right (north) end and the fridge at the screen-left (south) end" in west
    # A diagonal names a corner and stays as written.
    assert "a north-east facing shelf of violins" in west


def test_the_first_frame_check_reads_the_translated_wall_too() -> None:
    items = camera_view_items(SHOP, _camera("north"))
    assert any("the stove at the far (north) end and the fridge at the near (south) end" in item for item in items)
    assert all("entrance door" not in item for item in items)  # behind the camera


def test_a_plan_position_names_the_part_of_the_room() -> None:
    assert position_text(_camera("south", x=0.5, y=0.1)) == "near the NORTH wall"
    assert position_text(_camera("south", x=0.1, y=0.9)) == "in the SOUTH-WEST part of the room"
    assert position_text(_camera("south", x=0.5, y=0.5)) == "in the middle of the room"
    assert position_text(_camera("south")) == "inside the room"
    assert position_text(_camera("south", x=0.1, y=0.9, position="by the door")) == "by the door"


def test_an_object_only_behind_the_camera_is_linted() -> None:
    issues = behind_camera_issues(LIBRARY, _camera("south"), ["Kogoro facing screen-right toward the desk"])
    assert [code for code, _ in issues] == ["SET_CAMERA_BEHIND"]
    assert "'desk'" in issues[0][1] and "C2" in issues[0][1]
    # Ahead of a north-facing camera the desk is fine, and so is a door ahead of a south-facing one.
    assert behind_camera_issues(LIBRARY, _camera("north"), ["toward the desk"]) == []
    assert behind_camera_issues(LIBRARY, _camera("south"), ["Ran in the doorway"]) == []


def test_the_plan_and_view_prompts_follow_the_p0_recipe() -> None:
    plan = floor_plan_prompt("Library", LIBRARY, has_reference=True)
    assert "true 90-degree orthographic view straight down" in plan and "NORTH is at the TOP" in plan
    assert "same room as the attached set reference image" in plan
    assert f"Layout: {walls_layout(LIBRARY)}." in plan
    assert "same room" not in floor_plan_prompt("Library", LIBRARY, has_reference=False)
    view = set_view_prompt("Library", LIBRARY, _camera("south"), "flat green desk-lamp light")
    # The plan is the last image whether or not a style image comes first.
    assert view.startswith("The last attached image is the floor plan of Library")
    assert "Do not copy its top-down view." in view
    assert camera_sentence(LIBRARY, _camera("south")) in view
    assert "Lighting: flat green desk-lamp light." in view


def test_set_asset_ids_are_listed_and_remapped() -> None:
    design = LIBRARY.model_copy(update={
        "floor_plan_asset_id": "ast_plan",
        "cameras": [_camera("south", view_asset_id="ast_view", view_approved=True),
                    SetCamera(id="cam_0000000b", label="C3", facing="west", view_asset_id="ast_gone", view_approved=True)],
    })
    attributes = {"lighting_rule": "x", "set": design.model_dump(mode="json")}
    assert set_asset_ids(attributes) == ["ast_plan", "ast_view", "ast_gone"]
    mapped = remap_set_assets(attributes, {"ast_plan": "ast_p2", "ast_view": "ast_v2"})
    assert mapped["set"]["floor_plan_asset_id"] == "ast_p2"
    cameras = {c["label"]: c for c in mapped["set"]["cameras"]}
    assert (cameras["C2"]["view_asset_id"], cameras["C2"]["view_approved"]) == ("ast_v2", True)
    # An image that was not copied is dropped, and so is its approval; the camera stays.
    assert (cameras["C3"]["view_asset_id"], cameras["C3"]["view_approved"]) == (None, False)
    assert attributes["set"]["floor_plan_asset_id"] == "ast_plan"  # the original is untouched
    assert remap_set_assets({"lighting_rule": "x"}, {}) == {"lighting_rule": "x"}


def test_a_writer_without_the_set_keeps_it() -> None:
    existing = {"lighting_rule": "old", "set": {"schema_version": 1}}
    assert carry_set(existing, {"lighting_rule": "new"}) == {"lighting_rule": "new", "set": {"schema_version": 1}}
    assert carry_set({}, {"lighting_rule": "new"}) == {"lighting_rule": "new"}


# --- API ----------------------------------------------------------------------------------------

WALLS = {
    "north": "antique pendulum clock on the wall",
    "east": "stone fireplace",
    "west": "staircase going up",
    "south": "the front door",
}


async def _job_result(client, pid: str, job_id: str) -> dict:
    return (await client.get(f"/api/v1/projects/{pid}/reference-image-jobs/{job_id}")).json()


async def test_set_design_from_walls_to_an_approved_camera_view(env) -> None:
    client, maker, pool = env
    pid, cid = await _setup(client)
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"

    empty = await client.get(base)
    assert empty.status_code == 200, empty.text
    assert empty.json() | {} == {"location_code": "loc_living_room", "display_name": empty.json()["display_name"],
                                 "walls": {}, "layout": "", "floor_plan_asset_id": None, "cameras": []}
    assert (await client.get(f"/api/v1/projects/{pid}/locations/char_conan_edogawa/set")).status_code == 404
    no_walls = await client.post(f"{base}/floor-plan", json={"connection_id": cid})
    assert no_walls.status_code == 422 and "set_layout_missing" in no_walls.text
    bad_side = await client.put(f"{base}/walls", json={"walls": {"up": "sky"}})
    assert bad_side.status_code == 422

    put = await client.put(f"{base}/walls", json={"walls": {**WALLS, "south_west": "  "}})
    assert put.status_code == 200, put.text
    assert put.json()["walls"] == WALLS
    assert put.json()["layout"].startswith("NORTH wall: antique pendulum clock on the wall. EAST wall: stone fireplace.")

    camera = await client.post(f"{base}/cameras", json={"facing": "north", "x": 0.5, "y": 0.9})
    assert camera.status_code == 201, camera.text
    cam = camera.json()
    assert (cam["label"], cam["facing"], cam["view_asset_id"], cam["view_approved"]) == ("C1", "north", None, False)
    assert cam["sentence"].startswith("Camera C1 stands near the SOUTH wall and looks NORTH")
    assert "On the screen-left is the WEST wall: staircase going up." in cam["sentence"]
    no_plan = await client.post(f"{base}/cameras/{cam['id']}/view", json={"connection_id": cid})
    assert no_plan.status_code == 422 and "set_plan_missing" in no_plan.text

    plan_job = (await client.post(f"{base}/floor-plan", json={"connection_id": cid})).json()
    assert plan_job["target_kind"] == "set_plan" and "orthographic" in plan_job["prompt"]
    sheet_count = len((await _bible(client, pid))["loc_living_room"]["reference_asset_ids"])
    assert await _run(maker, plan_job["id"], FakeImageProvider([DONE])) == "succeeded"
    plan_id = (await _job_result(client, pid, plan_job["id"]))["result_asset_id"]
    assert (await client.get(base)).json()["floor_plan_asset_id"] == plan_id
    # The plan is not one of the location's references (they go to every first frame).
    assert len((await _bible(client, pid))["loc_living_room"]["reference_asset_ids"]) == sheet_count

    view_job = (await client.post(f"{base}/cameras/{cam['id']}/view", json={"connection_id": cid})).json()
    assert (view_job["target_kind"], view_job["target_id"]) == ("set_view", cam["id"])
    # The plan only: an earlier view sent with it was copied instead of turned (P0).
    assert view_job["reference_asset_ids"] == [plan_id]
    assert cam["sentence"] in view_job["prompt"]
    assert await _run(maker, view_job["id"], FakeImageProvider([DONE])) == "succeeded"
    view_id = (await _job_result(client, pid, view_job["id"]))["result_asset_id"]
    async with maker() as session:
        asset = await session.get(Asset, view_id)
        assert (asset.asset_type, asset.is_locked_reference) == ("reference", True)
    after = (await client.get(base)).json()["cameras"][0]
    assert (after["view_asset_id"], after["view_approved"]) == (view_id, False)

    approved = await client.patch(f"{base}/cameras/{cam['id']}", json={"view_approved": True})
    assert approved.status_code == 200 and approved.json()["view_approved"] is True
    # Turning the camera makes its view show something else: the approval goes.
    turned = (await client.patch(f"{base}/cameras/{cam['id']}", json={"facing": "east"})).json()
    assert (turned["view_approved"], turned["view_asset_id"]) == (False, view_id)
    second = (await client.post(f"{base}/cameras", json={"facing": "south", "label": "C1"}))
    assert second.status_code == 409


async def _approved_camera(client, maker, pid: str, cid: str, facing: str) -> tuple[str, str]:
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    assert (await client.put(f"{base}/walls", json={"walls": WALLS})).status_code == 200
    cam = (await client.post(f"{base}/cameras", json={"facing": facing})).json()
    plan_job = (await client.post(f"{base}/floor-plan", json={"connection_id": cid})).json()
    assert await _run(maker, plan_job["id"], FakeImageProvider([DONE])) == "succeeded"
    view_job = (await client.post(f"{base}/cameras/{cam['id']}/view", json={"connection_id": cid})).json()
    assert await _run(maker, view_job["id"], FakeImageProvider([DONE])) == "succeeded"
    view_id = (await _job_result(client, pid, view_job["id"]))["result_asset_id"]
    assert (await client.patch(f"{base}/cameras/{cam['id']}", json={"view_approved": True})).status_code == 200
    return cam["id"], view_id


async def test_a_shot_taken_from_a_camera_draws_its_first_frame_from_the_view(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, view_id = await _approved_camera(client, maker, pid, cid, "north")
    shot = next(s for s in await _shots(client, pid) if s["location_code"] == "loc_living_room")

    unknown = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": "cam_ffffffff"})
    assert unknown.status_code == 422 and "shot_state_invalid" in unknown.text
    assigned = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}",
                                  json={"set_camera_id": camera_id, "camera_angle": "eye_level"})
    assert assigned.status_code == 200, assigned.text
    stored = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert stored["shot_state"]["set_camera"] == camera_id

    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    slots = {s["slot_class"]: s["asset_id"] for s in frame["reference_selection"]["slots"]}
    assert slots.get("set_view") == view_id and "scene_master" not in slots and "location" not in slots
    n = frame["reference_asset_ids"].index(view_id) + 1
    assert f"Image {n} is the empty set seen from this shot's camera" in frame["prompt"]
    # The camera sentence replaces the location's screen-relative layout, each wall said once.
    assert "Camera C1 stands inside the room and looks NORTH" in frame["prompt"]
    assert "Straight ahead is the NORTH wall: antique pendulum clock on the wall." in frame["prompt"]
    assert frame["prompt"].count("antique pendulum clock on the wall") == 1
    assert "fireplace on the RIGHT wall" not in frame["prompt"]
    # The full video prompt says the room the same way.
    compiled = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert "Camera C1 stands inside the room and looks NORTH" in compiled["prompt_final"]
    assert "fireplace on the RIGHT wall" not in compiled["prompt_final"]

    # Clearing the camera brings the location's own layout back.
    await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": None})
    plain = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    assert "fireplace on the RIGHT wall" in plain["prompt"] and view_id not in plain["reference_asset_ids"]


async def test_an_unapproved_view_is_not_sent(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, view_id = await _approved_camera(client, maker, pid, cid, "north")
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    await client.patch(f"{base}/cameras/{camera_id}", json={"view_approved": False})
    shot = next(s for s in await _shots(client, pid) if s["location_code"] == "loc_living_room")
    await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": camera_id})
    frame = (await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image",
                               json={"connection_id": cid})).json()
    assert view_id not in frame["reference_asset_ids"]
    # The camera's words still hold: they come from the layout, not the image.
    assert "looks NORTH" in frame["prompt"]


async def test_a_camera_behind_what_the_shot_names_is_linted_and_deleting_it_frees_the_shot(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, _view = await _approved_camera(client, maker, pid, cid, "south")
    shot = next(s for s in await _shots(client, pid) if "clock" in (s["composition"] or "").lower())
    assert shot["location_code"] == "loc_living_room"
    patched = (await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": camera_id})).json()
    codes = [i["code"] for i in patched["lint_report"]["issues"]] if isinstance(patched["lint_report"], dict) else [
        i["code"] for i in patched["lint_report"]]
    assert "SET_CAMERA_BEHIND" in codes

    deleted = await client.delete(f"/api/v1/projects/{pid}/locations/loc_living_room/set/cameras/{camera_id}")
    assert deleted.status_code == 204
    stored = next(s for s in await _shots(client, pid) if s["id"] == shot["id"])
    assert not (stored["shot_state"] or {}).get("set_camera")
    assert (await client.delete(f"/api/v1/projects/{pid}/locations/loc_living_room/set/cameras/{camera_id}")).status_code == 404


async def test_story_bible_writes_keep_the_set_and_cannot_change_it(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    await client.put(f"{base}/walls", json={"walls": WALLS})
    entry = (await _bible(client, pid))["loc_living_room"]
    payload = {k: entry[k] for k in ("entry_type", "code_name", "display_name", "immutable_traits",
                                     "reference_asset_ids", "requires_reference_lock")}
    without = {**payload, "mutable_attributes": {k: v for k, v in entry["mutable_attributes"].items() if k != "set"}}
    kept = await client.post(f"/api/v1/projects/{pid}/story-bible", json=without)
    assert kept.status_code in (200, 201), kept.text
    assert (await client.get(base)).json()["walls"] == WALLS
    changed = {**payload, "mutable_attributes": {**entry["mutable_attributes"], "set": {"schema_version": 1}}}
    refused = await client.post(f"/api/v1/projects/{pid}/story-bible", json=changed)
    assert refused.status_code == 409 and "set_design_protected" in refused.text


async def test_a_duplicated_project_keeps_the_set_with_its_own_images(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, view_id = await _approved_camera(client, maker, pid, cid, "north")
    copy = await client.post(f"/api/v1/projects/{pid}/duplicate", json={"include_content": True})
    assert copy.status_code in (200, 201), copy.text
    copy_id = copy.json()["id"]
    design = (await client.get(f"/api/v1/projects/{copy_id}/locations/loc_living_room/set")).json()
    assert design["walls"] == WALLS
    camera = design["cameras"][0]
    assert camera["id"] == camera_id and camera["view_approved"] is True
    assert camera["view_asset_id"] and camera["view_asset_id"] != view_id
    assert design["floor_plan_asset_id"] and design["floor_plan_asset_id"] != (
        await client.get(f"/api/v1/projects/{pid}/locations/loc_living_room/set")).json()["floor_plan_asset_id"]
    async with maker() as session:
        assert (await session.get(Asset, camera["view_asset_id"])).project_id == copy_id


def test_the_first_frame_check_judges_the_set_from_the_camera() -> None:
    from types import SimpleNamespace

    from muse_orchestrator.services.frame_qc import qc_checklist

    camera = _camera("south")
    location = SimpleNamespace(immutable_traits="fireplace on the RIGHT wall; bookshelves on the LEFT",
                               mutable_attributes={"set": LIBRARY.model_copy(update={"cameras": [camera]}).model_dump(mode="json")})
    shot = SimpleNamespace(composition="", action_start="", shot_state={"set_camera": camera.id})
    items = [c["item"] for c in qc_checklist(shot, "", location) if c["group"] == "set"]
    assert items[0] == "straight ahead: the SOUTH wall: the single wooden entrance door"
    assert "on the screen-right: the WEST wall: tall bookshelves; ONE leather armchair" in items
    # What stands behind the camera is not checked, and the one-camera layout text is not used.
    assert not any("desk" in i for i in items) and not any("RIGHT wall" in i for i in items)
    plain = SimpleNamespace(composition="", action_start="", shot_state=None)
    assert [c["item"] for c in qc_checklist(plain, "", location)] == [
        "fireplace on the RIGHT wall", "bookshelves on the LEFT"]


async def test_a_changed_layout_or_plan_withdraws_the_approval_of_views(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, _view = await _approved_camera(client, maker, pid, cid, "north")
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    # The same walls again change nothing.
    await client.put(f"{base}/walls", json={"walls": WALLS})
    assert (await client.get(base)).json()["cameras"][0]["view_approved"] is True
    await client.put(f"{base}/walls", json={"walls": {**WALLS, "north": "a tall window"}})
    assert (await client.get(base)).json()["cameras"][0]["view_approved"] is False

    await client.patch(f"{base}/cameras/{camera_id}", json={"view_approved": True})
    plan_job = (await client.post(f"{base}/floor-plan", json={"connection_id": cid})).json()
    assert await _run(maker, plan_job["id"], FakeImageProvider([DONE])) == "succeeded"
    assert (await client.get(base)).json()["cameras"][0]["view_approved"] is False


async def test_a_view_rendered_for_a_camera_that_moved_meanwhile_is_not_attached(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, view_id = await _approved_camera(client, maker, pid, cid, "north")
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    job = (await client.post(f"{base}/cameras/{camera_id}/view", json={"connection_id": cid})).json()
    await client.patch(f"{base}/cameras/{camera_id}", json={"facing": "west"})
    assert await _run(maker, job["id"], FakeImageProvider([DONE])) == "failed"
    failed = await _job_result(client, pid, job["id"])
    assert "changed while the view was rendering" in failed["error_message"]
    assert (await client.get(base)).json()["cameras"][0]["view_asset_id"] == view_id


async def test_camera_input_errors_are_422_not_500(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, _view = await _approved_camera(client, maker, pid, cid, "north")
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    nulled = await client.patch(f"{base}/cameras/{camera_id}", json={"facing": None})
    assert nulled.status_code == 422 and "set_invalid" in nulled.text
    # Approving a view while moving the camera would approve a picture of the old position.
    moved = await client.patch(f"{base}/cameras/{camera_id}", json={"facing": "east", "view_approved": True})
    assert moved.status_code == 422 and "set_invalid" in moved.text
    shot = next(s for s in await _shots(client, pid) if s["location_code"] == "loc_living_room")
    direct = await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}",
                                json={"shot_state": {"set_camera": "cam_ffffffff"}})
    assert direct.status_code == 422 and "shot_state_invalid" in direct.text


async def test_deleting_a_view_or_plan_asset_leaves_the_set_consistent(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, view_id = await _approved_camera(client, maker, pid, cid, "north")
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    plan_id = (await client.get(base)).json()["floor_plan_asset_id"]
    blocked = await client.delete(f"/api/v1/assets/{view_id}")
    assert blocked.status_code == 409, blocked.text  # in use, like any other reference
    assert (await client.delete(f"/api/v1/assets/{view_id}?force=true")).status_code == 204
    assert (await client.delete(f"/api/v1/assets/{plan_id}?force=true")).status_code == 204
    design = (await client.get(base)).json()
    assert design["floor_plan_asset_id"] is None
    assert (design["cameras"][0]["id"], design["cameras"][0]["view_asset_id"], design["cameras"][0]["view_approved"]) == (
        camera_id, None, False)
    shot = next(s for s in await _shots(client, pid) if s["location_code"] == "loc_living_room")
    await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": camera_id})
    frame = await client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/first-frame-image", json={"connection_id": cid})
    assert frame.status_code == 202, frame.text


async def test_a_restored_backup_keeps_the_set_with_its_own_images(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    camera_id, view_id = await _approved_camera(client, maker, pid, cid, "north")
    created = await client.post(f"/api/v1/projects/{pid}/backup")
    assert created.status_code == 201, created.text
    archive = (await client.get(f"/api/v1/backups/{created.json()['id']}/download")).content
    restored = await client.post("/api/v1/backups/restore", files={"file": ("backup.zip", archive, "application/zip")})
    assert restored.status_code == 201, restored.text
    new_pid = restored.json()["project_id"]
    design = (await client.get(f"/api/v1/projects/{new_pid}/locations/loc_living_room/set")).json()
    camera = design["cameras"][0]
    assert design["walls"] == WALLS and camera["id"] == camera_id and camera["view_approved"] is True
    assert camera["view_asset_id"] not in (None, view_id)
    async with maker() as session:
        assert (await session.get(Asset, camera["view_asset_id"])).project_id == new_pid
        assert (await session.get(Asset, design["floor_plan_asset_id"])).project_id == new_pid


# --- camera suggestions -------------------------------------------------------------------------


def test_the_suggested_camera_sees_what_the_shot_names_ahead() -> None:
    design = LIBRARY.model_copy(update={"cameras": [
        SetCamera(id="cam_0000000a", label="C1", facing="south"),
        SetCamera(id="cam_0000000b", label="C2", facing="north"),
        SetCamera(id="cam_0000000c", label="C3", facing="west"),
    ]})
    texts = ["Kogoro sits at the desk", "he leans on the desk and looks up"]
    # Facing south the desk (north wall) is behind; facing west it is to the screen-right.
    assert camera_fit(design, design.cameras[0], texts).behind == ["desk"]
    assert camera_fit(design, design.cameras[2], texts).score == 2
    best = suggest_camera(design, texts)
    assert best is not None and best.camera_id == "cam_0000000b" and best.seen == ["desk"]
    # A shot naming nothing the set places gets no suggestion.
    assert suggest_camera(design, ["a close-up of her face"]) is None


async def test_camera_suggestions_fix_a_camera_behind_the_action_and_skip_good_ones(env) -> None:
    client, maker, _pool = env
    pid, cid = await _setup(client)
    behind_id, _view = await _approved_camera(client, maker, pid, cid, "south")
    base = f"/api/v1/projects/{pid}/locations/loc_living_room/set"
    ahead = (await client.post(f"{base}/cameras", json={"facing": "north"})).json()
    shot = next(s for s in await _shots(client, pid) if "clock" in (s["composition"] or "").lower())
    await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": behind_id})

    listed = await client.get(f"/api/v1/projects/{pid}/set-camera-suggestions")
    assert listed.status_code == 200, listed.text
    mine = [item for item in listed.json() if item["shot_id"] == shot["id"]]
    assert mine == [{
        "shot_id": shot["id"],
        "location_code": "loc_living_room",
        "current_camera_id": behind_id,
        "current_camera_label": "C1",
        "current_behind": ["clock"],
        "camera_id": ahead["id"],
        "camera_label": ahead["label"],
        "view_approved": False,
        "seen": ["clock"],
    }]

    # Taken from the suggested camera, the shot drops out of the list.
    await client.patch(f"/api/v1/projects/{pid}/shots/{shot['id']}", json={"set_camera_id": ahead["id"]})
    again = (await client.get(f"/api/v1/projects/{pid}/set-camera-suggestions")).json()
    assert all(item["shot_id"] != shot["id"] for item in again)


async def test_camera_suggestions_of_an_unknown_project_are_404(env) -> None:
    client, _maker, _pool = env
    assert (await client.get("/api/v1/projects/proj_missing/set-camera-suggestions")).status_code == 404
