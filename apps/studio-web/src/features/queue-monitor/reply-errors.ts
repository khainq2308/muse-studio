import { ApiError } from "@/lib/api/client";
import i18n from "@/lib/i18n";

/** Operator-facing message for a failed `POST /api/v1/queue/tasks/{task_id}/reply`. */
export function queueReplyErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return i18n.t("queue-monitor:errors.questionExpired");
    if (error.status === 404) return i18n.t("queue-monitor:errors.taskNotFound");
    if (error.status === 422) {
      return i18n.t("queue-monitor:errors.answerRejected", { message: error.message });
    }
    if (error.status === 401 || error.status === 403) {
      return i18n.t("queue-monitor:errors.replyAuthRequired");
    }
    return i18n.t("queue-monitor:errors.replyFailed", { message: error.message });
  }
  return error instanceof Error
    ? i18n.t("queue-monitor:errors.replyFailed", { message: error.message })
    : i18n.t("queue-monitor:errors.replyFailedGeneric");
}
