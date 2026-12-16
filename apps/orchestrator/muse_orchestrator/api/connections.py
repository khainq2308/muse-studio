from __future__ import annotations

from datetime import datetime
from fastapi import APIRouter, Depends, status
from pydantic import BaseModel, Field

from muse_orchestrator.api.dependencies import get_connection_service
from muse_orchestrator.api.response_types import JsonValue
from muse_orchestrator.application.services import ConnectionService
from muse_orchestrator.models.domain import ConnectionHealthState, ProviderConnection
from muse_orchestrator.services.account_pool import connection_supports_video_references

router = APIRouter(prefix="/api/v1/connections", tags=["Connections"])


class ConnectionCreateIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=128)
    provider_type: str = Field(default="muse2api", pattern=r"^(muse2api|mock)$")
    base_url: str = Field(..., min_length=4, max_length=512)
    api_key: str | None = Field(default=None, max_length=4096)
    proxy_display_host: str | None = Field(default=None, max_length=255)
    timeout_seconds: float = Field(default=30.0, ge=5.0, le=120.0)
    max_concurrency: int = Field(default=2, ge=1, le=20)
    enabled: bool = True


class ConnectionUpdateIn(BaseModel):
    """Connection settings to change; omitted fields keep their value. An empty ``api_key``
    keeps the stored key; the provider type cannot change."""

    model_config = {"extra": "forbid"}

    name: str | None = Field(default=None, min_length=1, max_length=128)
    base_url: str | None = Field(default=None, min_length=4, max_length=512)
    api_key: str | None = Field(default=None, max_length=4096)
    timeout_seconds: float | None = Field(default=None, ge=5.0, le=120.0)
    max_concurrency: int | None = Field(default=None, ge=1, le=20)
    enabled: bool | None = None


class ConnectionOut(BaseModel):
    id: str
    name: str
    provider_type: str
    base_url: str
    api_key_masked: str
    proxy_display_host: str | None
    timeout_seconds: float
    max_concurrency: int
    enabled: bool
    health_state: ConnectionHealthState
    latency_ms: float | None
    capabilities_snapshot: dict[str, JsonValue]
    last_error_redacted: str | None
    last_checked_at: datetime | None
    video_references_supported: bool = Field(
        description=(
            "Whether video tasks on this connection send Story Bible / shot reference images to "
            "the provider. Under MUSE2API_VIDEO_PAYLOAD_PROFILE=www222fff this is true only once "
            "\"Test & probe\" found a gateway that attaches them next to the first frame "
            "(/readyz driver.capabilities.video_references); otherwise the shot is still "
            "rendered, without them."
        )
    )

    model_config = {"from_attributes": True}


def _to_connection_out(connection: ProviderConnection) -> ConnectionOut:
    return ConnectionOut(
        id=connection.id,
        name=connection.name,
        provider_type=connection.provider_type,
        base_url=connection.base_url,
        api_key_masked=connection.api_key_masked,
        proxy_display_host=connection.proxy_display_host,
        timeout_seconds=connection.timeout_seconds,
        max_concurrency=connection.max_concurrency,
        enabled=connection.enabled,
        health_state=connection.health_state,
        latency_ms=connection.latency_ms,
        capabilities_snapshot=connection.capabilities_snapshot,
        last_error_redacted=connection.last_error_redacted,
        last_checked_at=connection.last_checked_at,
        video_references_supported=connection_supports_video_references(connection),
    )


@router.post("", response_model=ConnectionOut, status_code=status.HTTP_201_CREATED)
async def create_connection(
    payload: ConnectionCreateIn,
    service: ConnectionService = Depends(get_connection_service),
) -> ConnectionOut:
    connection = await service.create_connection(payload.model_dump())
    return _to_connection_out(connection)


@router.get("", response_model=list[ConnectionOut])
async def list_connections(
    service: ConnectionService = Depends(get_connection_service),
) -> list[ConnectionOut]:
    return [_to_connection_out(connection) for connection in await service.list_connections()]


@router.patch("/{connection_id}", response_model=ConnectionOut)
async def update_connection(
    connection_id: str,
    payload: ConnectionUpdateIn,
    service: ConnectionService = Depends(get_connection_service),
) -> ConnectionOut:
    """Change a connection's name, URL, API key, timeout, concurrency or enabled flag. A new URL
    or key resets the health to ``unknown`` until the connection is tested again."""
    connection = await service.update_connection(connection_id, payload.model_dump(exclude_unset=True))
    return _to_connection_out(connection)


@router.post("/{connection_id}/test", response_model=ConnectionOut)
async def test_and_probe_connection(
    connection_id: str,
    service: ConnectionService = Depends(get_connection_service),
) -> ConnectionOut:
    return _to_connection_out(await service.test_connection(connection_id))


class AccountQuotaOut(BaseModel):
    """What the gateway last read from one muse.ai account's Usage settings."""

    account_id: str
    label: str
    enabled: bool
    status: str = Field(description="Gateway account status: active, cooling, invalid, …")
    plan: str | None = None
    weekly_used_pct: float | None = Field(default=None, description="Share of the weekly allowance used, 0–100.")
    resets_at: str | None = Field(default=None, description="When the weekly allowance resets, as muse.ai words it.")
    extra_left: str | None = Field(
        default=None, description="Extra tokens left beyond the weekly allowance, as muse.ai words it (\"875 million tokens left\")."
    )
    found: bool = Field(default=False, description="True when the weekly usage was read; false: no reading.")
    checked_at: float | None = Field(default=None, description="Unix time of the reading on the gateway.")
    error: str | None = Field(default=None, description="Why a fresh reading failed; the last one is shown.")


def _number(value: object) -> float | None:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def _text(value: object) -> str | None:
    return value.strip() or None if isinstance(value, str) else None


def _quota_out(item: dict) -> AccountQuotaOut:
    quota = item.get("quota") if isinstance(item.get("quota"), dict) else {}
    return AccountQuotaOut(
        account_id=item["account_id"],
        label=item.get("label") or "",
        enabled=bool(item.get("enabled")),
        status=item.get("status") or "",
        plan=_text(quota.get("plan")),
        weekly_used_pct=_number(quota.get("weekly_used_pct")),
        resets_at=_text(quota.get("resets_at")),
        extra_left=_text(quota.get("extra_left")) or (
            str(int(n)) if (n := _number(quota.get("extra_left"))) is not None else None
        ),
        found=quota.get("found") is True,
        checked_at=_number(quota.get("checked_at")),
        # A fresh read that failed, else why the gateway's own reading found no usage.
        error=item.get("error") or (
            f"muse.ai: {reading_error}"
            if quota.get("found") is not True and (reading_error := _text(quota.get("error")))
            else None
        ),
    )


@router.get("/{connection_id}/quota", response_model=list[AccountQuotaOut])
async def connection_account_quotas(
    connection_id: str,
    refresh: bool = False,
    service: ConnectionService = Depends(get_connection_service),
) -> list[AccountQuotaOut]:
    """Usage of each muse.ai account behind a muse2api connection (read-only, spends nothing)."""
    return [_quota_out(item) for item in await service.account_quotas(connection_id, refresh=refresh)]
