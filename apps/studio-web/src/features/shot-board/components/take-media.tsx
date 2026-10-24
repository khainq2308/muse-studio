import { TakeMedia as SharedTakeMedia } from "@/components/shared/take-media";
import { takeActionErrorMessage } from "@/features/shot-board/takes";

/** Shared media well with the Shot Board's take-specific preview error wording. */
export function TakeMedia(props: Parameters<typeof SharedTakeMedia>[0]) {
  return (
    <SharedTakeMedia
      previewErrorMessage={(error) => takeActionErrorMessage(error, "preview")}
      {...props}
    />
  );
}
