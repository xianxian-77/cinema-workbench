# Yuanzhu Film Studio

A local-first desktop workspace for teams producing episodic AI video. A producer can revise a script, check the visual references for a scene, generate a shot and take it into the edit. The project keeps the selected version, its source assets and the generation job together.

![Five-floor production studio, with six workstations from script to edit](docs/images/studio-overview.png)

*Read the building from the bottom up. The script starts on the ground floor. Above it, scene breakdowns and asset preparation share a floor because both can proceed in parallel. The upper floors handle planning, video generation and editing. This capture shows the current Chinese interface with all floors open in a test project.*

## Why I built it

I followed a production team’s existing process from script to finished sequence. The team used separate tools to revise scripts, make reference images and generate video. A producer had to read long model responses, copy material between tools and check which revision to use. I designed and developed the desktop application independently, then gave each iteration to users to try.

I counted eight places where a producer had to intervene in the original workflow. For the team’s routine drama productions, I automated the handoffs and kept two main review points where judgment mattered: **revising prompts** and **checking assets**. Early trials also exposed a problem in my own design. Producers could not tell which of several similar buttons to use. I put both planning routes in one workstation and made each route show its own controls only after selection. The commissioning team uses the application for batch drama production.

## From script to edit

The Three.js studio arranges six workstations across five floors. The production process branches at planning: a producer can use reference images and storyboards, or block out camera movement with a 3D previsualization.

```mermaid
flowchart LR
    Script --> Scenes[Scene breakdown]
    Script --> Assets[Asset preparation and review]
    Scenes --> Plan[Production plan]
    Assets --> Plan
    Plan --> Images[Image-based planning]
    Plan --> Previs[3D previsualization]
    Images --> Shots[Review shot prompts and inputs]
    Previs --> Shots
    Shots --> Video[Generate video]
    Video --> Edit[Edit and export]
```

A script produces a structured, five-part scene breakdown. The producer can adopt a breakdown and adjust duration, shot density and pacing before generating a production plan. Shot preparation starts when the plan is requested. Opening a workstation lets the producer inspect existing material without starting a generation job.

## Engineering decisions

| Production problem | Implementation |
| --- | --- |
| Model responses are difficult to reuse across stages. | Text, image and video providers sit behind a desktop command layer. Structured outputs carry scene and shot data from one stage into the next. At submission, the application checks the selected version and the inputs the job actually requires. |
| A producer changes plans while a generation job is running. | The desktop process tracks the job independently of the editor window. When the result arrives, it checks the plan it was requested for. A late result stays in history if the producer has adopted another plan. |
| A production assistant needs different capabilities at different stages. | The stage limits the tools available to the assistant. Write approvals apply to the version the producer reviewed. Editing the target invalidates that approval. |
| A reusable style rule can sound plausible and still produce the wrong output. | The skill workflow extracts candidate rules from references, runs isolated trials and records the resulting artifacts. A reviewer can inspect the evidence before approving a rule version for use in a project. These skills are versioned production instructions. |
| Two people need the same assets while keeping independent local projects. | An optional SMB/NAS library handles shared materials and project handoff. The receiving workstation verifies files against a SHA-256 manifest and restores its own copy. Local editing can continue while the share is unavailable. |

## Running from source

Use Node.js **22.13 or newer** and npm. From the repository root, run

```sh
npm ci
npm run dev
```

For a normal desktop build, run

```sh
npm run build
npm start
```

Development and normal builds use separate output directories. Restart Electron after changing the main process or preload bridge. The application's current interface is in Chinese.

**Platform support.** The original distribution targets Apple Silicon macOS. The Windows x64 source build has a separate development path. Windows skips automatic preparation of some external tools. Editing, media processing and provider-specific generation can require a locally available editor runtime, browser, FFmpeg/FFprobe or provider CLI. Configure generation providers with your own credentials in application settings before submitting jobs.

## Exploring the code

| Entry point | What to look for |
| --- | --- |
| [Three.js studio](studio-3d/) | Spatial navigation and the workstations that expose the production workflow. |
| [Electron preload bridge](src/main/preload.ts) | The operations the renderer can request from the desktop process. |
| [Production commands](src/shared/production-command-schema.json) and [dispatcher](src/main/production/command-entry.ts) | The shared contract that connects interface actions with production services. |
| [Production services](src/main/production/) | Provider adapters, job orchestration, stage-specific assistant tools and submission checks. |
| [Desktop core](src/main/core/) | Local persistence with SQLite, shared library access, skill trials and approval records. |
| [Tests](tests/) | Command contracts, browser interactions, recovery paths and media workflows. |

## Verification

| Command | Scope |
| --- | --- |
| `npm run typecheck` | TypeScript, architecture rules, documentation checks and command schema consistency. |
| `npm test` | Fast workflow and command contract checks. |
| `npm run test:logic` | Logic and contract tests. |
| `npm run test:browser` | Browser-based interaction tests. |
| `npm run test:media` | Media and editor integration tests. |
| `npm run test:all` | The full suite, including the browser and media groups. |

For tests that launch the desktop application, set `STUDIO_TEST_MODE=1` and `STUDIO_DATA_DIR` to a separate absolute directory outside your production project data. Media and provider integration flows require their respective runtimes.
