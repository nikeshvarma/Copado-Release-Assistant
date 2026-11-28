'use strict';

/**
 * Every setting the extension has, in one place: its type, default, words and where it came from. package.json's
 * configuration is written from this list (npm run manifest), and CI fails if the two differ. A setting renamed or merged
 * keeps reading what you set under its old name until you set the new one.
 *
 *   read(config, key) -> the value: the new key's when you set it, else an old key's, else the default
 */
const SETTINGS = [
  {
    "type": "string",
    "default": "",
    "scope": "resource",
    "markdownDescription": "The Salesforce project to work in - the folder holding `sfdx-project.json`. **Leave empty to find it automatically**: the project of the file you have open, the open folder, or the single project inside it. Set it when the open folder holds several projects. Absolute, or relative to the open folder.",
    "key": "project.path",
    "group": "Project"
  },
  {
    "type": "string",
    "default": ".copado",
    "markdownDescription": "The extension's own working folder, inside the project: merge views, branch versions and the retrieve-only manifest. It contains a `.gitignore` of `*`, so nothing in it is ever committed and your project's `.gitignore` is left alone. Never use a package directory such as `force-app`.",
    "key": "storage.folder",
    "group": "Project"
  },
  {
    "type": "number",
    "default": 30,
    "minimum": 0,
    "key": "storage.keepDays",
    "group": "Project",
    "legacy": [
      "promotion.keepDays"
    ],
    "description": "Working files and promotions fetched to this machine older than this many days are removed by themselves - never a resolution not uploaded yet. 0: never."
  },
  {
    "type": "boolean",
    "default": false,
    "markdownDescription": "Resolve automatically the conflict files that need no decision - the sides agree, or only one side changed - so they are ready to upload without you. **Off** (the default): nothing is resolved without you; a clean merge is offered as a suggestion that you review and accept, and code keeps every conflict block for you to decide.",
    "key": "promotion.autoResolve",
    "group": "Merge"
  },
  {
    "key": "merge.engine",
    "group": "Merge",
    "type": "string",
    "default": "copado",
    "enum": [
      "copado",
      "branches"
    ],
    "enumDescriptions": [
      "Copado's conflict files, shown one choice per element where Copado made one block of many",
      "Our own merge, from the repository: each story's committed files, three ways - the common ancestor, the destination branch and the story's branch. Copado's conflict still wins: a file it holds in conflict stays yours to decide, our merge offered on it"
    ],
    "description": "Where a promotion's conflicts come from."
  },
  {
    "key": "merge.editor",
    "group": "Merge",
    "type": "string",
    "default": "unionTypes",
    "enum": [
      "unionTypes",
      "allFilesCodeInVsCode",
      "allFiles",
      "vscode"
    ],
    "enumDescriptions": [
      "Merge editor for permission sets, profiles, muting permission sets, labels and translations - everything else in VS Code's own editor",
      "Merge editor for all metadata - code (Apex, Lightning) in VS Code's own editor",
      "Merge editor for everything",
      "VS Code's own editor for everything - permission sets and profiles too, without the entry-by-entry join and without the protection against removing the target's access"
    ],
    "description": "Which files open in the merge editor, and which in VS Code's own editor."
  },
  {
    "type": "array",
    "items": {
      "type": "string"
    },
    "default": [],
    "markdownDescription": "Rule ids to switch off, e.g. `[\"permissions.fieldWithoutObject\"]`. The id of each finding is shown in the Problems panel and in the merge panel.",
    "key": "rules.disabled",
    "group": "Checks"
  },
  {
    "key": "checks.enable",
    "group": "Checks",
    "type": "boolean",
    "default": true,
    "description": "Check metadata files as you type: duplicate entries, deploy-breaking rules, XML that does not parse.",
    "legacy": [
      "diagnostics.enable",
      "rules.enable"
    ]
  },
  {
    "type": "string",
    "default": "",
    "scope": "machine-overridable",
    "markdownDescription": "Alias or username of the **Copado org** - the Salesforce org where Copado runs - logged in with the Salesforce CLI (`sf org login web --alias copado`). Everything the extension reads from Copado - promotions, stories, the pipeline, releases, deployments - comes from here.",
    "key": "copado.org",
    "group": "Copado"
  },
  {
    "type": "object",
    "default": {},
    "additionalProperties": {
      "type": "string"
    },
    "markdownDescription": "Which Salesforce CLI login stands for each Copado environment, by environment name - for example `{ \"QA\": \"qa\" }`. Validations for a stage run as this login, and the page shows it. Filled in the first time an environment cannot be matched by its org credential’s username.",
    "key": "copado.environmentOrgs",
    "group": "Copado"
  },
  {
    "type": "string",
    "default": "",
    "scope": "resource",
    "markdownDescription": "The Salesforce CLI alias (or username) of the org the **pre-check** borrows missing components from - read-only, for the pre-check alone. Empty: the promotion’s source environment’s login, asked for once.",
    "key": "borrow.sourceOrg",
    "group": "Copado"
  },
  {
    "type": "string",
    "default": "",
    "scope": "machine-overridable",
    "markdownDescription": "The address of the repository Copado commits to. **Leave empty to take it from Copado’s Git Repository record**: the first validation from a branch asks only for the read-only token. Azure DevOps, GitHub, GitLab and Bitbucket Cloud; the token is kept in VS Code’s encrypted secret storage.",
    "key": "repo.url",
    "group": "Repository"
  },
  {
    "type": "string",
    "enum": [
      "auto",
      "azure",
      "github",
      "gitlab",
      "bitbucket"
    ],
    "default": "auto",
    "markdownDescription": "Which host the address belongs to. `auto` recognises dev.azure.com, *.visualstudio.com, github.com, gitlab.com and bitbucket.org; pick it for a self-hosted Azure DevOps Server, GitHub Enterprise or GitLab.",
    "key": "repo.provider",
    "group": "Repository"
  },
  {
    "type": "string",
    "default": "feature/{story}",
    "markdownDescription": "The branch a user story’s commits are on, with `{story}` for its number - Copado’s convention is `feature/{story}`. When a Copado record of the story names its branch, that name is used instead.",
    "key": "repo.featureBranch",
    "group": "Repository"
  },
  {
    "type": "string",
    "default": "promotion/{promotion}",
    "markdownDescription": "The branch Copado builds for a promotion, with `{promotion}` for its name (for example `P12345`). **Validate promotion branch** reads the promotion’s components from it.",
    "key": "repo.promotionBranch",
    "group": "Repository"
  },
  {
    "type": "string",
    "default": "sf",
    "description": "The Salesforce CLI executable. Orgs come from what you have authorised with it - no credentials are stored by this extension.",
    "key": "sf.path",
    "group": "Pre-check"
  },
  {
    "type": "number",
    "default": 60,
    "description": "How long to wait for a retrieve or validation before giving up.",
    "key": "validate.waitMinutes",
    "group": "Pre-check"
  },
  {
    "type": "boolean",
    "default": true,
    "description": "Confirm before validating against an org that does not look like a sandbox.",
    "key": "validate.warnOnProduction",
    "group": "Pre-check"
  },
  {
    "type": "boolean",
    "default": false,
    "markdownDescription": "Mask usernames, email addresses, org and user ids and My Domain addresses in the output panel and in copied reports - useful before pasting logs into a ticket. Session tokens are always masked.",
    "key": "output.maskIdentities",
    "group": "Pre-check"
  },
  {
    "type": "string",
    "enum": [
      "ask",
      "RunSpecifiedTests",
      "RunLocalTests",
      "NoTestRun"
    ],
    "default": "ask",
    "enumDescriptions": [
      "When the package contains Apex, ask which test classes to run, pre-selecting the ones in the package.",
      "Run the test classes in the package plus Default Tests, without asking.",
      "Run all local tests.",
      "Run no tests."
    ],
    "description": "Test level when the package contains Apex.",
    "key": "precheck.testLevel",
    "group": "Pre-check",
    "legacy": [
      "validate.testLevel"
    ]
  },
  {
    "type": "string",
    "default": "",
    "scope": "machine",
    "markdownDescription": "Proxy for the Copado org and the Git host, such as `http://proxy.example.com:8080` or `http://user:password@proxy:8080`. Empty uses VS Code’s **Http: Proxy**, then `HTTPS_PROXY`. `NO_PROXY` is honoured; this machine (`localhost`) is never proxied.",
    "key": "http.proxy",
    "group": "Network"
  },
  {
    "type": "string",
    "default": "",
    "scope": "machine",
    "markdownDescription": "A PEM file of extra certificates to trust, for a proxy that inspects TLS with its own certificate. VS Code’s **Http: Proxy Strict SSL** also applies through a proxy.",
    "key": "http.caFile",
    "group": "Network"
  },
  {
    "key": "download.parallel",
    "group": "Network",
    "type": "integer",
    "default": 10,
    "minimum": 1,
    "maximum": 20,
    "description": "How many conflict files are downloaded from Copado at once. Salesforce sets no limit on requests that finish within 20 seconds, and caps an org at 25 running longer - shared with everything else that calls the org, Copado included - so 10 is fast and leaves room."
  },
  {
    "key": "upload.parallel",
    "group": "Network",
    "type": "integer",
    "default": 5,
    "minimum": 1,
    "maximum": 10,
    "description": "How many resolutions are uploaded to Copado at once. Each is sent compressed, as raw bytes rather than base64; a large one can run past 20 seconds, so this stays well under the org's 25 long-running requests."
  }
];

const byKey = new Map(SETTINGS.map(s => [s.key, s]));
const isSet = i => !!i && (i.workspaceFolderValue !== undefined || i.workspaceValue !== undefined || i.globalValue !== undefined);

/** What an old setting said, in the new one's terms - null when none of them was set. */
function fromLegacy(key, config) {
  // a configuration without inspect (a test's): set is what get answers without a default
  const was = k => { if (!config.inspect) { const v = config.get(k); return v === undefined ? null : { value: v }; } return isSet(config.inspect(k)) ? { value: config.get(k) } : null; };
  if (key === 'merge.editor') {
    const e = was('merge.customEditor'), c = was('merge.codeIn');
    if (!e && !c) return null;
    const all = (e ? e.value : 'unionTypes') === 'allFiles';
    return { value: !all ? 'unionTypes' : c && c.value === 'vscode' ? 'allFilesCodeInVsCode' : 'allFiles' };
  }
  if (key === 'checks.enable') {
    const a = was('diagnostics.enable'), b = was('rules.enable');
    if (!a && !b) return null;
    return { value: !(a && a.value === false) && !(b && b.value === false) };
  }
  for (const k of (byKey.get(key) || {}).legacy || []) { const v = was(k); if (v) return v; }
  return null;
}

/** A setting's value: the new key's when you set it, else an old key's, else the default. */
function read(config, key) {
  const s = byKey.get(key);
  if (!s) throw new Error('not a setting: cmr.' + key);
  if (!config.inspect) { const v = config.get(key); if (v !== undefined) return v; }
  else if (isSet(config.inspect(key))) return config.get(key, s.default);
  const old = fromLegacy(key, config);
  return old ? old.value : s.default;
}

/** package.json's contributes.configuration, from the list: one section per group, in order. */
function manifest() {
  const groups = [];
  for (const s of SETTINGS) {
    let g = groups.find(x => x.title === s.group);
    if (!g) groups.push(g = { title: s.group, properties: {} });
    const p = Object.assign({}, s);
    delete p.key; delete p.group; delete p.legacy;
    g.properties['cmr.' + s.key] = p;
  }
  return groups;
}

/** A choice the extension remembers (View \u203a Layout, Hide identical) - before 6.0 a setting: what was set there, the first time. */
function remembered(state, config, key, def) {
  const v = state.get('cmr.' + key);
  if (v !== undefined) return v;
  const old = config.get(key);
  return old === undefined ? def : old;
}

module.exports = { SETTINGS, read, manifest, remembered };
