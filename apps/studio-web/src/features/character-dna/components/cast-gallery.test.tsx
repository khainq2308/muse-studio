import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import { CastGallery } from "@/features/character-dna/components/cast-gallery";

afterEach(() => cleanup());

function character(code: string, name: string): StoryBibleEntity {
  return {
    id: code,
    code_name: code,
    display_name: name,
    entry_type: "character",
    immutable_traits: "",
    mutable_attributes: {},
    reference_asset_ids: [],
    requires_reference_lock: false,
  } as StoryBibleEntity;
}

const cast = [
  character("RAN", "Ran Mori"),
  character("KOGORO", "Kogoro Mori"),
  character("CONAN", "Conan"),
  character("KENJI", "Kenji"),
  character("DAIKI", "Daiki"),
];
const shots = [
  { subject_codes: ["RAN", "CONAN"] },
  { subject_codes: ["RAN"] },
] as unknown as ProjectShot[];

function renderGallery(onOpen = vi.fn()) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CastGallery characters={cast} shots={shots} onOpen={onOpen} />
    </QueryClientProvider>,
  );
  return onOpen;
}

describe("CastGallery", () => {
  it("shows the cast as cards with their shot counts and DNA state, and opens one", async () => {
    const user = userEvent.setup();
    const onOpen = renderGallery();

    expect(screen.getByText("0/5 nhân vật đã đủ DNA")).toBeInTheDocument();
    const ran = screen.getByTestId("cast-card-RAN");
    expect(ran).toHaveTextContent("Ran Mori");
    expect(ran).toHaveTextContent("2 shot");
    expect(ran).toHaveTextContent("Cần hoàn thiện DNA");
    await user.click(ran);
    expect(onOpen).toHaveBeenCalledWith("RAN");
  });

  it("filters a large cast by name or code", async () => {
    const user = userEvent.setup();
    renderGallery();
    await user.type(screen.getByRole("searchbox", { name: "Tìm diễn viên..." }), "mori");
    expect(screen.getByTestId("cast-card-RAN")).toBeInTheDocument();
    expect(screen.getByTestId("cast-card-KOGORO")).toBeInTheDocument();
    expect(screen.queryByTestId("cast-card-CONAN")).not.toBeInTheDocument();
  });
});
