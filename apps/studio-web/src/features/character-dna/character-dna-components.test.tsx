import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement, type ReactNode, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

const mutateSheet = vi.hoisted(() => vi.fn());

vi.mock("@/lib/media/use-asset-media", () => ({
  useAssetMedia: () => ({ data: undefined, isPending: false }),
}));

vi.mock("@/lib/media/use-object-url", () => ({
  useObjectUrl: () => undefined,
}));

vi.mock("@/entities/connection/api", () => ({
  useConnections: () => ({
    isPending: false,
    data: [
      { id: "conn_mock", name: "Mock Model", provider_type: "mock", enabled: true },
      { id: "conn_off", name: "Disabled", provider_type: "muse2api", enabled: false },
      { id: "conn_m2a", name: "muse2api", provider_type: "muse2api", enabled: true },
    ],
  }),
}));

vi.mock("@/features/character-dna/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/character-dna/api")>()),
  useGenerateCharacterSheet: () => ({
    mutate: mutateSheet,
    reset: () => undefined,
    isPending: false,
    error: null,
  }),
}));

import type { ProjectShot } from "@/entities/shot/api";
import type { StoryBibleEntity } from "@/entities/story-bible/api";
import type { CharacterDnaOut, DnaSignatureProp } from "@/features/character-dna/api";
import { CastNavigator } from "@/features/character-dna/components/cast-navigator";
import { CharacterRulesMatrix } from "@/features/character-dna/components/character-rules-matrix";
import { CharacterStageCanvas } from "@/features/character-dna/components/character-stage-canvas";
import { type DnaDraft, DnaSpecEditor } from "@/features/character-dna/components/dna-spec-editor";
import { LineupBoard } from "@/features/character-dna/components/lineup-board";
import { ReviewCompareView } from "@/features/character-dna/components/review-compare-view";
import { SheetGenerateDialog } from "@/features/character-dna/components/sheet-generate-dialog";
import {
  dnaOut,
  dnaOutfit,
  dnaProfile,
  dnaProvenance,
  dnaReference,
  dnaRule,
} from "@/features/character-dna/test-fixtures";

afterEach(() => {
  cleanup();
  mutateSheet.mockReset();
});

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return createElement(QueryClientProvider, { client: queryClient }, children);
}

const mockCharacter: StoryBibleEntity = {
  id: "sb_conan",
  code_name: "char_conan",
  display_name: "Conan Edogawa",
  entry_type: "character",
  immutable_traits: "Thám tử nhí với kính và nơ",
  mutable_attributes: {},
  reference_asset_ids: ["ast_ref_1"],
  requires_reference_lock: true,
};

const mockUnscaledCharacter: StoryBibleEntity = {
  id: "sb_shadow",
  code_name: "char_shadow",
  display_name: "Culprit Silhouette",
  entry_type: "character",
  immutable_traits: "Dark silhouette without measured height",
  mutable_attributes: {},
  reference_asset_ids: [],
  requires_reference_lock: false,
};

const mockShots: ProjectShot[] = [
  {
    id: "sht_1",
    sequence_index: 1,
    title: "Shot 1",
    action: "Conan quan sát hiện trường",
    action_start: "idle",
    action_end: "inspecting",
    approval_state: "draft",
    generation_state: "not_started",
    audio_notes: "",
    camera_angle: "eye_level",
    camera_motion: "static",
    composition: "center",
    continuity_mode: "strict",
    continuity_state: "ok",
    dialogue: "",
    dialogue_lines: [],
    duration_seconds: 3.5,
    emotion: "serious",
    first_frame_asset_id: null,
    first_frame_prompt: "",
    is_scene_master: false,
    last_frame_asset_id: null,
    lighting: "natural",
    lint_report: [],
    location_code: "loc_crime_scene",
    negative_prompt: "",
    next_shot_id: null,
    outfit_overrides: {},
    previous_shot_id: null,
    prompt_final: "",
    prompt_hash: "",
    prop_codes: [],
    reference_asset_ids: [],
    requires_reference_lock: true,
    scene_id: "scn_1",
    screen_direction: "left_to_right",
    selected_take_id: null,
    shot_negative_prompt: "",
    shot_size: "medium",
    subject_codes: ["char_conan", "char_kogoro"],
  },
];

const glasses: DnaSignatureProp = {
  id: "prop_glasses",
  description: "Large black-rimmed glasses",
  ownership: "always_owned",
  default_anchor: { body_part: "face", side: "center" },
  outfit_ids: ["navy_suit"],
  prop_code: null,
  version: 1,
};

const conanProfile = dnaProfile({
  identity: {
    canonical_name: "Conan Edogawa",
    story_age: 17,
    visual_age: 7,
    gender: "male",
    role: "main",
    summary: "Shrunk high-school detective",
  },
  physical: {
    height_cm: 102,
    head_to_body: 4.2,
    body_type: "child",
    skin_tone: "light peach",
    posture: "confident",
    height_relations: [{ relative_to: "char_ran", anchor: "waist", ratio: 0.62 }],
  },
  face: { signature: "round child face", eyes: { shape: "large round", color: "blue" } },
  hair: {
    color: "jet black",
    style: "short with signature spike",
    views: { front: "forehead bangs", back: "rear cowlick" },
  },
  outfits: [
    dnaOutfit({
      id: "navy_suit",
      name: "Classic Navy Suit",
      outerwear: "Navy blue jacket",
      upper: "White collared shirt with red bowtie",
      lower: "Grey shorts",
      footwear: "Red and white sneakers",
      back_view: "Clean navy jacket back",
      palette: ["navy blue", "red", "white"],
    }),
  ],
  active_outfit_id: "navy_suit",
  signature_props: [glasses],
  rules: [
    dnaRule({
      rule_id: "RULE_CONAN_EYEWEAR",
      category: "signature_prop",
      source_paths: ["signature_props.prop_glasses"],
      expected: { type: "prop_at", prop_id: "prop_glasses", body_part: "face", side: "center" },
      severity: "critical",
      status: "approved",
    }),
    dnaRule({
      rule_id: "RULE_CONAN_PROPORTION",
      category: "proportion",
      source_paths: ["physical.head_to_body"],
      expected: { type: "proportion", relative_to: "char_ran", ratio: 0.62, tolerance: 0.1 },
      severity: "major",
      status: "proposed",
    }),
  ],
  references: [
    dnaReference({
      asset_id: "ast_canonical_01",
      kind: "canonical",
      status: "approved",
      panels: ["front"],
    }),
    dnaReference({
      asset_id: "ast_candidate_02",
      kind: "face_sheet",
      status: "candidate",
      panels: ["left_three_quarter", "right_three_quarter"],
    }),
  ],
  provenance: {
    "identity.canonical_name": dnaProvenance("approved"),
    "identity.role": dnaProvenance("proposed"),
    "physical.head_to_body": dnaProvenance("approved"),
    "signature_props.prop_glasses": dnaProvenance("approved"),
  },
});

const mockDnaV2: CharacterDnaOut = dnaOut("char_conan", conanProfile);

/** The page owns the drafts; this harness stands in for it. */
function EditorHarness({ onDraft }: { onDraft?: (draft: DnaDraft) => void }) {
  const [draft, setDraft] = useState<DnaDraft>({});
  return (
    <DnaSpecEditor
      projectId="proj_1"
      character={mockCharacter}
      dna={mockDnaV2}
      isLoading={false}
      draftValues={draft}
      onDraftChange={(next) => {
        setDraft(next);
        onDraft?.(next);
      }}
    />
  );
}

describe("Character DNA Studio v3 Components", () => {
  it("renders CastNavigator and computes shot counts", () => {
    const onSelect = vi.fn();
    render(
      <CastNavigator
        characters={[mockCharacter]}
        shots={mockShots}
        selectedCodeName="char_conan"
        onSelectCharacter={onSelect}
      />,
      { wrapper },
    );

    expect(screen.getByText("Conan Edogawa")).toBeInTheDocument();
    expect(screen.getByText("char_conan")).toBeInTheDocument();
    expect(screen.getByText("1 shot")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("cast-item-char_conan"));
    expect(onSelect).toHaveBeenCalledWith("char_conan");
  });

  it("renders DnaSpecEditor with exact backend paths, rule traceability, and dirty-state tracking", () => {
    const onDraft = vi.fn();
    render(<EditorHarness onDraft={onDraft} />, { wrapper });

    expect(screen.getByDisplayValue("Conan Edogawa")).toBeInTheDocument();
    expect(screen.getByDisplayValue("7")).toBeInTheDocument();

    // Save button is disabled until a field is actually modified
    const saveBtn = screen.getByTestId("save-dna-changes-btn");
    expect(saveBtn).toBeDisabled();

    // Edit visual_age: the draft carries a number (the backend's type), not text
    const ageInput = screen.getByDisplayValue("7");
    fireEvent.change(ageInput, { target: { value: "8" } });
    expect(onDraft).toHaveBeenLastCalledWith({ "identity.visual_age": 8 });
    expect(screen.getByTestId("dirty-fields-badge")).toBeInTheDocument();
    expect(saveBtn).not.toBeDisabled();
    // The input keeps focus-stable identity and shows the typed value.
    expect(screen.getByDisplayValue("8")).toBe(ageInput);

    // Switch to Physical section and verify bidirectional rule traceability on physical.head_to_body
    fireEvent.click(screen.getByTestId("editor-section-physical"));
    expect(screen.getByText("RULE_CONAN_PROPORTION")).toBeInTheDocument();
  });

  it("DnaSpecEditor refuses to save a number outside its range", () => {
    render(<EditorHarness />, { wrapper });
    fireEvent.change(screen.getByDisplayValue("7"), { target: { value: "900" } });
    expect(screen.getByTestId("save-dna-changes-btn")).toBeDisabled();
  });

  it("renders CharacterRulesMatrix with approved and proposed rules", () => {
    render(<CharacterRulesMatrix projectId="proj_1" character={mockCharacter} dna={mockDnaV2} />, {
      wrapper,
    });

    expect(screen.getByText("RULE_CONAN_EYEWEAR")).toBeInTheDocument();
    expect(screen.getByText("RULE_CONAN_PROPORTION")).toBeInTheDocument();
    expect(screen.getByText("Nghiêm trọng")).toBeInTheDocument();
    expect(screen.getByText("Chính")).toBeInTheDocument();
  });

  it("CharacterRulesMatrix asks before deleting a rule", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    render(<CharacterRulesMatrix projectId="proj_1" character={mockCharacter} dna={mockDnaV2} />, {
      wrapper,
    });

    fireEvent.click(screen.getByRole("button", { name: "Xóa quy tắc: RULE_CONAN_EYEWEAR" }));
    expect(await screen.findByRole("alertdialog")).toHaveTextContent(
      "Xóa quy tắc RULE_CONAN_EYEWEAR?",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it("renders CharacterStageCanvas with 5 standardized face panels and no fabricated callouts when empty", () => {
    const onGenerateSheet = vi.fn();
    const emptyPropsDna = dnaOut(
      "char_conan",
      dnaProfile({
        ...conanProfile,
        signature_props: [],
        hair: { color: "black", style: "short", signature_strands: [] },
      }),
    );

    render(
      <CharacterStageCanvas
        projectId="proj_1"
        character={mockCharacter}
        dna={emptyPropsDna}
        onGenerateSheet={onGenerateSheet}
      />,
      { wrapper },
    );

    // 5 anatomical face panel slots are rendered
    expect(screen.getByTestId("face-panel-slot-front")).toBeInTheDocument();
    expect(screen.getByTestId("face-panel-slot-left_three_quarter")).toBeInTheDocument();
    expect(screen.getByTestId("face-panel-slot-right_three_quarter")).toBeInTheDocument();
    expect(screen.getByTestId("face-panel-slot-left_profile")).toBeInTheDocument();
    expect(screen.getByTestId("face-panel-slot-right_profile")).toBeInTheDocument();

    // Proportional head guides render because head_to_body = 4.2 exists
    expect(screen.getByTestId("proportional-head-guides")).toBeInTheDocument();

    // No fabricated callouts when signature_props and signature_strands are empty
    expect(screen.getByTestId("no-callouts-message")).toBeInTheDocument();
    expect(screen.queryByText(/QC Passed/i)).not.toBeInTheDocument();

    // An empty angle asks for exactly that angle; it never borrows another image.
    fireEvent.click(screen.getByTestId("face-panel-slot-left_profile"));
    fireEvent.click(screen.getAllByRole("button", { name: /Tạo Sheet AI/ })[0]);
    expect(onGenerateSheet).toHaveBeenCalledWith({ kind: "face_sheet", panels: ["left_profile"] });
  });

  it("renders LineupBoard separating scaled characters from unscaled characters", () => {
    const dnaMap = new Map<string, CharacterDnaOut>([["char_conan", mockDnaV2]]);
    const onSelect = vi.fn();

    render(
      <LineupBoard
        characters={[mockCharacter, mockUnscaledCharacter]}
        shots={mockShots}
        dnaByCode={dnaMap}
        selectedCodeName="char_conan"
        onSelectCharacter={onSelect}
      />,
      { wrapper },
    );

    expect(screen.getByTestId("lineup-scaled-char_conan")).toBeInTheDocument();
    expect(screen.getByTestId("lineup-unscaled-section")).toBeInTheDocument();
    expect(screen.getByTestId("lineup-unscaled-char_shadow")).toBeInTheDocument();
  });

  it("renders ReviewCompareView with side-by-side and wipe modes plus manual QC checklist", () => {
    render(<ReviewCompareView projectId="proj_1" character={mockCharacter} dna={mockDnaV2} />, {
      wrapper,
    });

    expect(screen.getByTestId("compare-side-by-side-stage")).toBeInTheDocument();
    expect(screen.getByTestId("manual-qc-checklist")).toBeInTheDocument();
    expect(screen.getByText("RULE_CONAN_EYEWEAR")).toBeInTheDocument();

    // Switch to wipe comparison mode
    fireEvent.click(screen.getByTestId("compare-mode-wipe"));
    expect(screen.getByTestId("compare-wipe-stage")).toBeInTheDocument();
  });

  it("ReviewCompareView offers only the decisions the server accepts for the selected image", () => {
    const { rerender } = render(
      <ReviewCompareView projectId="proj_1" character={mockCharacter} dna={mockDnaV2} />,
      { wrapper },
    );
    // A classified candidate: approve, no classify form.
    expect(screen.getByTestId("review-approve-ref-btn")).toBeEnabled();
    expect(screen.queryByTestId("save-classify-btn")).not.toBeInTheDocument();

    // Only a rejected, unclassified image is left: it can be classified, never approved as is.
    const legacyOnly = dnaOut("char_conan", {
      ...conanProfile,
      references: [
        conanProfile.references![0],
        dnaReference({ asset_id: "ast_legacy", kind: "legacy", status: "rejected" }),
      ],
    });
    rerender(<ReviewCompareView projectId="proj_1" character={mockCharacter} dna={legacyOnly} />);
    expect(screen.queryByTestId("review-approve-ref-btn")).not.toBeInTheDocument();
    expect(screen.getByTestId("save-classify-btn")).toBeInTheDocument();
    expect(screen.getByTestId("review-reject-ref-btn")).toBeDisabled();
  });

  it("SheetGenerateDialog sends a prop sheet with its approved prop and only the fields that kind uses", () => {
    render(
      <SheetGenerateDialog
        projectId="proj_1"
        character={mockCharacter}
        profile={conanProfile}
        request={{ kind: "prop_sheet" }}
        onClose={() => undefined}
      />,
      { wrapper },
    );

    // Only the enabled muse2api connection is offered.
    expect(screen.getByRole("option", { name: "muse2api" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Mock Model" })).not.toBeInTheDocument();
    expect(screen.queryByRole("option", { name: "Disabled" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Tạo 1 ảnh" }));
    expect(mutateSheet).toHaveBeenCalledTimes(1);
    expect(mutateSheet.mock.calls[0][0]).toMatchObject({
      connection_id: "conn_m2a",
      kind: "prop_sheet",
      count: 1,
      prop_id: "prop_glasses",
      outfit_id: null,
      panels: null,
    });
  });

  it("SheetGenerateDialog explains why a sheet cannot be drawn before anything is spent", () => {
    render(
      <SheetGenerateDialog
        projectId="proj_1"
        character={mockCharacter}
        profile={{ ...conanProfile, references: [] }}
        request={{ kind: "canonical" }}
        onClose={() => undefined}
      />,
      { wrapper },
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "Nhập ảnh tham chiếu hiện có từ Story Bible trước khi tạo sheet.",
    );
    expect(screen.getByRole("button", { name: "Tạo 1 ảnh" })).toBeDisabled();
  });
});
