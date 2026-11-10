import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../test/render";
import { ExowattPhononDestinationHint } from "../components/exowatt/ExowattPhononDestinationHint";
import { useExowattLocalVoiceDefault } from "./exowattLocalVoice";

const mocks = vi.hoisted(() => ({
  choose: vi.fn(),
  models: [] as { id: string }[],
  capable: true,
}));
vi.mock("../env", () => ({ isElectron: true }));
vi.mock("../state/environments", () => ({
  usePrimaryEnvironmentId: () => "local-mac",
  useEnvironment: (id: string | null) =>
    id
      ? { serverConfig: { environment: { capabilities: { voiceTranscription: mocks.capable } } } }
      : null,
}));
const connection = { httpBaseUrl: "http://127.0.0.1" };
vi.mock("../state/session", async () => {
  const Option = await import("effect/Option");
  return {
    useEnvironmentScope: () => true,
    usePreparedConnection: (id: string | null) => (id ? Option.some(connection) : Option.none()),
  };
});
vi.mock("@t3tools/client-runtime/voice-input", () => ({
  getEnvironmentSpeechModels: () => "models-request",
}));
vi.mock("./runEnvironmentSpeech", () => ({
  runEnvironmentSpeech: async () => ({ models: mocks.models }),
}));
vi.mock("./voiceConsent", () => ({ chooseAudioDestination: mocks.choose }));

function setup(input: { models?: { id: string }[]; capable?: boolean } = {}) {
  mocks.choose.mockReset();
  mocks.models = input.models ?? [];
  mocks.capable = input.capable ?? true;
}

function FirstRun(props: { firstRun: boolean }) {
  useExowattLocalVoiceDefault(props.firstRun);
  return null;
}

it("defaults a desktop first run to this machine and never overrides a saved choice", async () => {
  setup();
  {
    await using _screen = await render(<FirstRun firstRun />);
    await vi.waitFor(() =>
      expect(mocks.choose).toHaveBeenCalledWith({
        kind: "environment",
        environmentId: "local-mac",
      }),
    );
  }
  setup();
  {
    await using _screen = await render(<FirstRun firstRun={false} />);
  }
  expect(mocks.choose).not.toHaveBeenCalled();
  setup({ capable: false });
  {
    await using _screen = await render(<FirstRun firstRun />);
  }
  expect(mocks.choose).not.toHaveBeenCalled();
});

it("suggests this Mac for a remote destination only when its catalog offers Phonon-2", async () => {
  setup({ models: [{ id: "FermionResearch/Phonon-2-CoreML" }] });
  {
    await using _screen = await render(
      <ExowattPhononDestinationHint destinationEnvironmentId={"devbox" as never} />,
    );
    await page.getByRole("button", { name: "Use this Mac" }).click();
    expect(mocks.choose).toHaveBeenCalledWith({ kind: "environment", environmentId: "local-mac" });
  }
  setup({ models: [{ id: "handy-computer/parakeet-unified-en-0.6b-gguf" }] });
  {
    await using screen = await render(
      <ExowattPhononDestinationHint destinationEnvironmentId={"devbox" as never} />,
    );
    await expect.element(screen.getByText(/Phonon-2/)).not.toBeInTheDocument();
  }
  setup({ models: [{ id: "FermionResearch/Phonon-2-CoreML" }] });
  {
    await using screen = await render(
      <ExowattPhononDestinationHint destinationEnvironmentId={"local-mac" as never} />,
    );
    await expect.element(screen.getByText(/Phonon-2/)).not.toBeInTheDocument();
  }
});
