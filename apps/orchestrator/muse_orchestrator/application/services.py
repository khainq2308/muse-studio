from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from sqlalchemy import select

from muse_orchestrator.core.config import (
    MOCK_PROVIDER_DISABLED_CATEGORY,
    MOCK_PROVIDER_DISABLED_MESSAGE,
    SecretRedactor,
    settings,
)
from muse_orchestrator.core.security import SecretVault, vault
from muse_orchestrator.models.domain import (
    Asset,
    AuditEvent,
    ConnectionHealthState,
    GenerationTaskRecord,
    Project,
    ProjectRevision,
    ProviderConnection,
    ShotGenerationState,
    ShotRecord,
    ShotTakeRecord,
    StoryBibleEntry,
    ExportJobRecord,
    TimelineClipRecord,
    TimelineTrackRecord,
)
from muse_orchestrator.providers.base import ErrorCategory, ProviderFailure
from muse_orchestrator.providers.mock_provider import MockVideoProvider
from muse_orchestrator.providers.muse2api_adapter import Muse2ApiAdapter
from muse_orchestrator.services.set_design import detach_set_asset, set_asset_ids
from muse_orchestrator.services.asset_storage import (
    AUDIO_ALLOWED_CODECS,
    AUDIO_MIME_TYPES,
    MAX_UPLOAD_SIZE_BYTES,
    AssetStorageError,
    LocalAssetStorage,
)
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.services.shot_state import pruned_shot_state
from muse_orchestrator.services.character_references import (
    derived_reference_ids,
    reference_mode,
    remove_asset,
    stored_profile,
)
from muse_orchestrator.application.project_duplication import (
    DuplicatedContentCounts,
    ProjectContentDuplicator,
)
from muse_media.probe import MediaProcessingError, probe_audio

AUDIO_ASSET_TYPE = "audio"
# Shorter audio cannot carry a fade and is almost always a truncated/empty file
# (a WAV cut after its header probes as a few milliseconds).
MIN_AUDIO_DURATION_SECONDS = 0.1


class ApplicationError(Exception):
    """Expected application failure translated to HTTP only at the API boundary.

    ``category``/``retryable`` override the defaults derived from the status code in the
    shared error envelope (e.g. a 409 caused by a concurrent writer is retryable).
    """

    def __init__(
        self,
        status_code: int,
        detail: Any,
        *,
        category: str | None = None,
        retryable: bool | None = None,
    ) -> None:
        super().__init__(detail if isinstance(detail, str) else str(detail))
        self.status_code = status_code
        self.detail = detail
        self.category = category
        self.retryable = retryable


def validate_provider_base_url(raw_url: str) -> str:
    """Normalise and validate a provider base URL; raise ApplicationError(422) if unsafe.

    The URL is never echoed back in the error because it may embed credentials.
    """
    base_url = raw_url.strip().rstrip("/")
    if base_url.endswith("/v1"):
        base_url = base_url[:-3]
    try:
        parts = urlsplit(base_url)
        parts.port  # noqa: B018 -- property access validates the port range/syntax
    except ValueError as exc:
        raise ApplicationError(422, "Base URL is not a valid URL.") from exc
    scheme = parts.scheme.lower()
    if scheme not in ("http", "https"):
        raise ApplicationError(422, "Base URL must start with http:// or https://.")
    if not parts.hostname:
        raise ApplicationError(422, "Base URL has no valid host.")
    if "@" in parts.netloc or parts.username is not None or parts.password is not None:
        raise ApplicationError(
            422, "Base URL must not contain credentials; store the API key separately."
        )
    if parts.query or parts.fragment:
        raise ApplicationError(422, "Base URL must not contain a query string or fragment.")
    if scheme == "http" and not settings.is_development and not settings.allow_insecure_provider_http:
        raise ApplicationError(
            422,
            "Base URL must use https:// outside development "
            "(set ALLOW_INSECURE_PROVIDER_HTTP=true to allow http explicitly).",
        )
    return base_url


class ProjectService:
    def __init__(
        self,
        repository: StudioRepository,
        storage: LocalAssetStorage | None = None,
    ) -> None:
        self.repository = repository
        self._storage = storage

    @property
    def storage(self) -> LocalAssetStorage:
        # Created lazily: only a content duplicate touches media.
        if self._storage is None:
            self._storage = LocalAssetStorage(settings.media_root)
        return self._storage

    async def create_project(self, values: dict[str, Any], actor: str) -> Project:
        name = str(values.get("name", "")).strip()
        if not name:
            raise ApplicationError(422, "Project name cannot be blank.")
        values = {**values, "name": name}
        project_id = f"proj_{uuid.uuid4().hex[:10]}"
        project = Project(
            id=project_id,
            name=name,
            description=values.get("description", ""),
            aspect_ratio=values.get("aspect_ratio", "16:9"),
            fps=values.get("fps", 24),
            style_preset=values.get("style_preset", "2d_anime_cinematic"),
            language=values.get("language", "vi"),
            output_profile=values.get("output_profile", "1080p_h264"),
            current_revision_num=1,
        )
        revision = ProjectRevision(
            id=f"rev_{uuid.uuid4().hex[:10]}",
            project_id=project_id,
            revision_number=1,
            commit_message="Initial project snapshot",
            snapshot_json=values,
        )
        audit = AuditEvent(
            id=f"aud_{uuid.uuid4().hex[:10]}",
            actor=actor,
            action="project.create",
            target_type="project",
            target_id=project_id,
            details_redacted={"name": name},
        )
        return await self.repository.create_project_bundle(project, revision, audit)

    async def list_projects(self) -> list[tuple[Project, int, datetime]]:
        """(project, asset count, last activity), most recently active first."""
        return await self.repository.list_projects_with_asset_counts()

    async def update_project(self, project_id: str, values: dict[str, Any], actor: str) -> Project:
        """Change a project's settings; only the given fields change.

        Existing takes and frames keep the shape they were rendered with; a new aspect ratio,
        frame rate or style applies to what is generated and exported next.
        """
        project = await self.repository.get_project(project_id)
        if project is None:
            raise ApplicationError(404, "Project not found.")
        changed: dict[str, Any] = {}
        if "name" in values:
            name = str(values["name"] or "").strip()
            if not name:
                raise ApplicationError(422, "Project name cannot be blank.")
            values = {**values, "name": name}
        for field in ("name", "description", "aspect_ratio", "fps", "style_preset", "language", "output_profile"):
            if field in values and values[field] is not None and getattr(project, field) != values[field]:
                changed[field] = {"from": getattr(project, field), "to": values[field]}
                setattr(project, field, values[field])
        if not changed:
            return project
        audit = AuditEvent(
            id=f"aud_{uuid.uuid4().hex[:10]}",
            actor=actor,
            action="project.update",
            target_type="project",
            target_id=project_id,
            details_redacted={"changed": changed},
        )
        return await self.repository.save_project(project, audit)

    async def duplicate_project(
        self,
        project_id: str,
        *,
        include_content: bool = False,
        story_bible_only: bool = False,
        name: str | None = None,
        actor: str = "admin_operator",
    ) -> tuple[Project, DuplicatedContentCounts]:
        """Copy a project's settings; with ``include_content`` also its authored content.

        Content means the Story Bible, script revisions, scenes and shots, with remapped ids
        and copied reference images. ``story_bible_only`` (the next episode of a series) copies
        the Story Bible and its reference images but no script revisions, scenes or shots.
        Takes, generated media, tasks, exports, timelines and workflows are never copied.
        """
        original = await self.repository.get_project(project_id)
        if original is None:
            raise ApplicationError(404, "Original project not found.")
        project_id_new = f"proj_{uuid.uuid4().hex[:10]}"
        cloned = Project(
            id=project_id_new,
            name=(name or f"{original.name} (Copy)")[:255],
            description=original.description,
            aspect_ratio=original.aspect_ratio,
            fps=original.fps,
            style_preset=original.style_preset,
            language=original.language,
            output_profile=original.output_profile,
            current_revision_num=1,
        )
        revision = ProjectRevision(
            id=f"rev_{uuid.uuid4().hex[:10]}",
            project_id=project_id_new,
            revision_number=1,
            commit_message=f"Duplicated from {original.id}",
            snapshot_json={
                "duplicated_from": original.id,
                "include_content": include_content or story_bible_only,
                "story_bible_only": story_bible_only,
            },
        )
        if include_content or story_bible_only:
            return await ProjectContentDuplicator(self.repository, self.storage).duplicate(
                original, cloned, revision, actor, story_bible_only=story_bible_only
            )
        return await self.repository.create_project_bundle(cloned, revision), DuplicatedContentCounts()

    async def list_revisions(self, project_id: str) -> list[ProjectRevision]:
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        return await self.repository.list_project_revisions(project_id)


async def _video_references_status(provider: Any, healthy: bool) -> str:
    """``supported`` when the gateway attaches reference images to videos (``/readyz``)."""
    probe = getattr(provider, "video_references_capability", None)
    if isinstance(provider, MockVideoProvider):
        return "supported"
    if not healthy or probe is None:
        return "unknown"
    advertised = await probe()
    if advertised is None:
        return "unknown"
    return "supported" if advertised else "unsupported"


async def _gateway_accounts(provider: Any, healthy: bool) -> int | None:
    """Accounts behind a muse2api gateway (``/readyz``); None for other providers or if unknown."""
    probe = getattr(provider, "gateway_account_count", None)
    if not healthy or probe is None or isinstance(provider, MockVideoProvider):
        return None
    return await probe()


async def _video_first_frame_status(provider: Any, healthy: bool) -> str:
    """``supported`` only when the gateway advertises real first-frame conditioning.

    The mock provider writes placeholder frames, and a gateway that does not advertise
    the capability may silently ignore the frame (observed with upstream muse2api).
    """
    if isinstance(provider, MockVideoProvider):
        return "unsupported"
    if not healthy:
        return "unknown"
    advertised = await provider.first_frame_capability()
    if advertised is None:
        return "unknown"
    return "supported" if advertised else "unsupported"


def require_mock_provider_allowed() -> None:
    """Refuse the fabricating mock provider outside development unless explicitly opted in."""
    if not settings.mock_provider_allowed:
        raise ApplicationError(
            403, MOCK_PROVIDER_DISABLED_MESSAGE, category=MOCK_PROVIDER_DISABLED_CATEGORY, retryable=False
        )


class ConnectionService:
    def __init__(self, repository: StudioRepository, secret_vault: SecretVault = vault) -> None:
        self.repository = repository
        self.secret_vault = secret_vault

    async def create_connection(self, values: dict[str, Any]) -> ProviderConnection:
        name = str(values.get("name", "")).strip()
        if not name:
            raise ApplicationError(422, "Connection name cannot be blank.")
        base_url = validate_provider_base_url(str(values.get("base_url", "")))
        if values.get("provider_type") == "mock":
            require_mock_provider_allowed()
        for existing in await self.repository.list_connections():
            if existing.name.lower() == name.lower():
                raise ApplicationError(409, f"Connection '{name}' already exists.")
        api_key = values.get("api_key")
        connection = ProviderConnection(
            id=f"conn_{uuid.uuid4().hex[:8]}",
            name=name,
            provider_type=values.get("provider_type", "muse2api"),
            base_url=base_url,
            encrypted_api_key=self.secret_vault.encrypt(api_key),
            api_key_masked=self.secret_vault.mask(api_key),
            proxy_display_host=(
                SecretRedactor.redact_text(values["proxy_display_host"])
                if values.get("proxy_display_host")
                else None
            ),
            timeout_seconds=values.get("timeout_seconds", 30.0),
            max_concurrency=values.get("max_concurrency", 2),
            enabled=values.get("enabled", True),
            health_state=ConnectionHealthState.UNKNOWN,
            capabilities_snapshot={
                "per_account_proxy": "unsupported",
                "quota_lookup": "unsupported",
                "models": [],
            },
        )
        return await self.repository.create_connection(connection)

    async def list_connections(self) -> list[ProviderConnection]:
        return await self.repository.list_connections()

    async def update_connection(self, connection_id: str, values: dict[str, Any]) -> ProviderConnection:
        """Change a connection's settings; only the given fields change.

        A new base URL or API key puts the health back to ``unknown`` until the next test. The
        provider type cannot change (tasks and accounts depend on it). An empty ``api_key``
        keeps the stored key.
        """
        connection = await self.repository.get_connection(connection_id)
        if connection is None:
            raise ApplicationError(404, "Không tìm thấy Connection Profile.")
        if "name" in values:
            name = str(values["name"] or "").strip()
            if not name:
                raise ApplicationError(422, "Connection name cannot be blank.")
            for existing in await self.repository.list_connections():
                if existing.id != connection.id and existing.name.lower() == name.lower():
                    raise ApplicationError(409, f"Connection '{name}' already exists.")
            connection.name = name
        reprobe = False
        if "base_url" in values and values["base_url"] is not None:
            base_url = validate_provider_base_url(str(values["base_url"]))
            reprobe = reprobe or base_url != connection.base_url
            connection.base_url = base_url
        api_key = values.get("api_key")
        if api_key:
            connection.encrypted_api_key = self.secret_vault.encrypt(api_key)
            connection.api_key_masked = self.secret_vault.mask(api_key)
            reprobe = True
        for field in ("timeout_seconds", "max_concurrency", "enabled"):
            if field in values and values[field] is not None:
                setattr(connection, field, values[field])
        if reprobe:
            connection.health_state = ConnectionHealthState.UNKNOWN
            connection.last_error_redacted = None
        return await self.repository.save_connection(connection)

    async def account_quotas(self, connection_id: str, *, refresh: bool = False) -> list[dict[str, Any]]:
        """Usage of each muse.ai account behind a muse2api connection, as its gateway reads it
        (plan, share of the weekly allowance used, when it resets, extra left). Read-only: no
        generation is spent, nothing is stored here."""
        connection = await self.repository.get_connection(connection_id)
        if connection is None:
            raise ApplicationError(404, "Không tìm thấy Connection Profile.")
        if connection.provider_type != "muse2api":
            raise ApplicationError(400, "Chỉ connection muse2api có thông tin lượt dùng của tài khoản.",
                                   category="quota_unsupported", retryable=False)
        if not connection.enabled:
            raise ApplicationError(409, "Connection đang tắt; bật lại để đọc lượt dùng.",
                                   category="connection_disabled", retryable=False)
        provider = Muse2ApiAdapter(
            base_url=connection.base_url,
            api_key=self.secret_vault.decrypt(connection.encrypted_api_key),
            timeout=connection.timeout_seconds,
        )
        try:
            return await provider.account_quotas(refresh=refresh)
        except ProviderFailure as exc:
            if exc.category == ErrorCategory.AUTH_FAILED:
                raise ApplicationError(
                    502,
                    "Gateway từ chối khoá của connection ở /admin: gateway đặt khoá admin riêng "
                    "(MUSE2API_ADMIN_KEY) khác khoá API, nên không đọc được lượt dùng.",
                    category="gateway_admin_auth", retryable=False,
                ) from exc
            raise ApplicationError(502, f"Không đọc được lượt dùng từ gateway: {exc.message}",
                                   category="gateway_unavailable", retryable=exc.retryable) from exc

    async def test_connection(self, connection_id: str) -> ProviderConnection:
        connection = await self.repository.get_connection(connection_id)
        if connection is None:
            raise ApplicationError(404, "Không tìm thấy Connection Profile.")
        if connection.provider_type == "mock":
            require_mock_provider_allowed()

        raw_api_key = self.secret_vault.decrypt(connection.encrypted_api_key)
        provider = (
            MockVideoProvider()
            if connection.provider_type == "mock"
            else Muse2ApiAdapter(
                base_url=connection.base_url,
                api_key=raw_api_key,
                timeout=connection.timeout_seconds,
            )
        )
        health = await provider.health()
        connection.latency_ms = health.latency_ms
        connection.last_checked_at = datetime.now(timezone.utc)
        valid_states = {state.value for state in ConnectionHealthState}
        connection.health_state = (
            ConnectionHealthState(health.status_state)
            if health.status_state in valid_states
            else ConnectionHealthState.UNAVAILABLE
        )

        models: list[dict[str, Any]] = []
        if health.healthy:
            try:
                discovered = await provider.list_models()
                models = [
                    {
                        "model_id": item.model_id,
                        "modality": item.modality,
                        "verification_status": item.verification_status,
                    }
                    for item in discovered
                ]
                connection.last_error_redacted = None
            except ProviderFailure as exc:
                connection.last_error_redacted = SecretRedactor.redact_text(
                    str(exc), [raw_api_key or ""]
                )
                # Health probes are unauthenticated; the model listing is the first call that
                # proves the key. A rejected key must not leave the connection "healthy".
                connection.health_state = (
                    ConnectionHealthState.AUTH_ERROR
                    if exc.category == ErrorCategory.AUTH_FAILED
                    else ConnectionHealthState.DEGRADED
                )
        else:
            detail = health.details.get("error") or health.details.get("message") or (
                f"Provider health check reported '{health.status_state}'."
            )
            connection.last_error_redacted = SecretRedactor.redact_text(str(detail), [raw_api_key or ""])
        accounts = await self.repository.list_accounts(connection_id)
        connection.capabilities_snapshot = {
            "probed_at": connection.last_checked_at.isoformat(),
            "models": models,
            "per_account_proxy": "supported" if accounts else "unsupported",
            "account_count": len(accounts),
            "quota_lookup": "unsupported",
            "video_first_frame": await _video_first_frame_status(provider, health.healthy),
            # Accounts behind the gateway; the Connections page warns when max_concurrency
            # is higher (the extra slots only queue inside the gateway).
            "gateway_accounts": await _gateway_accounts(provider, health.healthy),
            "video_references": await _video_references_status(provider, health.healthy),
        }
        return await self.repository.save_connection(connection)


class AssetService:
    def __init__(
        self,
        repository: StudioRepository,
        storage: LocalAssetStorage | None = None,
    ) -> None:
        self.repository = repository
        self.storage = storage or LocalAssetStorage(settings.media_root)

    async def upload_asset(
        self,
        project_id: str,
        filename: str,
        declared_mime: str,
        content: bytes,
        asset_type: str,
        is_locked_reference: bool,
    ) -> Asset:
        if len(content) > MAX_UPLOAD_SIZE_BYTES:
            raise ApplicationError(413, "File vượt quá dung lượng cho phép.")
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        is_audio = declared_mime in AUDIO_MIME_TYPES
        if asset_type == AUDIO_ASSET_TYPE and not is_audio:
            raise ApplicationError(
                400, "asset_type 'audio' requires an audio file (MP3, WAV, M4A or AAC)."
            )
        try:
            # Hashing and writing up to the upload limit must not block the event loop.
            saved = await asyncio.to_thread(
                self.storage.save_bytes, project_id, filename, content, declared_mime
            )
        except AssetStorageError as exc:
            raise ApplicationError(400, str(exc)) from exc
        if is_audio:
            try:
                await self._verify_audio_file(saved.full_disk_path, saved.detected_mime)
            except BaseException:
                self._discard_saved_file(saved.storage_rel_path)
                raise
            asset_type = AUDIO_ASSET_TYPE

        asset = Asset(
            id=f"ast_{uuid.uuid4().hex[:10]}",
            project_id=project_id,
            asset_type=asset_type,
            filename=saved.safe_filename,
            storage_rel_path=saved.storage_rel_path,
            mime_type=saved.detected_mime,
            size_bytes=saved.size_bytes,
            sha256=saved.sha256,
            is_locked_reference=is_locked_reference,
        )
        try:
            return await self.repository.create_asset(asset)
        except Exception:
            self._discard_saved_file(saved.storage_rel_path)
            raise

    def _discard_saved_file(self, storage_rel_path: str) -> None:
        try:
            self.storage.resolve_safe_path(storage_rel_path).unlink(missing_ok=True)
        except (AssetStorageError, OSError):
            pass

    async def _verify_audio_file(self, path: str, mime: str) -> None:
        """Bounded FFprobe of an uploaded audio file; ApplicationError(400) when unusable.

        Requires at least one audio stream, a codec allowed for the declared MIME type and a
        duration that an export could actually render (export_max_duration_seconds).
        """
        try:
            probe = await asyncio.to_thread(
                probe_audio, path, timeout_seconds=float(settings.export_ffprobe_timeout_seconds)
            )
        except MediaProcessingError as exc:
            raise ApplicationError(
                400, "Audio file rejected: " + SecretRedactor.redact_text(str(exc))[:300]
            ) from exc
        allowed = AUDIO_ALLOWED_CODECS.get(mime, frozenset())
        if probe.codec_name not in allowed:
            raise ApplicationError(
                400,
                f"Audio file rejected: codec {SecretRedactor.redact_text(probe.codec_name)[:32]!r} "
                f"is not allowed for {mime} (allowed: {', '.join(sorted(allowed))}).",
            )
        if probe.duration_seconds < MIN_AUDIO_DURATION_SECONDS:
            raise ApplicationError(
                400,
                f"Audio file rejected: {probe.duration_seconds:.3f}s of audio is shorter than "
                f"{MIN_AUDIO_DURATION_SECONDS}s (empty or truncated file).",
            )
        max_duration = float(settings.export_max_duration_seconds)
        if probe.duration_seconds > max_duration:
            raise ApplicationError(
                400,
                f"Audio file rejected: {probe.duration_seconds:.1f}s is longer than the export "
                f"limit of {max_duration:g}s.",
            )

    async def list_project_assets(
        self, project_id: str, asset_type: str | None, limit: int, offset: int
    ) -> list[Asset]:
        if await self.repository.get_project(project_id) is None:
            raise ApplicationError(404, "Project không tồn tại.")
        return await self.repository.list_project_assets(project_id, asset_type, limit, offset)

    async def get_asset_file(self, asset_id: str) -> tuple[Asset, Path]:
        """Return the asset row and its file, which is guaranteed to sit inside the media root."""
        asset = await self.repository.get_asset(asset_id)
        if asset is None:
            raise ApplicationError(404, "Asset không tồn tại.")
        try:
            return asset, self.storage.resolve_safe_path(asset.storage_rel_path)
        except AssetStorageError as exc:
            raise ApplicationError(404, "File của asset không còn trên máy chủ.") from exc

    async def _find_asset_references(
        self, asset: Asset
    ) -> tuple[list[ShotTakeRecord], list[ShotRecord], list[StoryBibleEntry]]:
        session = self.repository.session
        takes = list(
            (
                await session.execute(
                    select(ShotTakeRecord).where(
                        (ShotTakeRecord.asset_id == asset.id)
                        | (ShotTakeRecord.first_frame_asset_id == asset.id)
                        | (ShotTakeRecord.last_frame_asset_id == asset.id)
                    )
                )
            ).scalars().all()
        )
        content_take_ids = {take.id for take in takes if take.asset_id == asset.id}
        project_shots = await self.repository.list_project_shots(asset.project_id) or []
        shots = [
            shot
            for shot in project_shots
            if asset.id in (shot.reference_asset_ids or [])
            or shot.first_frame_asset_id == asset.id
            or shot.last_frame_asset_id == asset.id
            or (shot.selected_take_id is not None and shot.selected_take_id in content_take_ids)
        ]
        bible = [
            entry
            for entry in await self.repository.list_story_bible_entries(asset.project_id)
            if asset.id in (entry.reference_asset_ids or [])
            # A location's floor plan or camera view (services/set_design.py).
            or asset.id in set_asset_ids(entry.mutable_attributes if isinstance(entry.mutable_attributes, dict) else None)
        ]
        return takes, shots, bible

    async def _find_timeline_references(
        self, asset: Asset
    ) -> tuple[list[TimelineClipRecord], list[TimelineTrackRecord], list[ExportJobRecord]]:
        """Timeline clips, legacy track clip lists and export outputs that use the asset.

        These columns carry no FK, so a delete would otherwise leave dangling ids (an
        export reported as succeeded with a download link that 404s). Clip rows and track
        clip lists are both searched within the asset's project (see the repository).
        """
        return await self.repository.find_project_timeline_references_to_asset(
            asset.project_id, asset.id
        )

    async def _find_active_exports_using_asset(
        self, asset: Asset, asset_paths: set[str]
    ) -> list[ExportJobRecord]:
        """QUEUED/RUNNING exports whose render plan reads this asset's file.

        The worker renders only from ``manifest_snapshot_json["resolved_clips"]`` and
        ``["resolved_audio_tracks"]`` (absolute paths resolved inside MEDIA_ROOT at launch),
        not from the live timeline rows, so that snapshot is the authoritative list of
        inputs. Export inputs always belong to the export's project (launch rejects other
        projects' assets).
        """
        active: list[ExportJobRecord] = []
        for job in await self.repository.list_active_project_export_jobs(asset.project_id):
            snapshot = job.manifest_snapshot_json or {}
            inputs = [
                *(snapshot.get("resolved_clips") or []),
                *(snapshot.get("resolved_audio_tracks") or []),
            ]
            if any(
                isinstance(item, dict)
                and isinstance(item.get("path"), str)
                and os.path.normpath(item["path"]) in asset_paths
                for item in inputs
            ):
                active.append(job)
        return active

    @staticmethod
    def _detach_timeline_references(
        asset_id: str,
        clips: list[TimelineClipRecord],
        tracks: list[TimelineTrackRecord],
        exports: list[ExportJobRecord],
    ) -> None:
        for clip in clips:
            clip.asset_id = None
        for track in tracks:
            track.clips_json = [
                {**c, "asset_id": None} if isinstance(c, dict) and c.get("asset_id") == asset_id else c
                for c in (track.clips_json or [])
            ]
        for job in exports:
            # The job stays as history; it no longer offers a download for a deleted file.
            job.output_asset_id = None

    @staticmethod
    def _describe_references(
        asset_id: str,
        takes: list[ShotTakeRecord],
        shots: list[ShotRecord],
        bible: list[StoryBibleEntry],
        clips: list[TimelineClipRecord] | None = None,
        tracks: list[TimelineTrackRecord] | None = None,
        exports: list[ExportJobRecord] | None = None,
    ) -> str:
        def ids(values: list[str]) -> str:
            shown = ", ".join(values[:20])
            return shown + (f", ... (+{len(values) - 20})" if len(values) > 20 else "")

        parts: list[str] = []
        if takes:
            parts.append(f"takes [{ids([t.id for t in takes])}]")
        if shots:
            parts.append(f"shots [{ids([s.id for s in shots])}]")
        if bible:
            parts.append(f"story bible [{ids([b.code_name for b in bible])}]")
        if clips or tracks:
            parts.append(f"timeline clips [{ids([c.id for c in (clips or [])] + [t.id for t in (tracks or [])])}]")
        if exports:
            parts.append(f"export jobs [{ids([e.id for e in exports])}]")
        return (
            f"Asset '{asset_id}' is still referenced by " + "; ".join(parts)
            + ". Retry with force=true to detach these references and delete it."
        )

    async def delete_asset(self, asset_id: str, force: bool = False) -> None:
        asset = await self.repository.get_asset(asset_id)
        if asset is None:
            raise ApplicationError(404, "Asset không tồn tại.")
        candidate = (self.storage.root_path / asset.storage_rel_path).resolve()
        try:
            candidate.relative_to(self.storage.root_path)
        except ValueError as exc:
            raise ApplicationError(500, "Stored asset path escaped the media root.") from exc
        asset_paths = {os.path.normpath(str(candidate))}
        try:
            asset_paths.add(os.path.normpath(str(self.storage.resolve_safe_path(asset.storage_rel_path))))
        except AssetStorageError:
            pass
        shared_path = await self.repository.has_other_asset_with_storage_path(
            asset.storage_rel_path, asset.id
        )
        # Only a delete that unlinks the file can break a render that reads it; a file kept
        # for another asset row stays. (A render launched between this check and the
        # commit below fails honestly; it never reports a false success.)
        active_exports = (
            [] if shared_path else await self._find_active_exports_using_asset(asset, asset_paths)
        )
        if active_exports:
            # Not even force=true: the queued/running render reads this file and would fail
            # (or have its input removed mid-render). Retry once the export has finished.
            shown = ", ".join(job.id for job in active_exports[:20])
            raise ApplicationError(
                409,
                f"Asset '{asset.id}' is an input of active export job(s) [{shown}] "
                "(queued or running); it cannot be deleted, even with force=true, "
                "until those exports finish, fail or are cancelled.",
                category="conflict",
                retryable=True,
            )
        if asset.is_locked_reference and not force:
            raise ApplicationError(409, "Asset đang được khoá làm Reference.")

        takes, shots, bible = await self._find_asset_references(asset)
        clips, tracks, exports = await self._find_timeline_references(asset)
        if (takes or shots or bible or clips or tracks or exports) and not force:
            raise ApplicationError(
                409, self._describe_references(asset.id, takes, shots, bible, clips, tracks, exports)
            )
        if clips or tracks or exports:
            self._detach_timeline_references(asset.id, clips, tracks, exports)

        session = self.repository.session
        if takes or shots or bible:
            await self._detach_asset_references(asset, takes, shots, bible)
            # No relationship(): the unit of work would DELETE the asset before its takes,
            # the FK cascade would remove the takes first and the take DELETE would then
            # match 0 rows. Delete the children explicitly before the parent.
            await self.repository.flush_changes()
        await session.delete(asset)
        if takes or shots or bible:
            # Recompile lint in the SAME transaction so a shot that lost a required
            # reference is blocked before anything can enqueue it.
            from muse_orchestrator.application.pipeline_service import PipelineService

            await session.flush()
            await PipelineService(self.repository).recompile_project_shots(
                asset.project_id, commit=False
            )
        await self.repository.commit_pipeline_changes()
        if not shared_path and candidate.is_file():
            candidate.unlink(missing_ok=True)

    async def _detach_asset_references(
        self,
        asset: Asset,
        takes: list[ShotTakeRecord],
        shots: list[ShotRecord],
        bible: list[StoryBibleEntry],
    ) -> None:
        session = self.repository.session
        deleted_take_ids = {take.id for take in takes if take.asset_id == asset.id}
        for shot in shots:
            if shot.selected_take_id in deleted_take_ids:
                shot.selected_take_id = None
                if shot.generation_state == ShotGenerationState.SUCCEEDED:
                    # Never keep claiming success once the selected output is gone.
                    shot.generation_state = ShotGenerationState.NOT_STARTED
            if asset.id in (shot.reference_asset_ids or []):
                shot.reference_asset_ids = [ref for ref in shot.reference_asset_ids if ref != asset.id]
                # Its role tag goes with it (shot_state.reference_tags).
                shot.shot_state = pruned_shot_state(
                    shot.shot_state, cast=shot.subject_codes or [], reference_asset_ids=shot.reference_asset_ids
                )
            if shot.first_frame_asset_id == asset.id:
                shot.first_frame_asset_id = None
            if shot.last_frame_asset_id == asset.id:
                shot.last_frame_asset_id = None
        for entry in bible:
            entry.reference_asset_ids = [ref for ref in entry.reference_asset_ids if ref != asset.id]
            attributes = entry.mutable_attributes if isinstance(entry.mutable_attributes, dict) else None
            if asset.id in set_asset_ids(attributes):
                # The plan or the view goes; a camera stays, without a view (and its approval).
                entry.mutable_attributes = detach_set_asset(attributes, asset.id)
            profile = stored_profile(entry.mutable_attributes)
            if profile is not None and any(r.asset_id == asset.id for r in profile.references):
                # The deleted image leaves the typed references too (a deleted canonical outdates
                # the sheets); in typed mode the id list is derived again.
                ids = [r.asset_id for r in profile.references if r.asset_id != asset.id]
                hashes = {a.id: a.sha256 for a in await self.repository.list_project_assets_by_ids(asset.project_id, ids)}
                profile = remove_asset(profile, asset.id, sha_of=hashes.get)
                entry.mutable_attributes = {**entry.mutable_attributes, "dna": profile.model_dump(mode="json")}
                if reference_mode(profile) == "typed":
                    entry.reference_asset_ids = derived_reference_ids(profile)
        if deleted_take_ids:
            tasks = (
                await session.execute(
                    select(GenerationTaskRecord).where(
                        GenerationTaskRecord.take_id.in_(deleted_take_ids)
                        | (GenerationTaskRecord.result_asset_id == asset.id)
                    )
                )
            ).scalars().all()
            for task in tasks:
                task.take_id = None
                task.result_asset_id = None
        for take in takes:
            if take.id in deleted_take_ids:
                # The FK would cascade on PostgreSQL; delete explicitly so every backend
                # ends in the same state.
                await session.delete(take)
            else:
                if take.first_frame_asset_id == asset.id:
                    take.first_frame_asset_id = None
                if take.last_frame_asset_id == asset.id:
                    take.last_frame_asset_id = None
