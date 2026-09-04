import { useAtomValue } from "@effect/atom-react";
import type {
  ExowattHarnessId,
  ExowattHarnessMcpInventory,
  ExowattHarnessMcpInventoryResult,
  ExowattMcpTransport,
} from "@t3tools/contracts";
import {
  CableIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  LoaderIcon,
  PlusIcon,
  RefreshCwIcon,
  ServerIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";

import { useOpenInPreferredEditor } from "../../editorPreferences";
import { cn } from "../../lib/utils";
import { exowattHarnessConfigEnvironment } from "../../state/exowattHarnessConfig";
import { usePrimaryEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { primaryServerAvailableEditorsAtom } from "../../state/server";
import { shellEnvironment } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { revealInFileExplorerLabelForOs } from "../preview/fileExplorerLabel";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "../settings/settingsLayout";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ExowattConnectorsSection } from "./ExowattConnectorsSection";

const EMPTY_INVENTORY: ExowattHarnessMcpInventoryResult = { harnesses: [] };

function splitLines(value: string): ReadonlyArray<string> {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function parseEnvironment(value: string): ReadonlyArray<{ name: string; value: string }> {
  return splitLines(value).map((line) => {
    const separator = line.indexOf("=");
    return separator < 0
      ? { name: line, value: "" }
      : { name: line.slice(0, separator).trim(), value: line.slice(separator + 1) };
  });
}

function HarnessSourceActions({
  path,
  onOpen,
  onReveal,
  revealLabel,
}: {
  readonly path: string;
  readonly onOpen: (path: string) => void;
  readonly onReveal: (path: string) => void;
  readonly revealLabel: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button size="xs" variant="outline" onClick={() => onOpen(path)}>
        <ExternalLinkIcon className="size-3.5" />
        Open in editor
      </Button>
      <Button size="xs" variant="ghost" onClick={() => onReveal(path)}>
        <FolderOpenIcon className="size-3.5" />
        {revealLabel}
      </Button>
    </div>
  );
}

function HarnessMcpSection({
  inventory,
  busyName,
  onAdd,
  onToggle,
  onOpen,
  onReveal,
  revealLabel,
}: {
  readonly inventory: ExowattHarnessMcpInventory;
  readonly busyName: string | null;
  readonly onAdd: (harness: ExowattHarnessId) => void;
  readonly onToggle: (harness: ExowattHarnessId, name: string, enabled: boolean) => void;
  readonly onOpen: (path: string) => void;
  readonly onReveal: (path: string) => void;
  readonly revealLabel: string;
}) {
  const sourcePath = inventory.sourcePaths[0] ?? inventory.rootPath;
  return (
    <SettingsSection
      title={inventory.label}
      icon={<ServerIcon className="size-4.5" />}
      headerAction={
        <Button size="xs" variant="outline" onClick={() => onAdd(inventory.harness)}>
          <PlusIcon className="size-3.5" />
          Add server
        </Button>
      }
    >
      {inventory.warnings.map((warning) => (
        <div
          key={warning}
          className="mx-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs text-destructive sm:mx-4"
        >
          {warning}
        </div>
      ))}
      {inventory.servers.length === 0 ? (
        <div className="mx-3 rounded-xl border border-dashed sm:mx-4">
          <Empty className="min-h-40 gap-3 p-6">
            <EmptyMedia variant="icon">
              <CableIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle className="text-base">No MCP servers configured</EmptyTitle>
              <EmptyDescription>
                Add a server here or edit <span className="font-mono">{sourcePath}</span>.
              </EmptyDescription>
            </EmptyHeader>
            <HarnessSourceActions
              path={sourcePath}
              onOpen={onOpen}
              onReveal={onReveal}
              revealLabel={revealLabel}
            />
          </Empty>
        </div>
      ) : (
        inventory.servers.map((server) => (
          <SettingsRow
            key={server.id}
            title={
              <span className="flex items-center gap-2">
                {server.name}
                <Badge variant={server.status === "enabled" ? "success" : "secondary"}>
                  {server.status}
                </Badge>
              </span>
            }
            description={
              <span className="space-y-1">
                <span className="block">
                  {server.transport === "http"
                    ? server.url
                    : [server.command, ...server.args].filter(Boolean).join(" ")}
                </span>
                <span className="block break-all font-mono text-[11px]">{server.sourcePath}</span>
                {server.envNames.length > 0 ? (
                  <span className="block text-[11px]">
                    Environment: {server.envNames.join(", ")}
                  </span>
                ) : null}
              </span>
            }
            control={
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <HarnessSourceActions
                  path={server.sourcePath}
                  onOpen={onOpen}
                  onReveal={onReveal}
                  revealLabel={revealLabel}
                />
                {inventory.supportsToggle ? (
                  busyName === `${inventory.harness}:${server.name}` ? (
                    <LoaderIcon className="mx-2 size-4 animate-spin text-muted-foreground" />
                  ) : (
                    <Switch
                      aria-label={`${server.status === "enabled" ? "Disable" : "Enable"} ${server.name}`}
                      checked={server.status === "enabled"}
                      onCheckedChange={(enabled) =>
                        onToggle(inventory.harness, server.name, enabled)
                      }
                    />
                  )
                ) : null}
              </div>
            }
          />
        ))
      )}
    </SettingsSection>
  );
}

function AddMcpServerDialog({
  harness,
  label,
  open,
  saving,
  error,
  onOpenChange,
  onSave,
}: {
  readonly harness: ExowattHarnessId | null;
  readonly label: string;
  readonly open: boolean;
  readonly saving: boolean;
  readonly error: string | null;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (input: {
    readonly name: string;
    readonly transport: ExowattMcpTransport;
    readonly command: string;
    readonly url: string;
    readonly args: string;
    readonly env: string;
  }) => void;
}) {
  const [name, setName] = useState("");
  const [transport, setTransport] = useState<ExowattMcpTransport>("stdio");
  const [command, setCommand] = useState("");
  const [url, setUrl] = useState("");
  const [args, setArgs] = useState("");
  const [env, setEnv] = useState("");

  useEffect(() => {
    if (!open) return;
    setName("");
    setTransport("stdio");
    setCommand("");
    setUrl("");
    setArgs("");
    setEnv("");
  }, [harness, open]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>Add MCP server to {label}</DialogTitle>
          <DialogDescription>
            P3 writes this on the selected environment using the harness&apos;s native config
            format.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="space-y-4">
          <label className="block space-y-1.5 text-sm">
            <span className="font-medium">Name</span>
            <Input value={name} onChange={(event) => setName(event.currentTarget.value)} />
          </label>
          <label className="block space-y-1.5 text-sm">
            <span className="font-medium">Transport</span>
            <Select
              value={transport}
              onValueChange={(value) => {
                if (value === "stdio" || value === "http") setTransport(value);
              }}
            >
              <SelectTrigger className="w-full">
                <SelectValue>
                  {transport === "stdio" ? "Command (stdio)" : "URL (HTTP)"}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="stdio">Command (stdio)</SelectItem>
                <SelectItem value="http">URL (HTTP)</SelectItem>
              </SelectPopup>
            </Select>
          </label>
          {transport === "stdio" ? (
            <>
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium">Command</span>
                <Input
                  placeholder="npx"
                  value={command}
                  onChange={(event) => setCommand(event.currentTarget.value)}
                />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium">Arguments</span>
                <Textarea
                  placeholder={"One argument per line\n-y\n@example/server"}
                  value={args}
                  onChange={(event) => setArgs(event.currentTarget.value)}
                />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span className="font-medium">Environment</span>
                <Textarea
                  placeholder={"One KEY=value per line\nAPI_KEY=${API_KEY}"}
                  value={env}
                  onChange={(event) => setEnv(event.currentTarget.value)}
                />
              </label>
            </>
          ) : (
            <label className="block space-y-1.5 text-sm">
              <span className="font-medium">URL</span>
              <Input
                placeholder="https://example.com/mcp"
                value={url}
                onChange={(event) => setUrl(event.currentTarget.value)}
              />
            </label>
          )}
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={
              saving ||
              harness === null ||
              name.trim() === "" ||
              (transport === "stdio" ? command.trim() === "" : url.trim() === "")
            }
            onClick={() => onSave({ name, transport, command, url, args, env })}
          >
            {saving ? (
              <LoaderIcon className="size-4 animate-spin" />
            ) : (
              <PlusIcon className="size-4" />
            )}
            Add server
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function ExowattCustomizeMcpPage() {
  const primaryEnvironment = usePrimaryEnvironment();
  const environmentId = primaryEnvironment?.environmentId ?? null;
  const availableEditors = useAtomValue(primaryServerAvailableEditorsAtom);
  const query = useEnvironmentQuery(
    environmentId === null
      ? null
      : exowattHarnessConfigEnvironment.mcpInventory({ environmentId, input: {} }),
  );
  const addMcpServer = useAtomCommand(exowattHarnessConfigEnvironment.addMcpServer, {
    reportFailure: false,
  });
  const toggleMcpServer = useAtomCommand(exowattHarnessConfigEnvironment.toggleMcpServer, {
    reportFailure: false,
  });
  const revealPath = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const openInEditor = useOpenInPreferredEditor(environmentId, availableEditors);
  const [inventory, setInventory] = useState(EMPTY_INVENTORY);
  const [addingHarness, setAddingHarness] = useState<ExowattHarnessId | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyName, setBusyName] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (query.data) setInventory(query.data);
  }, [query.data]);

  const selectedHarness = useMemo(
    () => inventory.harnesses.find((item) => item.harness === addingHarness) ?? null,
    [addingHarness, inventory.harnesses],
  );
  const os = primaryEnvironment?.serverConfig?.environment.platform.os ?? "unknown";
  const revealLabel = revealInFileExplorerLabelForOs(os);
  const open = (path: string) => void openInEditor(path);
  const reveal = (path: string) => {
    if (environmentId === null) return;
    void revealPath({
      environmentId,
      input: { cwd: path, editor: "file-manager", reveal: true },
    });
  };
  const toggle = (harness: ExowattHarnessId, name: string, enabled: boolean) => {
    if (environmentId === null) return;
    setBusyName(`${harness}:${name}`);
    void (async () => {
      const result = await toggleMcpServer({
        environmentId,
        input: { harness, name, enabled },
      });
      setBusyName(null);
      if (result._tag === "Success") setInventory(result.value);
    })();
  };
  const save = (form: {
    readonly name: string;
    readonly transport: ExowattMcpTransport;
    readonly command: string;
    readonly url: string;
    readonly args: string;
    readonly env: string;
  }) => {
    if (environmentId === null || addingHarness === null) return;
    setSaving(true);
    setFormError(null);
    void (async () => {
      const result = await addMcpServer({
        environmentId,
        input: {
          harness: addingHarness,
          name: form.name.trim(),
          transport: form.transport,
          ...(form.transport === "stdio"
            ? { command: form.command.trim() }
            : { url: form.url.trim() }),
          args: [...splitLines(form.args)],
          env: [...parseEnvironment(form.env)],
        },
      });
      setSaving(false);
      if (result._tag === "Success") {
        setInventory(result.value);
        setAddingHarness(null);
      } else {
        setFormError(
          "P3 could not update this harness config. Check the values and file permissions.",
        );
      }
    })();
  };

  return (
    <>
      <SettingsPageContainer className="gap-10" width="wide">
        <section className="flex flex-col gap-3 px-3 sm:flex-row sm:items-end sm:justify-between sm:px-4">
          <div>
            <h2 className="text-xl font-semibold tracking-tight">Model Context Protocol</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
              Servers are discovered on the active P3 environment, including SSH remotes. Secret
              environment values are never returned to the browser.
            </p>
          </div>
          <Button size="sm" variant="outline" disabled={query.isPending} onClick={query.refresh}>
            <RefreshCwIcon className={cn("size-4", query.isPending && "animate-spin")} />
            Refresh
          </Button>
        </section>

        {environmentId === null ? (
          <Empty className="min-h-80">
            <EmptyMedia variant="icon">
              <ServerIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>No environment selected</EmptyTitle>
              <EmptyDescription>
                Connect a P3 environment to inspect its harness configs.
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : query.isPending && inventory.harnesses.length === 0 ? (
          <div className="flex min-h-80 items-center justify-center text-sm text-muted-foreground">
            <LoaderIcon className="mr-2 size-4 animate-spin" />
            Reading harness configs…
          </div>
        ) : query.error ? (
          <Empty className="min-h-80">
            <EmptyMedia variant="icon">
              <CableIcon />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>Could not read harness configs</EmptyTitle>
              <EmptyDescription>Check the active environment and try again.</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <>
            <ExowattConnectorsSection
              environmentId={environmentId}
              inventories={inventory.harnesses}
              onInventoryChange={setInventory}
            />
            {inventory.harnesses.map((item) => (
              <HarnessMcpSection
                key={item.harness}
                inventory={item}
                busyName={busyName}
                onAdd={(harness) => {
                  setFormError(null);
                  setAddingHarness(harness);
                }}
                onToggle={toggle}
                onOpen={open}
                onReveal={reveal}
                revealLabel={revealLabel}
              />
            ))}
          </>
        )}
      </SettingsPageContainer>

      <AddMcpServerDialog
        harness={addingHarness}
        label={selectedHarness?.label ?? "harness"}
        open={addingHarness !== null}
        saving={saving}
        error={formError}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !saving) setAddingHarness(null);
        }}
        onSave={save}
      />
    </>
  );
}
