'use strict';

/**
 * Every command the extension contributes, and where each shows - the palette, the editor's and the explorer's
 * right-click menus - in one place. package.json's commands and menus are written from this (npm run manifest), and
 * npm run check fails when the two differ; scripts/check-activation.js checks each one is registered.
 */
const COMMANDS = [
  {
    "command": "cmr.page.open",
    "title": "Open Release Assistant",
    "category": "Copado",
    "icon": "$(home)"
  },
  {
    "command": "cmr.removeDuplicates",
    "title": "Remove Duplicate Entries",
    "category": "Copado"
  },
  {
    "command": "cmr.format",
    "title": "Format and Order Metadata",
    "category": "Copado"
  },
  {
    "command": "cmr.package.fromCommit",
    "title": "Generate package.xml from Copado Commit JSON",
    "category": "Copado",
    "icon": "$(package)"
  },
  {
    "command": "cmr.openSettings",
    "title": "Open Settings",
    "category": "Copado",
    "icon": "$(gear)"
  },
  {
    "command": "cmr.promotion.open",
    "title": "Open Promotion from Copado",
    "category": "Copado",
    "icon": "$(cloud-download)"
  },
  {
    "command": "cmr.repo.connect",
    "title": "Connect Repository",
    "category": "Copado",
    "icon": "$(plug)"
  },
  {
    "command": "cmr.repo.forget",
    "title": "Remove Repository Token",
    "category": "Copado",
    "icon": "$(trash)"
  },
  {
    "command": "cmr.manual.mergeWith",
    "title": "Compare in Release Assistant…",
    "category": "Copado"
  },
  {
    "command": "cmr.storage.clean",
    "title": "Clean Working Files",
    "category": "Copado Release Assistant",
    "icon": "$(clear-all)"
  },
  {
    "command": "cmr.setup.open",
    "title": "Set Up Release Assistant",
    "category": "Copado"
  },
  {
    "command": "cmr.file.open",
    "title": "Open File",
    "category": "Copado",
    "icon": "$(go-to-file)"
  },
  {
    "command": "cmr.file.resolve",
    "title": "Resolve in Editor",
    "category": "Copado",
    "icon": "$(git-merge)"
  },
  {
    "command": "cmr.file.useFeature",
    "title": "Use Feature File",
    "category": "Copado",
    "icon": "$(arrow-circle-right)"
  },
  {
    "command": "cmr.file.keepTarget",
    "title": "Keep Target File",
    "category": "Copado",
    "icon": "$(arrow-circle-left)"
  },
  {
    "command": "cmr.file.compare",
    "title": "Compare Sides",
    "category": "Copado",
    "icon": "$(diff)"
  },
  {
    "command": "cmr.recent.open",
    "title": "Open Promotion",
    "category": "Copado",
    "icon": "$(git-pull-request)"
  },
  {
    "command": "cmr.promotion.refresh",
    "title": "Refresh from Copado",
    "category": "Copado",
    "icon": "$(refresh)"
  }
];

const MENUS = {
  "explorer/context": [
    {
      "command": "cmr.package.fromCommit",
      "when": "resourceExtname == .json",
      "group": "7_copado@1"
    },
    {
      "command": "cmr.manual.mergeWith",
      "when": "resourceExtname == .xml",
      "group": "cmr@1"
    }
  ],
  "editor/context": [
    {
      "command": "cmr.format",
      "when": "resourceExtname == .xml",
      "group": "1_modification@30"
    },
    {
      "command": "cmr.removeDuplicates",
      "when": "resourceExtname == .xml",
      "group": "1_modification@31"
    }
  ],
  "commandPalette": [
    {
      "command": "cmr.removeDuplicates",
      "when": "false"
    },
    {
      "command": "cmr.format",
      "when": "false"
    },
    {
      "command": "cmr.package.fromCommit",
      "when": "false"
    },
    {
      "command": "cmr.manual.mergeWith",
      "when": "false"
    },
    {
      "command": "cmr.file.open",
      "when": "false"
    },
    {
      "command": "cmr.file.resolve",
      "when": "false"
    },
    {
      "command": "cmr.file.useFeature",
      "when": "false"
    },
    {
      "command": "cmr.file.keepTarget",
      "when": "false"
    },
    {
      "command": "cmr.file.compare",
      "when": "false"
    },
    {
      "command": "cmr.recent.open",
      "when": "false"
    },
    {
      "command": "cmr.promotion.refresh",
      "when": "false"
    },
    {
      "command": "cmr.repo.forget",
      "when": "false"
    },
    {
      "command": "cmr.storage.clean",
      "when": "false"
    }
  ],
  "view/item/context": [
    {
      "command": "cmr.file.resolve",
      "when": "view == cmrFiles && viewItem =~ /^cmrFile\\.(todo|ready)/",
      "group": "inline@1"
    },
    {
      "command": "cmr.file.useFeature",
      "when": "view == cmrFiles && viewItem =~ /^cmrFile\\.(todo|ready)$/",
      "group": "inline@2"
    },
    {
      "command": "cmr.file.keepTarget",
      "when": "view == cmrFiles && viewItem =~ /^cmrFile\\.(todo|ready)/",
      "group": "inline@3"
    },
    {
      "command": "cmr.file.compare",
      "when": "view == cmrFiles && viewItem =~ /^cmrFile\\./",
      "group": "navigation@1"
    },
    {
      "command": "cmr.repo.forget",
      "when": "view == cmrConnections && viewItem == cmrConn.repo",
      "group": "inline@1"
    },
    {
      "command": "cmr.repo.connect",
      "when": "view == cmrConnections && viewItem =~ /^cmrConn\\.(no)?repo$/",
      "group": "inline@2"
    },
    {
      "command": "cmr.storage.clean",
      "when": "view == cmrConnections && viewItem == cmrConn.storage",
      "group": "inline@1"
    }
  ],
  "view/title": [
    {
      "command": "cmr.promotion.refresh",
      "when": "view == cmrFiles",
      "group": "navigation@1"
    },
    {
      "command": "cmr.promotion.open",
      "when": "view == cmrPromotion",
      "group": "navigation@1"
    }
  ]
};

module.exports = { COMMANDS, MENUS };
