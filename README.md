<p align="center">
  <img src="media/logo.png" width="76" alt="">
</p>

<h1 align="center">Copado Release Assistant</h1>

<p align="center">
  Resolve Copado promotion conflicts, pre-check them and upload — without leaving VS Code.
</p>

<p align="center">
  <a href="https://github.com/nikeshvarma/Copado-Release-Assistant/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/nikeshvarma/Copado-Release-Assistant?label=release"></a>
  <a href="https://github.com/nikeshvarma/Copado-Release-Assistant/actions/workflows/test.yml"><img alt="CI" src="https://github.com/nikeshvarma/Copado-Release-Assistant/actions/workflows/test.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-blue"></a>
  <a href="https://code.visualstudio.com/"><img alt="VS Code 1.90 or later" src="https://img.shields.io/badge/VS%20Code-1.90%20or%20later-007ACC?logo=visualstudiocode"></a>
  <a href="https://developer.salesforce.com/tools/salesforcecli"><img alt="Salesforce CLI v2" src="https://img.shields.io/badge/Salesforce%20CLI-v2-00A1E0?logo=salesforce"></a>
</p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="docs/RESOLUTION.md">How resolution works</a> ·
  <a href="#safety">Safety</a> ·
  <a href="#configuration">Configuration</a> ·
  <a href="#development">Development</a>
</p>

![The merge editor in three panels: a Lightning page's two conflicts - the promotion branch's side, the resolution, the feature branch's side](media/readme/merge-editor.png)

## Features

What it reads, what it writes, and the rules for each kind of file, in one page: [How resolution works](docs/RESOLUTION.md) — and every rule, numbered, in the [Rule book](docs/RULES.md).

### Promotion conflicts, resolved without losing anything

Open a promotion that stopped on a merge conflict — by its number or its Copado link, in the **Promotion** tab's one box — and every conflicted file is fetched at once. The header has the promotion's route, stories and login, a strip of every file by state and the **Files**, **Components** and **Pre-check** tabs under it.

The files are grouped *To resolve*, *Ready to upload*, *Uploaded* and *Resolve in Copado*, and inside each group by type — *Apex*, *Flows*, *Lightning pages*, *Permission sets* and the rest — each with its count. Chips filter by state; only *To resolve* opens by itself; a type with many files shows five and *N more*. Tick files — or *select all* in a group — and the selection bar offers **Use feature**, **Keep target** and **Mark ready** for all of them. **Up** and **Down** move through the list, **Space** selects, **Enter** opens.

Each file's panel has one row of actions, the main one first: **Resolve** (with *Upload this file* beside it when it would upload as it is), or **Upload this file** for a file that is ready — then **Keep target file**, **Use feature file**, **Compare sides**, **Copy resolution** and **Reset to Copado's file**. Under them, **Details**: the branches, where your resolution goes, where it started — Copado's conflict file, the file cut one choice per element, or the branches — and its checks. *Also in conflict for …* says when Copado made a conflict file for more than one story. Files that are neither code nor metadata (static resources, images, JSON) are resolved in Copado: never opened here, never uploaded from here.

![A promotion: the strip of every file by state, the files with their chips and boxes, a file's panel with Resolve first and its details](media/readme/promotion.png)

### See what the stories committed

The **Components** tab lists every component the promotion's stories committed, grouped by type: its action, its story and where it stands — a conflict to resolve or resolved, on the branch, or not on the branch after a pre-check. Filter by what needs doing or by name; a conflict opens its file.

![The Components tab: filters with counts, one line per component, type groups](media/readme/components.png)

### A merge editor built for Salesforce metadata and code

**Which files open here** is a setting, `cmr.merge.editor`: *Merge editor for permission sets, profiles, labels, translations* (the default — everything else in VS Code's own editor), *Merge editor for all metadata* (code in VS Code's editor), *Merge editor for everything*, or *VS Code's own editor for everything* — permission sets and profiles too, without the entry-by-entry join and its protection of the target's access. The editor's status bar says why a file opened in it, with **Change** one click from the setting. A file still holding a conflict is never uploaded, whichever editor resolved it.

Everything starts from **Copado's conflict file**: git had the common ancestor, so whatever only one story changed is merged already and stays as it is. Only git's **conflicts** are choices — **Accept target**, **Accept feature**, and for code (or two entries added at the same place) **Accept both**. Where Copado made one block of many entries — a layout's sections, a flow's elements, a page's components — the block is cut **one choice per element**, matched by each type's own keys, when that leaves less to read and taking every choice the target's way still gives the target's file back line for line. **Keep target file** and **Use feature file** on the toolbar take one side whole (Use feature file is never offered for permission sets, profiles, labels or translations).

**One colour each**, VS Code's own diff colours, so they follow your theme and high contrast: **red** removed, whatever the reason; **green** added; **blue** changed or moved; **amber** a conflict still to choose — on the lines, the edge of each pane, the scroll bar and the counts on the toolbar. In two or three panels a removal is red on the left with a red gap beside it on the right and its reason on the row — *Removed*, *Duplicate*, *Moved · now at line N* — never red without a reason. It opens in Copado's three panels — *Conflicts in Promotion branch*, *Resolution*, *Conflicts in Feature branch* — level with each other; **View** switches to one panel or two, and remembers it. Every choice is undone with `Ctrl+Z`.

**Permission sets, profiles, muting permission sets, labels and translations** are joined entry by entry: the target's entries kept as they are, the feature's added or applied, an entry both have once — matched by what identifies it, a field permission by its field. **Nothing of the target is removed, and nothing that grants less is taken for you**: where the feature would turn access off, the entry is yours to choose. An entry the target has twice loses its second copy — *Duplicate*, with **Keep**; twice and different, the copy granting more is kept, with **Keep … instead**. A save never leaves a gap: with conflicts unresolved, **Save** offers to keep the target's version for them, or to go back.

![A permission set joined: entries the target had twice taken out, red with their reason, the feature's entry added in green](media/readme/duplicates.png)

Broken XML is underlined where it breaks; duplicates are marked with the line they repeat; **Format and Order Metadata** and **Remove Duplicate Entries** are in the right-click menu for permission sets, profiles, labels and translations — never a layout, a page or a flow, whose order is what users see. Parent elements stay pinned as you scroll, elements fold, matching tags light up, and **View** has zoom, word wrap that keeps the panes level, and a divider to drag.

### Code, too

**Apex**, **Lightning web component** JavaScript, HTML and CSS, **Visualforce** and **Aura** conflicts open in the same editor and the same colours, from Copado's conflict file as git merged it. Each conflict shows both versions, neither in your resolution until you choose **Accept target**, **Accept feature** or **Accept both**; a version that removes lines says so. The conflict markers are never shown, and brackets that do not balance or a member defined twice are underlined once the conflicts are resolved.

![Apex in three panels: two conflicts between the promotion branch's side and the feature branch's](media/readme/code.png)

### Validate before Copado does

Check a promotion's resolutions against the target org — check-only, nothing deploys. **Only what is needed, only once**: a promotion fetched before opens from your machine — Copado is asked again only by **Refresh**; what Copado said for the pre-check is kept until then; and the repository's files are kept by branch and commit — while the branch is at the same commit, nothing is read from it again, and when it moves, one listing of the branch says where each file is. Only what the stories' commits list is read from the repository — each component's own files, an object its own file and never its whole folder — with your resolutions on top; **Cancel** stops it. Labels, email templates, groups, queues, notification types, reports, dashboards and more are found by their own files — a labels file holds only the labels listed — and a type the pre-check cannot read yet is said as that, never as missing from the branch.

**What the pre-check validates** is yours to change: every file it validates is listed — from the commits, your resolutions, and your own changes — and you can **add a file from anywhere**, **edit** or **remove** any of them (removed ones are left out of the validation only), then run again — **filtered by type** (Apex, fields, flows, validation rules, permission sets… each with its count) and searched, grouped under each type. Your changes are kept with the promotion and applied on top every run; **Undo** puts a file back as the commits have it. After a run that passed, the page sums up what you added, edited and removed, and carries it over: **Save the files to a folder…** (each at its project path, ready to recommit in Copado), **Open as package.xml**, **Copy the removed list**, and a changes report — an edited resolution goes up from the Files tab.

While it runs, the pre-check shows its steps, what it borrowed and what is left to commit, and its log — and below them, folded to one line until you open it, the list of what it validates.

![The pre-check while it runs: its steps and log, the list of what it validates folded below](media/readme/precheck-run.png)

![A passed pre-check with your changes: what you added, edited and removed, and how to carry them over](media/readme/precheck-changes.png)

When a pre-check stops at something the target does not have — a field, a class — what is missing is read from the errors and listed, each with what needs it. **Add to pre-check** borrows it from the source org, read-only, and runs the pre-check again, so the errors it was hiding show; **Add components…** picks any others by type and name. Borrowed components are for the pre-check alone — never deployed, never added to the story or the promotion — and the pre-check says the promotion still needs them.

The errors come as **tables that fold** — grouped by cause, by component or by type, filtered as you type, five rows each and fifty more on request: something missing in the target, a component a story has in an older version, an error in the code. A cause says what to do about it; an error in your resolution opens the file. Hundreds of errors are kept in their own file, so resolving a file never writes them again. A file whose name the repository holds encoded (`%5BA%5D S%26P Admin`) goes to the pre-check named as the Salesforce CLI names it. Every story in the promotion is read. **To commit to a story** lists everything the pre-check borrowed or found missing. **Open as package.xml** or **Copy the list** gives you the whole list, so the items can be committed to a story at once.

![A failed pre-check: what the target is missing, to add from the source org, and what to commit to a story, above the errors](media/readme/precheck.png)

### Upload knowing what goes up

Before anything goes up, the dialog runs a checklist — files still to resolve, files changed since the pre-check, a pre-check that failed or never ran, access a resolution takes away (*Account.Region__c: Edit access true → false*), duplicates, borrowed components no story has — then what goes up, by type. **Five files go up at once** (`cmr.upload.parallel`), each compressed and sent as raw bytes; the page follows the upload file by file, and a file Copado refuses says why as it happens. Nothing is downloaded again to check it: one query before checks every attachment, one after checks every file's name and size. Each file is saved as uploaded as soon as it is up, and **Undo** puts the batch back. A ready file uploads on its own too — **Upload this file** in its panel, with the same checks. **⋯ › Save review to share…** writes the whole review as a Markdown report.

![The upload dialog: the checklist before uploading, then what goes up by type](media/readme/upload.png)

### Merge two versions

The **Tools** tab has what works without a promotion: **Merge files**, **Compare files**, **Compare branches** and **package.xml from a commit**.

**Merge files** joins two versions of a permission set, profile, muting permission set, labels or translations — chosen, dropped or pasted — **entry by entry, as a promotion's file is**: nothing of the target removed, the feature's added, what grants less yours to choose. **Merge in the editor** asks where to save the result and opens it in the merge editor; the two versions are never changed. Any other type is compared on Compare files.

![Merge files, under Tools: a target and a feature version of a permission set, joined in the merge editor](media/readme/merge-tab.png)

### Compare two versions, with or without Copado

**Compare files**, under Tools, compares two versions pasted from Copado's conflict screen, or any two files, side by side: nothing merged, **both sides editable**. For permission sets, profiles, labels and translations — whose entries add up — **Format and Order Metadata** and **Remove Duplicate Entries** in the right-click menu work on either side, so order and formatting drop away and only real differences are left. What only one side has is red on that side, with a red gap beside it on the other. Each comparison starts from exactly the two versions shown — **Clear both** empties them at once. It also builds a `package.xml` from a Copado commit file. Right-click an XML file → **Compare in Release Assistant…** to start from it.

![Compare files, under Tools: two versions to compare, a package from a commit file](media/readme/manual.png)

### Compare two branches

**Compare branches**, under Tools, lists every file one branch changed since it split from another — what merging it would bring — what was removed or changed first, then what is new, grouped by metadata type, each with what differs in a few words: *4 elements differ · 1 duplicate*, *3 members differ* — a file that differs only in spacing is the same, and left out. Each branch is picked by searching for it, however many there are; **All types** narrows the list to the types you choose, **Search** to a name, **Reset** starts again; the files are shown 50 at a time. **Compare** opens a file in the same side-by-side comparison, both branches' versions editable — **F7** goes through the differences. The branches are read from the connected repository; nothing in git is changed.

![Compare branches: two branches, the files that differ grouped by type](media/readme/compare.png)

### The side bar

The **Copado** side bar has the open promotion in a few lines - its progress, *Resolve next*, *Pre-check*, *Upload* - then its **Files** by state and type, each with *Resolve*, *Use feature file*, *Keep target file* beside it; the **Pre-check**'s result by cause; **Recent promotions**; the **Tools**; and the **Connections** - the Copado org, the repository (connect or forget its token), the CLI and its version, the environments matched to a login, and the working files to clean. The status bar and the side bar's badge count what is left to resolve.

### Two merge engines

**Copado's files** (the default): Copado's conflict file, where one block of many entries becomes one choice per entry - matched by each metadata type's own keys, with the common ancestor when Copado's file carries one. **The branches** (`cmr.merge.engine` = `branches`): no merge of Copado's - for each story, in Copado's order, only the files its commits hold, merged three ways from the repository: the common ancestor, the destination branch, the story's branch. Copado's conflict still wins: a file it holds in conflict stays yours to decide, the branches' merge offered on it. The merge editor shows two panels or three, chosen under View.

### And more

- **Checks as you type** for duplicates and deploy-breaking metadata rules - and in code, brackets that do not balance and members defined twice.
- **Formatting** in the order Salesforce writes metadata, so diffs show only real changes.
- **Nothing waits for ever**: every long action — opening, refreshing, uploading, borrowing — has **Cancel** in its notification, and *Still busy with …* offers **Cancel it**; a Salesforce CLI command that does not answer in 5 minutes is stopped and said.
- **Clean Working Files** empties `.copado/` — after listing what is there and naming any resolution not uploaded yet. Old working files are removed by themselves after `cmr.storage.keepDays`, never a resolution not uploaded.

## Getting started

**Requirements:** VS Code 1.90 or later, the [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) v2 with your orgs logged in.

1. Download the `.vsix` from the [latest release](https://github.com/nikeshvarma/Copado-Release-Assistant/releases/latest) and install it:
   ```bash
   code --install-extension copado-release-assistant-6.6.4.vsix
   ```
2. Open your Salesforce project folder.
3. Run **Copado: Open Release Assistant**. The first time, it opens on **Set up**: five steps, each in words, with the command to copy and a live check — the Salesforce CLI, the Copado org, each environment's login, the repository, and (optional) a company proxy. **⋯ › Set up…** or **Copado: Set Up Release Assistant** opens it again at any time.

Without a Copado org, the **Tools** tab works on its own.

![Set up: five steps, each checked as you go](media/readme/setup.png)

## Safety

- **Nothing deploys.** Every validation is check-only.
- **Git is read-only.** No checkout, merge, commit or push.
- **Copado is written only when you confirm** — uploading resolutions and setting a promotion's status.
- **No passwords.** Orgs come from the Salesforce CLI; repository tokens stay in VS Code's encrypted storage.
- **Working files stay in `.copado/`** in your project, never committed.

## Configuration

Every behaviour has a setting — **Copado: Open Settings** lists them all. The ones most teams change:

| Setting | What it does |
| --- | --- |
| `cmr.copado.org` | The org where Copado runs |
| `cmr.merge.editor` | Which files open in the merge editor: permission sets, profiles, labels and translations (default), all metadata, everything - or VS Code's own editor for everything |
| `cmr.storage.keepDays` | Working files and fetched promotions older than this many days are removed by themselves (30; 0 never) |
| `cmr.borrow.sourceOrg` | The org the pre-check borrows missing components from (a CLI alias); empty: asked for once |
| `cmr.promotion.autoResolve` | Resolve files that need no decision automatically (off by default) |
| `cmr.merge.engine` | Where conflicts come from: `copado` (default) - Copado's conflict files, one choice per element; `branches` - our own three-way merge from the repository, each story's committed files only |
| `cmr.download.parallel` | Conflict files downloaded at once (10; up to 20) - Salesforce limits only requests running past 20 seconds, 25 at a time per org |
| `cmr.upload.parallel` | Resolutions uploaded at once (5; up to 10) - each sent raw and gzip-compressed |


## Development

```bash
npm test               # unit tests - no dependencies to install
npm run check          # unused code, activation, the manifest, the layout
node scripts/check-names.js   # every name defined, none unused (TypeScript's checker; CI installs it)
npm run package        # builds dist/copado-release-assistant-<version>.vsix
```

Browser tests of the merge editor and tests inside VS Code are described in [CONTRIBUTING.md](CONTRIBUTING.md). CI runs everything on Linux, Windows and macOS; pushing a new version to `main` publishes the release. Report security issues privately — see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © Nikesh Varma. The merge editor includes [Monaco Editor](https://github.com/microsoft/monaco-editor) (MIT, © Microsoft); lines are merged three ways with [node-diff3](https://github.com/bhousel/node-diff3) (MIT).

Copado and Salesforce are trademarks of their respective owners. This project is independent and not affiliated with or endorsed by Copado or Salesforce.
