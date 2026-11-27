import { expect, it } from "@effect/vitest";

import { parsePiDiscoveredCommands, piPromptAuthor } from "./commands.ts";

it("marks only a person typing in this thread as the prompt's human author", () => {
  expect(piPromptAuthor({ createdBy: "user" })).toBe("human");
  expect(piPromptAuthor({ createdBy: "agent" })).toBe("agent");
  expect(piPromptAuthor({ createdBy: "system" })).toBe("agent");
  // thread_send / thread_forward from another thread, and scheduled-task prompts.
  expect(piPromptAuthor({ createdBy: "user", senderThreadId: "thread:other" })).toBe("agent");
  expect(piPromptAuthor({ createdBy: "user", scheduledTaskId: "task:daily" })).toBe("agent");
});

it("maps current Pi skill metadata to T3's user and project skill scopes", () => {
  expect(
    parsePiDiscoveredCommands({
      commands: [
        {
          name: "skill:global-review",
          description: "Review changes.",
          source: "skill",
          sourceInfo: {
            path: "/home/test/.agents/skills/global-review/SKILL.md",
            scope: "user",
          },
        },
        {
          name: "skill:project-deploy",
          description: "Deploy this project.",
          source: "skill",
          sourceInfo: {
            path: "/workspace/.agents/skills/project-deploy/SKILL.md",
            scope: "project",
          },
        },
        { name: "hello", description: "Say hello.", source: "extension" },
      ],
    }),
  ).toEqual({
    skills: [
      {
        name: "global-review",
        description: "Review changes.",
        path: "/home/test/.agents/skills/global-review/SKILL.md",
        scope: "user",
        enabled: true,
      },
      {
        name: "project-deploy",
        description: "Deploy this project.",
        path: "/workspace/.agents/skills/project-deploy/SKILL.md",
        scope: "project",
        enabled: true,
      },
    ],
    slashCommands: [{ name: "hello", description: "Say hello." }],
  });
});
