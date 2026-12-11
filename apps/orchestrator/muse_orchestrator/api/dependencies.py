from __future__ import annotations

from fastapi import Depends
from muse_orchestrator.core.database import get_db
from muse_orchestrator.services.asset_storage import LocalAssetStorage
from sqlalchemy.ext.asyncio import AsyncSession

from muse_orchestrator.application.character_dna_service import CharacterDnaService
from muse_orchestrator.application.clip_check_service import ClipCheckService
from muse_orchestrator.application.frame_qc_service import FrameQcService
from muse_orchestrator.application.account_service import ConnectionAccountService
from muse_orchestrator.application.batch_service import BatchLaunchService
from muse_orchestrator.application.export_service import ExportJobService
from muse_orchestrator.application.reference_image_service import ReferenceImageService
from muse_orchestrator.application.set_design_service import SetDesignService
from muse_orchestrator.application.script_logic_service import ScriptLogicService
from muse_orchestrator.application.script_normalization_service import ScriptNormalizationService
from muse_orchestrator.application.pipeline_service import PipelineService
from muse_orchestrator.application.queue_service import QueueTaskService
from muse_orchestrator.application.system_service import SystemService
from muse_orchestrator.application.timeline_assembly_service import TimelineAssemblyService
from muse_orchestrator.application.services import (
    AssetService,
    ConnectionService,
    ProjectService,
)
from muse_orchestrator.core.config import settings
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.services.backup_service import BackupService


async def get_studio_repository(
    db: AsyncSession = Depends(get_db),
) -> StudioRepository:
    return StudioRepository(db)


def get_pipeline_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> PipelineService:
    return PipelineService(repository)


def get_script_normalization_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ScriptNormalizationService:
    return ScriptNormalizationService(repository)


def get_frame_qc_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> FrameQcService:
    return FrameQcService(repository)


def get_script_logic_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ScriptLogicService:
    return ScriptLogicService(repository)


def get_clip_check_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ClipCheckService:
    return ClipCheckService(repository)


def get_reference_image_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ReferenceImageService:
    return ReferenceImageService(repository)


def get_set_design_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> SetDesignService:
    return SetDesignService(repository)


def get_project_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ProjectService:
    return ProjectService(repository, LocalAssetStorage(settings.media_root))


def get_connection_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ConnectionService:
    return ConnectionService(repository)


def get_asset_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> AssetService:
    return AssetService(repository, LocalAssetStorage(settings.media_root))


def get_account_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ConnectionAccountService:
    return ConnectionAccountService(repository)


def get_backup_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> BackupService:
    return BackupService(repository, LocalAssetStorage(settings.media_root))


def get_system_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> SystemService:
    return SystemService(repository)


def get_queue_task_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> QueueTaskService:
    return QueueTaskService(repository)


def get_export_job_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> ExportJobService:
    return ExportJobService(repository)


def get_batch_launch_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> BatchLaunchService:
    return BatchLaunchService(repository)


def get_timeline_assembly_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> TimelineAssemblyService:
    return TimelineAssemblyService(repository)


def get_character_dna_service(
    repository: StudioRepository = Depends(get_studio_repository),
) -> CharacterDnaService:
    return CharacterDnaService(repository)
