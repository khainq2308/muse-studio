from __future__ import annotations

from muse_orchestrator.application.services import ApplicationError
from muse_orchestrator.infrastructure.repositories import StudioRepository
from muse_orchestrator.models.domain import ExportJobRecord, ExportJobState

EXPORT_NOT_FOUND_MESSAGE = "Không tìm thấy Export Job."
EXPORT_CANCELED_MESSAGE = "Export was canceled by the user before it finished."
EXPORT_ALREADY_FINISHED_CATEGORY = "export_already_finished"


class ExportJobService:
    """Use cases for timeline export jobs (cancellation)."""

    def __init__(self, repository: StudioRepository) -> None:
        self.repository = repository

    async def cancel_export(self, project_id: str, export_id: str) -> ExportJobRecord:
        """Cancel a QUEUED/RUNNING export of ``project_id``.

        The state change is one atomic conditional UPDATE, so a job that finishes at the
        same moment is never flipped to CANCELED (409 ``export_already_finished``) and the
        worker's own terminal write is guarded the other way round. A RUNNING render is
        stopped cooperatively by the worker, which polls the stored state. Canceling an
        already CANCELED job is idempotent.
        """
        job = await self._get_project_export(project_id, export_id)
        if job.state == ExportJobState.CANCELED:
            return job
        if job.state in (ExportJobState.QUEUED, ExportJobState.RUNNING):
            await self.repository.cancel_export_job(export_id, message=EXPORT_CANCELED_MESSAGE)
            job = await self._get_project_export(project_id, export_id)
            if job.state == ExportJobState.CANCELED:
                return job
        raise ApplicationError(
            409,
            f"Export already finished (state: {job.state.value}); it can no longer be canceled.",
            category=EXPORT_ALREADY_FINISHED_CATEGORY,
            retryable=False,
        )

    async def _get_project_export(self, project_id: str, export_id: str) -> ExportJobRecord:
        job = await self.repository.get_export_job(export_id)
        if job is None or job.project_id != project_id:
            raise ApplicationError(404, EXPORT_NOT_FOUND_MESSAGE)
        return job
